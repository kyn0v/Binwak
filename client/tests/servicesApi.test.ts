import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetPlatform,
  setPlatform,
  type HttpRequestOptions,
  type HttpResponse,
  type PlatformAdapter,
  type StorageAdapter,
  type UploadOptions,
} from '@/platform'
import {
  ApiError,
  checkContent,
  clearSession,
  cloneBoard,
  createBoard,
  createFeedback,
  createTemplateSnapshot,
  deleteBoard,
  deleteCellPhoto,
  deleteTemplate,
  ensureLoggedIn,
  getAccessToken,
  getAuthEpoch,
  getBoard,
  getPrincipal,
  getProfile,
  getPublishQuota,
  getRefreshToken,
  getServiceId,
  getTemplate,
  listBoards,
  listMyFeedback,
  listMyTemplates,
  listTemplates,
  loginWithPlatform,
  logout,
  onAuthChange,
  requestJson,
  resetApiClientState,
  resolveApiUrl,
  setSessionTokens,
  toggleFavoriteBoard,
  toggleFavoriteTemplate,
  updateBoard,
  updateBoardCells,
  updateProfile,
  uploadCellIllustration,
  uploadCellPhoto,
  useTemplate,
} from '@/services/api'

interface FakePlatformHarness {
  platform: PlatformAdapter
  store: Map<string, unknown>
  requestMock: ReturnType<typeof vi.fn<(options: HttpRequestOptions) => Promise<HttpResponse<unknown>>>>
  uploadMock: ReturnType<typeof vi.fn<(options: UploadOptions) => Promise<HttpResponse<unknown>>>>
  loginCodeMock: ReturnType<typeof vi.fn<() => Promise<string>>>
}

function createFakePlatform(storageOverride?: Partial<StorageAdapter>): FakePlatformHarness {
  const store = new Map<string, unknown>()
  const requestMock = vi.fn<(options: HttpRequestOptions) => Promise<HttpResponse<unknown>>>()
  const uploadMock = vi.fn<(options: UploadOptions) => Promise<HttpResponse<unknown>>>()
  const loginCodeMock = vi.fn<() => Promise<string>>(async () => 'platform-code-123')

  const baseStorage: StorageAdapter = {
    get<T = unknown>(key: string): T | undefined {
      return store.has(key) ? (store.get(key) as T) : undefined
    },
    set(key: string, value: unknown): boolean {
      store.set(key, value)
      return true
    },
    remove(key: string): boolean {
      store.delete(key)
      return true
    },
    keys(): string[] {
      return [...store.keys()]
    },
  }

  const platform: PlatformAdapter = {
    name: 'fake-test-platform',
    storage: { ...baseStorage, ...storageOverride },
    http: {
      request: <T = unknown>(options: HttpRequestOptions) =>
        requestMock(options) as Promise<HttpResponse<T>>,
      upload: <T = unknown>(options: UploadOptions) =>
        uploadMock(options) as Promise<HttpResponse<T>>,
      download: vi.fn(async () => ({ tempFilePath: '/tmp/file', statusCode: 200 })),
    },
    auth: {
      loginCode: loginCodeMock,
    },
    media: {
      persistFile: async (p) => p,
      removeFile: async () => true,
      fileExists: async () => true,
      saveImageToAlbum: async () => ({ ok: true }),
    },
    share: {
      buildTemplateSharePayload: ({ templateId, title }) => ({
        title,
        path: `/pages/index/index?shareTemplateId=${templateId}`,
      }),
    },
    network: {
      isOnline: async () => true,
      onStatusChange: () => () => {},
    },
  }

  return { platform, store, requestMock, uploadMock, loginCodeMock }
}

function okResponse<T>(data: T, headers: Record<string, string> = {}): HttpResponse<unknown> {
  return {
    statusCode: 200,
    data: { success: true, data },
    headers,
  }
}

