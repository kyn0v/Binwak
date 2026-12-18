/**
 * Platform-agnostic HTTP, session token, principal, and media upload core.
 *
 * All storage and network operations are routed through `@/platform`.
 */

import { REQUEST_TIMEOUT } from '@/config/limits'
import { STORAGE_KEYS } from '@/config/storageKeys'
import { getPlatform, type HttpMethod, type HttpResponse } from '@/platform'
import type { ApiResponse } from '../../../../shared/types'

const DEFAULT_API_BASE_URL = 'http://localhost:3000'
const PRINCIPAL_STORAGE_KEY = 'binwak-principal-v2'

export interface ApiErrorOptions {
  status: number
  code?: string
  traceId?: string
}

export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly traceId?: string

  constructor(message: string, options: ApiErrorOptions) {
    super(message)
    this.name = 'ApiError'
    this.status = options.status
    this.code = options.code
    this.traceId = options.traceId
  }
}

export interface SessionPrincipal {
  serviceId: string
  userId: number
}

export interface SetSessionTokensOptions {
  userId?: number
  silent?: boolean
}

export interface RequestJsonOptions {
  method?: HttpMethod
  data?: unknown
  headers?: Record<string, string>
  timeoutMs?: number
  /** Attach Authorization bearer header when a token exists. Default: true */
  auth?: boolean
  /** Disable automatic 401 refresh + single retry. Default: false */
  skipAuthRetry?: boolean
  /** Explicit bearer token override for one request (bypasses stored token & 401 retry). */
  token?: string
}

export interface UploadMediaOptions {
  headers?: Record<string, string>
  timeoutMs?: number
  skipAuthRetry?: boolean
}

interface RefreshResponse {
  token: string
  refreshToken: string
}

function getRawBaseUrl(): string {
  const configured = import.meta.env?.VITE_API_BASE_URL
  return typeof configured === 'string' && configured.trim().length > 0
    ? configured.trim()
    : DEFAULT_API_BASE_URL
}

export function getApiBaseUrl(): string {
  return getRawBaseUrl().replace(/\/+$/, '')
}

export function getServiceId(): string {
  const mode = import.meta.env?.MODE || 'development'
  return `${getApiBaseUrl()}|${mode}`
}

function isAbsoluteUrl(url: string): boolean {
  return /^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith('//')
}

