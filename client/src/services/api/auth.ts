/**
 * Platform-agnostic authentication & profile API service.
 */

import { getPlatform } from '@/platform'
import type { LoginResponse, ProfileResponse } from '../../../../shared/types'
import {
  ApiError,
  clearSession,
  getAccessToken,
  getRefreshToken,
  refreshAccessToken,
  registerApiResetHook,
  requestJson,
  setPrincipal,
  setSessionTokens,
} from './client'

export interface LoginResult {
  userId: number
  nickname: string
  isNewUser: boolean
}

let inflightEnsureLogin: Promise<boolean> | null = null

registerApiResetHook(() => {
  inflightEnsureLogin = null
})

export async function loginWithPlatform(): Promise<LoginResult> {
  const code = await getPlatform().auth.loginCode()
  if (typeof code !== 'string' || code.length === 0) {
    throw new ApiError('登录授权码无效', { status: 0, code: 'INVALID_LOGIN_CODE' })
  }

  const loginData = await requestJson<LoginResponse>('/api/auth/login', {
    method: 'POST',
    data: { code },
    auth: false,
    skipAuthRetry: true,
  })

  if (!loginData || typeof loginData.token !== 'string' || loginData.token.length === 0) {
    throw new ApiError('登录响应缺少有效凭据', { status: 500, code: 'INVALID_LOGIN_RESPONSE' })
  }

  const profile = await requestJson<ProfileResponse>('/api/auth/profile', {
    token: loginData.token,
    skipAuthRetry: true,
  })

  setSessionTokens(loginData.token, loginData.refreshToken, { userId: profile.userId })

  return {
    userId: profile.userId,
    nickname: profile.nickname || loginData.nickname,
    isNewUser: Boolean(loginData.isNewUser),
  }
}

async function runEnsureLoggedIn(): Promise<boolean> {
  if (getAccessToken()) {
    try {
      const profile = await requestJson<ProfileResponse>('/api/auth/profile', {
        skipAuthRetry: true,
      })
      setPrincipal(profile.userId)
      return true
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 401) {
        return false
      }
    }
  }

  if (getRefreshToken()) {
    try {
      await refreshAccessToken()
      const profile = await requestJson<ProfileResponse>('/api/auth/profile', {
        skipAuthRetry: true,
      })
      setPrincipal(profile.userId)
      return true
    } catch {
      // Fall through to full platform login when silent refresh fails
    }
  }

  try {
    await loginWithPlatform()
    return true
  } catch {
    return false
  }
}

export function ensureLoggedIn(): Promise<boolean> {
  if (inflightEnsureLogin) {
    return inflightEnsureLogin
  }

  const pending = runEnsureLoggedIn().finally(() => {
    if (inflightEnsureLogin === pending) {
      inflightEnsureLogin = null
    }
  })

  inflightEnsureLogin = pending
  return pending
}

export async function getProfile(): Promise<ProfileResponse> {
  const profile = await requestJson<ProfileResponse>('/api/auth/profile')
  setPrincipal(profile.userId)
  return profile
}

export async function updateProfile(data: { nickname?: string }): Promise<ProfileResponse> {
  const profile = await requestJson<ProfileResponse>('/api/auth/profile', {
    method: 'PUT',
    data,
  })
  setPrincipal(profile.userId)
  return profile
}

export function logout(): void {
  const accessToken = getAccessToken()
  const refreshToken = getRefreshToken()

  inflightEnsureLogin = null

  if (accessToken || refreshToken) {
    try {
      void requestJson<{ revoked: number }>('/api/auth/logout', {
        method: 'POST',
        data: refreshToken ? { refreshToken } : {},
        auth: Boolean(accessToken),
        token: accessToken || undefined,
        skipAuthRetry: true,
      }).catch(() => {})
    } catch {
      // Best-effort server logout must never block or throw
    }
  }

  clearSession()
}