function errorResponse(
  statusCode: number,
  error: string,
  headers: Record<string, string> = {},
  code?: string,
): HttpResponse<unknown> {
  return {
    statusCode,
    data: code ? { success: false, error, code } : { success: false, error },
    headers,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let harness: FakePlatformHarness

beforeEach(() => {
  resetApiClientState()
  resetPlatform()
  harness = createFakePlatform()
  setPlatform(harness.platform)
})

afterEach(() => {
  resetApiClientState()
  resetPlatform()
  vi.restoreAllMocks()
})

describe('resolveApiUrl and ApiError', () => {
  it('resolves relative and absolute API paths cleanly', () => {
    expect(resolveApiUrl('/api/boards')).toMatch(/\/api\/boards$/)
    expect(resolveApiUrl('api/boards')).toMatch(/\/api\/boards$/)
    expect(resolveApiUrl('https://cdn.example.com/a.jpg')).toBe('https://cdn.example.com/a.jpg')
    expect(resolveApiUrl('//cdn.example.com/b.jpg')).toBe('//cdn.example.com/b.jpg')
  })

  it('captures status, traceId (case-insensitive header), code, and message in ApiError', async () => {
    harness.requestMock.mockResolvedValueOnce(
      errorResponse(503, '服务暂时不可用', { 'X-Trace-Id': 'trace-abc-99' }, 'SERVICE_UNAVAILABLE'),
    )

    let caught: unknown
    try {
      await requestJson('/api/boards')
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(ApiError)
    const apiErr = caught as ApiError
    expect(apiErr.message).toBe('服务暂时不可用')
    expect(apiErr.status).toBe(503)
    expect(apiErr.traceId).toBe('trace-abc-99')
    expect(apiErr.code).toBe('SERVICE_UNAVAILABLE')
  })

  it('throws ApiError with lowercase x-trace-id when status is 200 but success is false', async () => {
    harness.requestMock.mockResolvedValueOnce({
      statusCode: 200,
      data: { success: false, error: '业务校验失败' },
      headers: { 'x-trace-id': 'tr-lower-1' },
    })

    await expect(requestJson('/api/boards')).rejects.toMatchObject({
      name: 'ApiError',
      status: 200,
      traceId: 'tr-lower-1',
      message: '业务校验失败',
    })
  })
})

describe('auth session, principal binding, and onAuthChange', () => {
  it('loginWithPlatform binds principal atomically before notifying onAuthChange listeners', async () => {
    harness.loginCodeMock.mockResolvedValueOnce('wx-auth-code-007')
    harness.requestMock.mockImplementation(async (opts) => {
      if (opts.url.endsWith('/api/auth/login')) {
        expect(opts.method).toBe('POST')
        expect(opts.data).toEqual({ code: 'wx-auth-code-007' })
        expect(opts.headers?.Authorization).toBeUndefined()
        return okResponse({
          token: 'access-tok-1',
          refreshToken: 'refresh-tok-1',
          isNewUser: true,
          nickname: '漫步者',
        })
      }
      if (opts.url.endsWith('/api/auth/profile')) {
        expect(opts.headers?.Authorization).toBe('Bearer access-tok-1')
        // Token must not yet be committed in an unbound window before profile completes
        expect(getAccessToken()).toBe('')
        expect(getPrincipal()).toBeNull()
        return okResponse({
          userId: 42,
          nickname: '城市漫步者',
          imageStorage: 'cloud',
        })
      }
      throw new Error(`Unexpected request: ${opts.url}`)
    })

    const observedInListener: Array<{
      token: string
      principal: ReturnType<typeof getPrincipal>
      epoch: number
    }> = []
    const listenerA = vi.fn(() => {
      observedInListener.push({
        token: getAccessToken(),
        principal: getPrincipal(),
        epoch: getAuthEpoch(),
      })
    })
    const listenerB = vi.fn()

    const unsubA = onAuthChange(listenerA)
    onAuthChange(listenerB)

    const result = await loginWithPlatform()

    expect(result).toEqual({
      userId: 42,
      nickname: '城市漫步者',
      isNewUser: true,
    })
    expect(getAccessToken()).toBe('access-tok-1')
    expect(getRefreshToken()).toBe('refresh-tok-1')
    expect(getPrincipal()).toEqual({ serviceId: getServiceId(), userId: 42 })
    expect(listenerA).toHaveBeenCalledTimes(1)
    expect(listenerB).toHaveBeenCalledTimes(1)
    expect(observedInListener).toEqual([
      {
        token: 'access-tok-1',
        principal: { serviceId: getServiceId(), userId: 42 },
        epoch: 1,
      },
    ])

    // Unsubscribe removes only listenerA; logout still notifies listenerB
    unsubA()
    logout()
    expect(listenerA).toHaveBeenCalledTimes(1)
    expect(listenerB).toHaveBeenCalledTimes(2)
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(getPrincipal()).toBeNull()
    expect(getAuthEpoch()).toBe(2)
  })

  it('tracks principal safely without crashing when storage.set throws quota errors', async () => {
    const quotaHarness = createFakePlatform({
      set: () => {
        throw new Error('QuotaExceededError')
      },
    })
    setPlatform(quotaHarness.platform)

    quotaHarness.requestMock
      .mockResolvedValueOnce(
        okResponse({
          token: 'tok-quota',
          refreshToken: 'ref-quota',
          isNewUser: false,
          nickname: '玩家',
        }),
      )
      .mockResolvedValueOnce(
        okResponse({
          userId: 99,
          nickname: '玩家',
          imageStorage: 'cloud',
        }),
      )

    const result = await loginWithPlatform()
    expect(result.userId).toBe(99)
    expect(getAccessToken()).toBe('tok-quota')
    expect(getPrincipal()).toEqual({ serviceId: getServiceId(), userId: 99 })

    clearSession()
    expect(getAccessToken()).toBe('')
    expect(getPrincipal()).toBeNull()
  })

  it('getProfile and updateProfile call /api/auth/profile and keep principal bound', async () => {
    setSessionTokens('tok-profile', 'ref-profile')
    harness.requestMock
      .mockResolvedValueOnce(okResponse({ userId: 7, nickname: '旧昵称', imageStorage: 'cloud' }))
      .mockResolvedValueOnce(okResponse({ userId: 7, nickname: '新昵称', imageStorage: 'cloud' }))

    const profile = await getProfile()
    expect(profile.nickname).toBe('旧昵称')
    expect(getPrincipal()?.userId).toBe(7)

    const updated = await updateProfile({ nickname: '新昵称' })
    expect(updated.nickname).toBe('新昵称')
    expect(harness.requestMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        url: resolveApiUrl('/api/auth/profile'),
        method: 'PUT',
        data: { nickname: '新昵称' },
      }),
    )
  })

  it('logout sends best-effort POST /api/auth/logout with refreshToken and clears local session even if request fails', async () => {
    setSessionTokens('tok-logout', 'ref-logout', { userId: 15 })
    harness.requestMock.mockResolvedValueOnce(okResponse({ revoked: 1 }))

    logout()

    // Local session is cleared synchronously
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(getPrincipal()).toBeNull()
    expect(harness.requestMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: resolveApiUrl('/api/auth/logout'),
        method: 'POST',
        data: { refreshToken: 'ref-logout' },
        headers: expect.objectContaining({
          Authorization: 'Bearer tok-logout',
        }),
      }),
    )

    // Network/server failure during logout must never throw and must still clear local session
    setSessionTokens('tok-offline', 'ref-offline', { userId: 16 })
    harness.requestMock.mockRejectedValueOnce(new Error('network offline'))

    expect(() => logout()).not.toThrow()
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(getPrincipal()).toBeNull()

    // Flush microtasks to confirm no unhandled promise rejection escapes
    await Promise.resolve()
    await Promise.resolve()
  })
})