export function resolveApiUrl(path: string): string {
  if (isAbsoluteUrl(path)) {
    return path
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${getApiBaseUrl()}${normalizedPath}`
}

// ---------- Safe storage helpers (never throw on quota/serialization failure) ----------

function safeStorageGet<T>(key: string): T | undefined {
  try {
    return getPlatform().storage.get<T>(key)
  } catch {
    return undefined
  }
}

function safeStorageSet(key: string, value: unknown): boolean {
  try {
    return getPlatform().storage.set(key, value)
  } catch {
    return false
  }
}

function safeStorageRemove(key: string): boolean {
  try {
    return getPlatform().storage.remove(key)
  } catch {
    return false
  }
}

// ---------- Session state & auth notifications ----------

let authEpoch = 0
const authListeners = new Set<() => void>()
const resetHooks = new Set<() => void>()

// In-memory fallback used only if platform storage fails (e.g. quota exceeded)
let fallbackAccessToken: string | null = null
let fallbackRefreshToken: string | null = null
let fallbackPrincipal: SessionPrincipal | null = null

let inflightRefresh: Promise<string> | null = null

/** Internal hook so sibling API modules can clear in-flight state on test reset. */
export function registerApiResetHook(hook: () => void): () => void {
  resetHooks.add(hook)
  return () => {
    resetHooks.delete(hook)
  }
}

function notifyAuthListeners(): void {
  for (const listener of [...authListeners]) {
    listener()
  }
}

function isValidPrincipal(value: unknown, expectedServiceId: string): value is SessionPrincipal {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (!('serviceId' in value) || !('userId' in value)) {
    return false
  }
  return (
    value.serviceId === expectedServiceId &&
    typeof value.userId === 'number' &&
    Number.isSafeInteger(value.userId) &&
    value.userId > 0
  )
}

export function getAccessToken(): string {
  const stored = safeStorageGet<unknown>(STORAGE_KEYS.AUTH_TOKEN)
  if (typeof stored === 'string' && stored.length > 0) {
    return stored
  }
  return fallbackAccessToken ?? ''
}

export function getRefreshToken(): string {
  const stored = safeStorageGet<unknown>(STORAGE_KEYS.REFRESH_TOKEN)
  if (typeof stored === 'string' && stored.length > 0) {
    return stored
  }
  return fallbackRefreshToken ?? ''
}

export function getPrincipal(): SessionPrincipal | null {
  const expectedServiceId = getServiceId()
  const stored = safeStorageGet<unknown>(PRINCIPAL_STORAGE_KEY)
  if (isValidPrincipal(stored, expectedServiceId)) {
    return { serviceId: stored.serviceId, userId: stored.userId }
  }
  if (fallbackPrincipal && fallbackPrincipal.serviceId === expectedServiceId) {
    return { ...fallbackPrincipal }
  }
  return null
}

export function setPrincipal(userId: number): SessionPrincipal {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error('无效的用户标识')
  }
  const principal: SessionPrincipal = {
    serviceId: getServiceId(),
    userId,
  }
  fallbackPrincipal = principal
  safeStorageSet(PRINCIPAL_STORAGE_KEY, principal)
  return { ...principal }
}

export function setSessionTokens(
  token: string,
  refreshToken?: string,
  options?: SetSessionTokensOptions,
): void {
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('登录凭据格式无效')
  }
  if (refreshToken !== undefined && typeof refreshToken !== 'string') {
    throw new Error('刷新凭据格式无效')
  }

  fallbackAccessToken = token
  safeStorageSet(STORAGE_KEYS.AUTH_TOKEN, token)

  if (refreshToken !== undefined) {
    if (refreshToken.length > 0) {
      fallbackRefreshToken = refreshToken
      safeStorageSet(STORAGE_KEYS.REFRESH_TOKEN, refreshToken)
    } else {
      fallbackRefreshToken = null
      safeStorageRemove(STORAGE_KEYS.REFRESH_TOKEN)
    }
  }

  if (options?.userId !== undefined) {
    setPrincipal(options.userId)
  }

  authEpoch += 1
  if (!options?.silent) {
    notifyAuthListeners()
  }
}

export function clearSession(): void {
  fallbackAccessToken = null
  fallbackRefreshToken = null
  fallbackPrincipal = null
  safeStorageRemove(STORAGE_KEYS.AUTH_TOKEN)
  safeStorageRemove(STORAGE_KEYS.REFRESH_TOKEN)
  safeStorageRemove(PRINCIPAL_STORAGE_KEY)
  authEpoch += 1
  notifyAuthListeners()
}

export function getAuthEpoch(): number {
  return authEpoch
}

export function onAuthChange(listener: () => void): () => void {
  authListeners.add(listener)
  return () => {
    authListeners.delete(listener)
  }
}

export function resetApiClientState(): void {
  authEpoch = 0
  authListeners.clear()
  fallbackAccessToken = null
  fallbackRefreshToken = null
  fallbackPrincipal = null
  inflightRefresh = null
  for (const hook of [...resetHooks]) {
    hook()
  }
}

// ---------- Response parsing & error helpers ----------

function generateTraceId(): string {
  return Math.random().toString(16).slice(2, 10).padEnd(8, '0')
}

function extractTraceId(headers: Record<string, string> | undefined): string | undefined {
  if (!headers) {
    return undefined
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'x-trace-id' && typeof value === 'string' && value.length > 0) {
      return value
    }
  }
  return undefined
}

function parseMaybeJsonString(raw: unknown): unknown {
  if (typeof raw !== 'string') {
    return raw
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return raw
  }
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return raw
  }
}

function toTransportError(err: unknown): ApiError {
  if (err instanceof ApiError) {
    return err
  }
  const message = err instanceof Error && err.message ? err.message : '网络请求失败'
  return new ApiError(message, { status: 0, code: 'NETWORK_ERROR' })
}

function parseApiResponse<T>(
  statusCode: number,
  rawData: unknown,
  headers: Record<string, string> | undefined,
): T {
  const traceId = extractTraceId(headers)

  if (
    typeof rawData !== 'object' ||
    rawData === null ||
    !('success' in rawData) ||
    typeof rawData.success !== 'boolean'
  ) {
    throw new ApiError(
      statusCode >= 200 && statusCode < 300 ? '服务器响应格式无效' : `请求失败 (${statusCode})`,
      { status: statusCode, code: 'INVALID_RESPONSE', traceId },
    )
  }

  const body = rawData as ApiResponse<T> & { code?: unknown }
  const code = typeof body.code === 'string' && body.code.length > 0 ? body.code : undefined

  if (statusCode >= 200 && statusCode < 300 && body.success) {
    return body.data as T
  }

  const message =
    typeof body.error === 'string' && body.error.length > 0
      ? body.error
      : `请求失败 (${statusCode})`

  throw new ApiError(message, { status: statusCode, code, traceId })
}

// ---------- Single-flight token refresh ----------

export function refreshAccessToken(): Promise<string> {
  if (inflightRefresh) {
    return inflightRefresh
  }

  const refreshToken = getRefreshToken()
  if (!refreshToken) {
    clearSession()
    return Promise.reject(new ApiError('登录已过期，请重新登录', { status: 401, code: 'NO_REFRESH_TOKEN' }))
  }

  const epochAtStart = authEpoch
  const pending = (async (): Promise<string> => {
    try {
      const data = await requestJson<RefreshResponse>('/api/auth/refresh', {
        method: 'POST',
        data: { refreshToken },
        auth: false,
        skipAuthRetry: true,
      })

      if (!data || typeof data.token !== 'string' || data.token.length === 0) {
        throw new ApiError('刷新凭据响应无效', { status: 401, code: 'INVALID_REFRESH_RESPONSE' })
      }

      if (authEpoch !== epochAtStart) {
        throw new ApiError('登录状态已变更，请重试', { status: 401, code: 'AUTH_SESSION_CHANGED' })
      }

      setSessionTokens(data.token, data.refreshToken)
      return data.token
    } catch (err) {
      if (authEpoch === epochAtStart) {
        clearSession()
      }
      if (err instanceof ApiError) {
        if (err.status === 401) {
          throw err
        }
        throw new ApiError(err.message, {
          status: 401,
          code: err.code ?? 'REFRESH_FAILED',
          traceId: err.traceId,
        })
      }
      const message = err instanceof Error && err.message ? err.message : '登录已过期，请重新登录'
      throw new ApiError(message, { status: 401, code: 'REFRESH_FAILED' })
    }
  })().finally(() => {
    if (inflightRefresh === pending) {
      inflightRefresh = null
    }
  })

  inflightRefresh = pending
  return pending
}

// ---------- Shared 401 retry executor ----------

async function executeWithAuthRetry<T>(
  execute: (token: string) => Promise<HttpResponse<unknown>>,
  options: { auth: boolean; skipAuthRetry: boolean; explicitToken?: string },
): Promise<T> {
  const usedToken = options.auth ? (options.explicitToken ?? getAccessToken()) : ''

  let response: HttpResponse<unknown>
  try {
    response = await execute(usedToken)
  } catch (err) {
    throw toTransportError(err)
  }

  const shouldAttemptRefresh =
    response.statusCode === 401 &&
    options.auth &&
    !options.skipAuthRetry &&
    options.explicitToken === undefined

  if (shouldAttemptRefresh) {
    const currentToken = getAccessToken()
    let nextToken: string | null = null

    if (currentToken && currentToken !== usedToken) {
      nextToken = currentToken
    } else if (getRefreshToken()) {
      nextToken = await refreshAccessToken()
    }

    if (nextToken) {
      try {
        response = await execute(nextToken)
      } catch (err) {
        throw toTransportError(err)
      }
    }
  }

  const payload = parseMaybeJsonString(response.data)
  return parseApiResponse<T>(response.statusCode, payload, response.headers)
}

// ---------- Public HTTP & upload functions ----------

export async function requestJson<T>(
  path: string,
  options?: RequestJsonOptions,
): Promise<T> {
  const auth = options?.auth !== false
  const skipAuthRetry = options?.skipAuthRetry === true
  const url = resolveApiUrl(path)
  const method = options?.method ?? 'GET'
  const timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT

  return executeWithAuthRetry<T>(
    (token) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Trace-Id': generateTraceId(),
        ...options?.headers,
      }
      if (auth && token) {
        headers.Authorization = `Bearer ${token}`
      }
      return getPlatform().http.request<unknown>({
        url,
        method,
        data: options?.data,
        headers,
        timeoutMs,
      })
    },
    { auth, skipAuthRetry, explicitToken: options?.token },
  )
}

export async function uploadMedia<T>(
  path: string,
  filePath: string,
  fieldName = 'image',
  formData?: Record<string, string>,
  options?: UploadMediaOptions,
): Promise<T> {
  const url = resolveApiUrl(path)
  const timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT
  const skipAuthRetry = options?.skipAuthRetry === true

  return executeWithAuthRetry<T>(
    (token) => {
      const headers: Record<string, string> = {
        'X-Trace-Id': generateTraceId(),
        ...options?.headers,
      }
      if (token) {
        headers.Authorization = `Bearer ${token}`
      }
      return getPlatform().http.upload<unknown>({
        url,
        filePath,
        name: fieldName,
        formData,
        headers,
        timeoutMs,
      })
    },
    { auth: true, skipAuthRetry },
  )
}