describe('ensureLoggedIn concurrency and fallback behavior', () => {
  it('dedupes concurrent ensureLoggedIn() calls into a single login flow', async () => {
    const codeGate = deferred<string>()
    harness.loginCodeMock.mockImplementation(() => codeGate.promise)

    let loginCalls = 0
    let profileCalls = 0
    harness.requestMock.mockImplementation(async (opts) => {
      if (opts.url.endsWith('/api/auth/login')) {
        loginCalls += 1
        return okResponse({
          token: 'shared-token',
          refreshToken: 'shared-refresh',
          isNewUser: false,
          nickname: '并发用户',
        })
      }
      if (opts.url.endsWith('/api/auth/profile')) {
        profileCalls += 1
        return okResponse({
          userId: 11,
          nickname: '并发用户',
          imageStorage: 'cloud',
        })
      }
      throw new Error(`Unexpected url: ${opts.url}`)
    })

    const p1 = ensureLoggedIn()
    const p2 = ensureLoggedIn()
    const p3 = ensureLoggedIn()

    codeGate.resolve('single-code')
    const results = await Promise.all([p1, p2, p3])

    expect(results).toEqual([true, true, true])
    expect(harness.loginCodeMock).toHaveBeenCalledTimes(1)
    expect(loginCalls).toBe(1)
    expect(profileCalls).toBe(1)
    expect(getPrincipal()?.userId).toBe(11)
  })

  it('resolves true immediately via profile check when existing token is valid', async () => {
    setSessionTokens('valid-token', 'valid-refresh')
    harness.requestMock.mockResolvedValueOnce(
      okResponse({ userId: 21, nickname: '已登录', imageStorage: 'cloud' }),
    )

    const ok = await ensureLoggedIn()
    expect(ok).toBe(true)
    expect(harness.loginCodeMock).not.toHaveBeenCalled()
    expect(harness.requestMock).toHaveBeenCalledTimes(1)
    expect(getPrincipal()?.userId).toBe(21)
  })

  it('falls back to silent refresh before full platform login when access token returns 401', async () => {
    setSessionTokens('expired-access', 'good-refresh')
    harness.requestMock
      .mockResolvedValueOnce(errorResponse(401, 'token expired'))
      .mockResolvedValueOnce(okResponse({ token: 'fresh-access', refreshToken: 'fresh-refresh' }))
      .mockResolvedValueOnce(okResponse({ userId: 55, nickname: '刷新用户', imageStorage: 'cloud' }))

    const ok = await ensureLoggedIn()
    expect(ok).toBe(true)
    expect(harness.loginCodeMock).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('fresh-access')
    expect(getRefreshToken()).toBe('fresh-refresh')
    expect(getPrincipal()?.userId).toBe(55)
  })

  it('resolves false on login failure and allows subsequent retries', async () => {
    harness.loginCodeMock.mockRejectedValueOnce(new Error('login cancelled'))
    expect(await ensureLoggedIn()).toBe(false)

    harness.loginCodeMock.mockResolvedValueOnce('retry-code')
    harness.requestMock
      .mockResolvedValueOnce(
        okResponse({ token: 'retry-tok', refreshToken: 'retry-ref', isNewUser: false, nickname: '重试' }),
      )
      .mockResolvedValueOnce(okResponse({ userId: 88, nickname: '重试', imageStorage: 'cloud' }))

    expect(await ensureLoggedIn()).toBe(true)
    expect(getPrincipal()?.userId).toBe(88)
  })
})

describe('single-flight 401 refresh retry', () => {
  it('triggers only ONE /api/auth/refresh for concurrent 401 responses and retries both cleanly', async () => {
    setSessionTokens('stale-token', 'valid-refresh')

    const refreshGate = deferred<HttpResponse<unknown>>()
    let refreshCallCount = 0

    harness.requestMock.mockImplementation(async (opts) => {
      if (opts.url.endsWith('/api/auth/refresh')) {
        refreshCallCount += 1
        expect(opts.method).toBe('POST')
        expect(opts.data).toEqual({ refreshToken: 'valid-refresh' })
        return refreshGate.promise
      }

      if (opts.headers?.Authorization === 'Bearer stale-token') {
        return errorResponse(401, 'jwt expired', { 'x-trace-id': 'tr-401' })
      }

      if (opts.headers?.Authorization === 'Bearer rotated-token') {
        if (opts.url.endsWith('/api/boards')) {
          return okResponse([{ id: 1, title: 'Board A' }])
        }
        if (opts.url.endsWith('/api/boards/1')) {
          return okResponse({ id: 1, title: 'Board A', cells: [] })
        }
      }

      throw new Error(`Unexpected request: ${opts.url} auth=${opts.headers?.Authorization}`)
    })

    const reqA = listBoards()
    const reqB = getBoard(1)

    // Allow both initial 401s to enter refreshAccessToken
    await Promise.resolve()
    await Promise.resolve()

    refreshGate.resolve(
      okResponse({
        token: 'rotated-token',
        refreshToken: 'rotated-refresh',
      }),
    )

    const [boards, detail] = await Promise.all([reqA, reqB])

    expect(refreshCallCount).toBe(1)
    expect(boards).toEqual([{ id: 1, title: 'Board A' }])
    expect(detail).toEqual({ id: 1, title: 'Board A', cells: [] })
    expect(getAccessToken()).toBe('rotated-token')
    expect(getRefreshToken()).toBe('rotated-refresh')
  })

  it('clears session and throws ApiError(401) when refresh fails', async () => {
    setSessionTokens('stale-token', 'dead-refresh')
    const authListener = vi.fn()
    onAuthChange(authListener)

    harness.requestMock.mockImplementation(async (opts) => {
      if (opts.url.endsWith('/api/auth/refresh')) {
        return errorResponse(401, 'refresh expired', { 'x-trace-id': 'tr-ref-dead' })
      }
      return errorResponse(401, 'jwt expired')
    })

    await expect(listBoards()).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      traceId: 'tr-ref-dead',
      message: 'refresh expired',
    })

    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    expect(authListener).toHaveBeenCalledTimes(1)
  })

  it('does not attempt refresh when skipAuthRetry is true or refresh token is absent', async () => {
    setSessionTokens('only-access')
    harness.requestMock.mockResolvedValueOnce(
      errorResponse(401, 'unauthorized', { 'x-trace-id': 'tr-no-ref' }),
    )

    await expect(listBoards()).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      traceId: 'tr-no-ref',
    })
    expect(harness.requestMock).toHaveBeenCalledTimes(1)

    setSessionTokens('access-with-ref', 'some-ref')
    harness.requestMock.mockResolvedValueOnce(errorResponse(401, 'unauthorized'))

    await expect(requestJson('/api/boards', { skipAuthRetry: true })).rejects.toBeInstanceOf(ApiError)
    expect(harness.requestMock).toHaveBeenCalledTimes(2)
  })
})

describe('boards API service', () => {
  it('supports board CRUD, clone, favorite, updateBoardCells, and deleteCellPhoto', async () => {
    setSessionTokens('tok-boards', 'ref-boards')

    // updateBoardCells sends note, locationName, clearPhoto, illustrationPath, completed
    harness.requestMock.mockResolvedValueOnce(
      okResponse([
        {
          position: 0,
          title: '咖啡馆',
          imageName: '',
          illustrationPath: 'illustrations/u1/coffee.png',
          completed: true,
          note: '美式很好喝',
          locationName: '武康路',
        },
      ]),
    )

    const updatedCells = await updateBoardCells(10, [
      {
        position: 0,
        title: '咖啡馆',
        illustrationPath: 'illustrations/u1/coffee.png',
        completed: true,
        note: '美式很好喝',
        locationName: '武康路',
        clearPhoto: true,
      },
    ])

    expect(updatedCells).toHaveLength(1)
    expect(harness.requestMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: resolveApiUrl('/api/boards/10/cells'),
        method: 'PUT',
        data: {
          cells: [
            {
              position: 0,
              title: '咖啡馆',
              illustrationPath: 'illustrations/u1/coffee.png',
              completed: true,
              note: '美式很好喝',
              locationName: '武康路',
              clearPhoto: true,
            },
          ],
        },
      }),
    )

    // deleteCellPhoto unwraps { cells } from DELETE /api/boards/:id/cells/:pos/photo
    harness.requestMock.mockResolvedValueOnce(
      okResponse({
        cells: [{ position: 2, title: '涂鸦', imageName: '', completed: false }],
      }),
    )
    const afterDelete = await deleteCellPhoto(10, 2)
    expect(afterDelete).toEqual([{ position: 2, title: '涂鸦', imageName: '', completed: false }])
    expect(harness.requestMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: resolveApiUrl('/api/boards/10/cells/2/photo'),
        method: 'DELETE',
      }),
    )

    // createBoard, updateBoard, cloneBoard, toggleFavoriteBoard, deleteBoard
    harness.requestMock
      .mockResolvedValueOnce(okResponse({ id: 12, title: '周日散步', gridSize: 4, cells: [] }))
      .mockResolvedValueOnce(okResponse({ id: 12, title: '周日漫步', gridSize: 4 }))
      .mockResolvedValueOnce(okResponse({ id: 13, title: '副本', gridSize: 4, cells: [] }))
      .mockResolvedValueOnce(okResponse({ isFavorite: true }))
      .mockResolvedValueOnce({ statusCode: 200, data: { success: true }, headers: {} })

    const created = await createBoard({ title: '周日散步', gridSize: 4 })
    expect(created.id).toBe(12)
    const renamed = await updateBoard(12, { title: '周日漫步' })
    expect(renamed.title).toBe('周日漫步')
    const cloned = await cloneBoard(12, '副本')
    expect(cloned.id).toBe(13)
    const fav = await toggleFavoriteBoard(12)
    expect(fav).toEqual({ isFavorite: true })
    await deleteBoard(13)

    expect(harness.requestMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: resolveApiUrl('/api/boards/13'),
        method: 'DELETE',
      }),
    )
  })
})

describe('uploads API service (unified uploadMedia with 401 retry)', () => {
  it('uploadCellPhoto retries once after 401 via single-flight refresh', async () => {
    setSessionTokens('expired-upload-tok', 'valid-upload-ref')

    harness.uploadMock
      .mockResolvedValueOnce(errorResponse(401, 'jwt expired'))
      .mockResolvedValueOnce(
        okResponse({
          fileName: 'photos/u1/b5/img.jpg',
          url: 'https://cdn.example.com/photos/u1/b5/img.jpg',
        }),
      )

    harness.requestMock.mockResolvedValueOnce(
      okResponse({ token: 'fresh-upload-tok', refreshToken: 'fresh-upload-ref' }),
    )

    const result = await uploadCellPhoto('/tmp/photo.jpg', 5, 3)

    expect(result).toEqual({
      fileName: 'photos/u1/b5/img.jpg',
      url: 'https://cdn.example.com/photos/u1/b5/img.jpg',
    })
    expect(harness.uploadMock).toHaveBeenCalledTimes(2)
    expect(harness.uploadMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        url: resolveApiUrl('/api/upload'),
        filePath: '/tmp/photo.jpg',
        name: 'image',
        formData: { boardId: '5', position: '3' },
        headers: expect.objectContaining({ Authorization: 'Bearer expired-upload-tok' }),
      }),
    )
    expect(harness.uploadMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer fresh-upload-tok' }),
      }),
    )
  })

  it('uploadCellIllustration posts to /api/upload/illustration and handles 401 retry + string JSON', async () => {
    setSessionTokens('expired-illust-tok', 'valid-illust-ref')

    harness.uploadMock
      .mockResolvedValueOnce({
        statusCode: 401,
        data: JSON.stringify({ success: false, error: 'expired' }),
        headers: {},
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        data: JSON.stringify({
          success: true,
          data: {
            illustrationPath: 'illustrations/u1/art.png',
            illustrationUrl: 'https://cdn.example.com/illustrations/u1/art.png',
          },
        }),
        headers: {},
      })

    harness.requestMock.mockResolvedValueOnce(
      okResponse({ token: 'fresh-illust-tok', refreshToken: 'fresh-illust-ref' }),
    )

    const result = await uploadCellIllustration('/tmp/art.png')

    expect(result).toEqual({
      illustrationPath: 'illustrations/u1/art.png',
      illustrationUrl: 'https://cdn.example.com/illustrations/u1/art.png',
    })
    expect(harness.uploadMock).toHaveBeenCalledTimes(2)
    expect(harness.uploadMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        url: resolveApiUrl('/api/upload/illustration'),
        filePath: '/tmp/art.png',
        name: 'image',
        headers: expect.objectContaining({ Authorization: 'Bearer fresh-illust-tok' }),
      }),
    )
  })
})

describe('templates API service', () => {
  it('createTemplateSnapshot sends visibility: unlisted and cells[].illustrationPath', async () => {
    setSessionTokens('tok-tpl', 'ref-tpl')

    const snapshotPayload = {
      title: '法租界漫步',
      gridSize: 3,
      visibility: 'unlisted' as const,
      cells: Array.from({ length: 9 }, (_, position) => ({
        position,
        title: `格 ${position}`,
        illustrationPath: position === 0 ? 'illustrations/u1/tree.png' : undefined,
      })),
    }

    harness.requestMock.mockResolvedValueOnce(
      okResponse({
        id: 101,
        userId: 1,
        ...snapshotPayload,
        isPinned: false,
        favoriteCount: 0,
        isFavorite: false,
        authorName: '玩家',
        useCount: 0,
        status: 'active',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }),
    )

    const tpl = await createTemplateSnapshot(snapshotPayload)
    expect(tpl.id).toBe(101)
    expect(tpl.visibility).toBe('unlisted')
    expect(harness.requestMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: resolveApiUrl('/api/templates'),
        method: 'POST',
        data: snapshotPayload,
      }),
    )
  })

  it('supports getTemplate, useTemplate, listTemplates, listMyTemplates, toggleFavoriteTemplate, deleteTemplate, and getPublishQuota', async () => {
    setSessionTokens('tok-tpl', 'ref-tpl')

    harness.requestMock
      .mockResolvedValueOnce(okResponse({ id: 101, title: '法租界漫步', visibility: 'unlisted' }))
      .mockResolvedValueOnce(okResponse({ id: 202, title: '我的副本', gridSize: 3, cells: [] }))
      .mockResolvedValueOnce(okResponse({ templates: [], total: 0, page: 2, limit: 10 }))
      .mockResolvedValueOnce(okResponse({ templates: [], total: 0 }))
      // Server returns `{ favorite, favoriteCount }`, client normalizes to `{ isFavorite, favoriteCount }`
      .mockResolvedValueOnce(okResponse({ favorite: true, favoriteCount: 5 }))
      .mockResolvedValueOnce({ statusCode: 200, data: { success: true }, headers: {} })
      .mockResolvedValueOnce(
        okResponse({ dailyLimit: 3, dailyUsed: 1, dailyRemaining: 2, totalLimit: 30, totalUsed: 4 }),
      )

    const fetched = await getTemplate(101)
    expect(fetched.id).toBe(101)

    const usedBoard = await useTemplate(101, '我的副本')
    expect(usedBoard.id).toBe(202)
    expect(harness.requestMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        url: resolveApiUrl('/api/templates/101/use'),
        method: 'POST',
        data: { title: '我的副本' },
      }),
    )

    await listTemplates({
      category: 'creative',
      favorite: true,
      keyword: '城市 漫步',
      sort: 'popular',
      page: 2,
      limit: 10,
    })
    expect(harness.requestMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        url: resolveApiUrl(
          '/api/templates?category=creative&favorite=true&keyword=%E5%9F%8E%E5%B8%82%20%E6%BC%AB%E6%AD%A5&sort=popular&page=2&limit=10',
        ),
        method: 'GET',
      }),
    )

    const mine = await listMyTemplates()
    expect(mine).toEqual({ templates: [], total: 0 })

    const fav = await toggleFavoriteTemplate(101)
    expect(fav).toEqual({ isFavorite: true, favoriteCount: 5 })

    await deleteTemplate(101)
    expect(harness.requestMock).toHaveBeenNthCalledWith(
      6,
      expect.objectContaining({
        url: resolveApiUrl('/api/templates/101'),
        method: 'DELETE',
      }),
    )

    const quota = await getPublishQuota()
    expect(quota.dailyRemaining).toBe(2)
  })

  it('propagates shareToken in getTemplate(id, shareToken) and useTemplate(id, title, shareToken)', async () => {
    setSessionTokens('tok-tpl', 'ref-tpl')

    harness.requestMock
      .mockResolvedValueOnce(okResponse({ id: 101, title: '好友分享卡', visibility: 'unlisted' }))
      .mockResolvedValueOnce(okResponse({ id: 202, title: '自定义标题', gridSize: 3, cells: [] }))
      .mockResolvedValueOnce(okResponse({ id: 203, title: '好友分享卡', gridSize: 3, cells: [] }))

    await getTemplate(101, 'tok+secret/1')
    expect(harness.requestMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        url: resolveApiUrl('/api/templates/101?token=tok%2Bsecret%2F1'),
        method: 'GET',
      }),
    )

    await useTemplate(101, '自定义标题', 'tok+secret/1')
    expect(harness.requestMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        url: resolveApiUrl('/api/templates/101/use'),
        method: 'POST',
        data: { title: '自定义标题', token: 'tok+secret/1' },
      }),
    )

    await useTemplate(101, undefined, 'tok+secret/1')
    expect(harness.requestMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        url: resolveApiUrl('/api/templates/101/use'),
        method: 'POST',
        data: { token: 'tok+secret/1' },
      }),
    )
  })
})

describe('feedback & moderation API service', () => {
  it('supports checkContent, createFeedback, and listMyFeedback', async () => {
    setSessionTokens('tok-fb', 'ref-fb')

    harness.requestMock
      .mockResolvedValueOnce(okResponse({ pass: true }))
      .mockResolvedValueOnce(okResponse({ issueUrl: 'https://github.com/org/repo/issues/1', issueNumber: 1 }))
      .mockResolvedValueOnce(
        okResponse({
          issues: [
            {
              number: 1,
              title: '[Bug] 图片导出模糊',
              url: 'https://github.com/org/repo/issues/1',
              state: 'open',
              createdAt: '2026-01-01T00:00:00Z',
            },
          ],
        }),
      )

    const mod = await checkContent('测试文本')
    expect(mod).toEqual({ pass: true })
    expect(harness.requestMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        url: resolveApiUrl('/api/moderation/check'),
        method: 'POST',
        data: { text: '测试文本' },
      }),
    )

    const created = await createFeedback({
      type: 'bug',
      title: '图片导出模糊',
      content: '导出拍立得图片清晰度偏低',
    })
    expect(created.issueNumber).toBe(1)

    const issues = await listMyFeedback()
    expect(issues).toHaveLength(1)
    expect(issues[0]?.number).toBe(1)
    expect(harness.requestMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        url: resolveApiUrl('/api/feedback/mine'),
        method: 'GET',
      }),
    )
  })
})
