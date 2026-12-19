import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPlatform, resetPlatform, setPlatform, type PlatformAdapter } from '@/platform'

type UniMock = Record<string, unknown>

function setUniMock(mock: UniMock): void {
  vi.stubGlobal('uni', mock)
}

beforeEach(() => {
  resetPlatform()
})

afterEach(() => {
  resetPlatform()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('platform registry (getPlatform / setPlatform / resetPlatform)', () => {
  it('lazily instantiates the default mp-weixin platform and caches the instance', () => {
    const first = getPlatform()
    const second = getPlatform()
    expect(first.name).toBe('mp-weixin')
    expect(first).toBe(second)
  })

  it('isolates custom platforms via setPlatform and restores default via resetPlatform', () => {
    const defaultBefore = getPlatform()
    const fakeAdapter: PlatformAdapter = {
      name: 'test-ios',
      storage: {
        get: () => undefined,
        set: () => true,
        remove: () => true,
        keys: () => [],
      },
      http: {
        request: vi.fn(),
        upload: vi.fn(),
        download: vi.fn(),
      },
      auth: {
        loginCode: async () => 'apple-token',
      },
      media: {
        persistFile: async (path) => path,
        removeFile: async () => true,
        fileExists: async () => true,
        saveImageToAlbum: async () => ({ ok: true }),
      },
      share: {
        buildTemplateSharePayload: ({ templateId, title }) => ({
          title,
          path: `/share/${templateId}`,
        }),
      },
      network: {
        isOnline: async () => true,
        onStatusChange: () => () => {},
      },
    }

    setPlatform(fakeAdapter)
    expect(getPlatform()).toBe(fakeAdapter)
    expect(getPlatform().name).toBe('test-ios')

    resetPlatform()
    const defaultAfter = getPlatform()
    expect(defaultAfter.name).toBe('mp-weixin')
    expect(defaultAfter).not.toBe(fakeAdapter)
    expect(defaultAfter).not.toBe(defaultBefore)
  })
})

describe('mp-weixin storage adapter', () => {
  it('reads, writes, removes, and lists keys safely', () => {
    const store = new Map<string, unknown>()
    setUniMock({
      getStorageSync: (key: string) => (store.has(key) ? store.get(key) : ''),
      setStorageSync: (key: string, value: unknown) => {
        store.set(key, value)
      },
      removeStorageSync: (key: string) => {
        store.delete(key)
      },
      getStorageInfoSync: () => ({ keys: [...store.keys()] }),
    })

    const { storage } = getPlatform()
    expect(storage.get('missing')).toBeUndefined()
    expect(storage.set('board', { id: 1 })).toBe(true)
    expect(storage.set('flag', false)).toBe(true)
    expect(storage.set('count', 0)).toBe(true)
    expect(storage.get<{ id: number }>('board')).toEqual({ id: 1 })
    expect(storage.get<boolean>('flag')).toBe(false)
    expect(storage.get<number>('count')).toBe(0)
    expect(storage.keys()).toEqual(['board', 'flag', 'count'])
    expect(storage.remove('board')).toBe(true)
    expect(storage.get('board')).toBeUndefined()
  })

  it('returns false / undefined / [] without throwing when storage quota or serialization fails', () => {
    setUniMock({
      getStorageSync: () => {
        throw new Error('getStorageSync:fail corrupted')
      },
      setStorageSync: () => {
        throw new Error('setStorageSync:fail exceed storage item limit')
      },
      removeStorageSync: () => {
        throw new Error('removeStorageSync:fail')
      },
      getStorageInfoSync: () => {
        throw new Error('getStorageInfoSync:fail')
      },
    })

    const { storage } = getPlatform()
    expect(storage.set('k', { big: true })).toBe(false)
    expect(storage.get('k')).toBeUndefined()
    expect(storage.remove('k')).toBe(false)
    expect(storage.keys()).toEqual([])
  })
})

describe('mp-weixin http adapter', () => {
  it('normalizes response headers to lowercase and forwards request options', async () => {
    const requestMock = vi.fn((opts: Record<string, unknown>) => {
      const success = opts.success as (res: unknown) => void
      success({
        statusCode: 200,
        data: { ok: true },
        header: {
          'Content-Type': 'application/json',
          'X-Request-Id': 'req-42',
          'Set-Cookie': ['a=1', 'b=2'],
        },
      })
    })
    setUniMock({ request: requestMock })

    const res = await getPlatform().http.request<{ ok: boolean }>({
      url: 'https://api.example.com/boards',
      method: 'PATCH',
      data: { title: 'Walk' },
      headers: { Authorization: 'Bearer tok' },
      timeoutMs: 5000,
    })

    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(requestMock.mock.calls[0]?.[0]).toMatchObject({
      url: 'https://api.example.com/boards',
      method: 'PATCH',
      data: { title: 'Walk' },
      header: { Authorization: 'Bearer tok' },
      timeout: 5000,
    })
    expect(res).toEqual({
      statusCode: 200,
      data: { ok: true },
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'req-42',
        'set-cookie': 'a=1, b=2',
      },
    })
  })

  it('preserves error message when http.request fails', async () => {
    setUniMock({
      request: (opts: { fail: (err: unknown) => void }) => {
        opts.fail({ errMsg: 'request:fail timeout' })
      },
    })

    await expect(
      getPlatform().http.request({ url: 'https://api.example.com/slow' }),
    ).rejects.toThrow('request:fail timeout')
  })

  it('parses JSON response strings and normalizes headers in http.upload', async () => {
    const uploadMock = vi.fn((opts: Record<string, unknown>) => {
      const success = opts.success as (res: unknown) => void
      success({
        statusCode: 201,
        data: JSON.stringify({ photoKey: 'u/1/abc.jpg' }),
        header: { 'X-Upload-Id': 'up-7' },
      })
    })
    setUniMock({ uploadFile: uploadMock })

    const res = await getPlatform().http.upload<{ photoKey: string }>({
      url: 'https://api.example.com/upload',
      filePath: 'wxfile://tmp/a.jpg',
      name: 'file',
      formData: { boardId: '9' },
      headers: { Authorization: 'Bearer tok' },
      timeoutMs: 10000,
    })

    expect(uploadMock.mock.calls[0]?.[0]).toMatchObject({
      url: 'https://api.example.com/upload',
      filePath: 'wxfile://tmp/a.jpg',
      name: 'file',
      formData: { boardId: '9' },
      header: { Authorization: 'Bearer tok' },
      timeout: 10000,
    })
    expect(res).toEqual({
      statusCode: 201,
      data: { photoKey: 'u/1/abc.jpg' },
      headers: { 'x-upload-id': 'up-7' },
    })
  })

  it('returns raw string when http.upload body is not valid JSON', async () => {
    setUniMock({
      uploadFile: (opts: { success: (res: unknown) => void }) => {
        opts.success({ statusCode: 502, data: 'Bad Gateway' })
      },
    })

    const res = await getPlatform().http.upload<string>({
      url: 'https://api.example.com/upload',
      filePath: 'wxfile://tmp/a.jpg',
      name: 'file',
    })

    expect(res).toEqual({ statusCode: 502, data: 'Bad Gateway', headers: {} })
  })

  it('resolves tempFilePath and statusCode in http.download', async () => {
    const downloadMock = vi.fn((opts: { success: (res: unknown) => void }) => {
      opts.success({ tempFilePath: 'wxfile://tmp/dl.png', statusCode: 200 })
    })
    setUniMock({ downloadFile: downloadMock })

    const res = await getPlatform().http.download('https://cdn.example.com/a.png', {
      Authorization: 'Bearer tok',
    })

    expect(downloadMock.mock.calls[0]?.[0]).toMatchObject({
      url: 'https://cdn.example.com/a.png',
      header: { Authorization: 'Bearer tok' },
    })
    expect(res).toEqual({ tempFilePath: 'wxfile://tmp/dl.png', statusCode: 200 })
  })
})

describe('mp-weixin auth adapter', () => {
  it('returns the login code from uni.login', async () => {
    const loginMock = vi.fn((opts: { success: (res: { code: string }) => void }) => {
      opts.success({ code: 'wx-code-123' })
    })
    setUniMock({ login: loginMock })

    await expect(getPlatform().auth.loginCode()).resolves.toBe('wx-code-123')
    expect(loginMock.mock.calls[0]?.[0]).toMatchObject({ provider: 'weixin' })
  })

  it('rejects when uni.login returns an empty code or fails', async () => {
    setUniMock({
      login: (opts: { success: (res: { code: string }) => void }) => {
        opts.success({ code: '' })
      },
    })
    await expect(getPlatform().auth.loginCode()).rejects.toThrow('did not return a code')

    setUniMock({
      login: (opts: { fail: (err: unknown) => void }) => {
        opts.fail({ errMsg: 'login:fail network error' })
      },
    })
    await expect(getPlatform().auth.loginCode()).rejects.toThrow('login:fail network error')
  })
})

describe('mp-weixin media adapter', () => {
  it('persists files via FileSystemManager.saveFile and rejects on failure instead of returning temp path', async () => {
    setUniMock({
      getFileSystemManager: () => ({
        saveFile: (opts: { success: (res: { savedFilePath: string }) => void }) => {
          opts.success({ savedFilePath: 'wxfile://store/photo.jpg' })
        },
      }),
    })
    await expect(getPlatform().media.persistFile('wxfile://tmp/photo.jpg')).resolves.toBe(
      'wxfile://store/photo.jpg',
    )

    setUniMock({
      getFileSystemManager: () => ({
        saveFile: (opts: { fail: (err: unknown) => void }) => {
          opts.fail({ errMsg: 'saveFile:fail exceed max size' })
        },
      }),
    })
    await expect(getPlatform().media.persistFile('wxfile://tmp/photo.jpg')).rejects.toThrow(
      'saveFile:fail exceed max size',
    )
  })

  it('falls back to uni.saveFile, and falls back to tempFilePath only when persistence APIs are unavailable', async () => {
    setUniMock({
      saveFile: (opts: { success: (res: { savedFilePath: string }) => void }) => {
        opts.success({ savedFilePath: 'wxfile://legacy/photo.jpg' })
      },
    })
    await expect(getPlatform().media.persistFile('wxfile://tmp/photo.jpg')).resolves.toBe(
      'wxfile://legacy/photo.jpg',
    )

    setUniMock({})
    await expect(getPlatform().media.persistFile('wxfile://tmp/photo.jpg')).resolves.toBe(
      'wxfile://tmp/photo.jpg',
    )
  })

  it('removeFile tries removeSavedFile then unlink and returns false without throwing when file is gone', async () => {
    const removeSavedFile = vi.fn((opts: { fail: () => void }) => opts.fail())
    const unlink = vi.fn((opts: { success: () => void }) => opts.success())
    setUniMock({
      getFileSystemManager: () => ({ removeSavedFile, unlink }),
    })

    await expect(getPlatform().media.removeFile('wxfile://usr/photo.jpg')).resolves.toBe(true)
    expect(removeSavedFile).toHaveBeenCalledTimes(1)
    expect(unlink).toHaveBeenCalledTimes(1)

    setUniMock({
      getFileSystemManager: () => ({
        removeSavedFile: (opts: { fail: () => void }) => opts.fail(),
        unlink: (opts: { fail: () => void }) => opts.fail(),
      }),
    })
    await expect(getPlatform().media.removeFile('wxfile://usr/missing.jpg')).resolves.toBe(false)
  })

  it('fileExists wraps FileSystemManager.access', async () => {
    const access = vi.fn((opts: { path: string; success: () => void; fail: () => void }) => {
      if (opts.path.endsWith('exists.jpg')) {
        opts.success()
      } else {
        opts.fail()
      }
    })
    setUniMock({
      getFileSystemManager: () => ({ access }),
    })

    await expect(getPlatform().media.fileExists('wxfile://store/exists.jpg')).resolves.toBe(true)
    await expect(getPlatform().media.fileExists('wxfile://store/gone.jpg')).resolves.toBe(false)
    await expect(getPlatform().media.fileExists('')).resolves.toBe(false)
  })

  it('saveImageToAlbum settles cleanly with error when getSetting fails (never hangs)', async () => {
    const saveMock = vi.fn()
    setUniMock({
      getSetting: (opts: { fail: (err: unknown) => void }) => {
        opts.fail({ errMsg: 'getSetting:fail system error' })
      },
      saveImageToPhotosAlbum: saveMock,
    })

    const result = await getPlatform().media.saveImageToAlbum('wxfile://tmp/poster.png')
    expect(result).toEqual({
      ok: false,
      reason: 'error',
      message: 'getSetting:fail system error',
    })
    expect(saveMock).not.toHaveBeenCalled()
  })

  it('saveImageToAlbum recovers when previously denied and user grants permission in openSetting', async () => {
    const showModal = vi.fn((opts: { success: (res: { confirm: boolean; cancel: boolean }) => void }) => {
      opts.success({ confirm: true, cancel: false })
    })
    const openSetting = vi.fn(
      (opts: { success: (res: { authSetting: Record<string, boolean> }) => void }) => {
        opts.success({ authSetting: { 'scope.writePhotosAlbum': true } })
      },
    )
    const saveImageToPhotosAlbum = vi.fn((opts: { filePath: string; success: () => void }) => {
      opts.success()
    })
    setUniMock({
      getSetting: (opts: { success: (res: { authSetting: Record<string, boolean> }) => void }) => {
        opts.success({ authSetting: { 'scope.writePhotosAlbum': false } })
      },
      showModal,
      openSetting,
      saveImageToPhotosAlbum,
    })

    const result = await getPlatform().media.saveImageToAlbum('wxfile://tmp/poster.png')
    expect(result).toEqual({ ok: true })
    expect(showModal).toHaveBeenCalledTimes(1)
    expect(openSetting).toHaveBeenCalledTimes(1)
    expect(saveImageToPhotosAlbum).toHaveBeenCalledTimes(1)
  })

  it('saveImageToAlbum returns cancelled when user declines settings prompt', async () => {
    const openSetting = vi.fn()
    const saveImageToPhotosAlbum = vi.fn()
    setUniMock({
      getSetting: (opts: { success: (res: { authSetting: Record<string, boolean> }) => void }) => {
        opts.success({ authSetting: { 'scope.writePhotosAlbum': false } })
      },
      showModal: (opts: { success: (res: { confirm: boolean; cancel: boolean }) => void }) => {
        opts.success({ confirm: false, cancel: true })
      },
      openSetting,
      saveImageToPhotosAlbum,
    })

    const result = await getPlatform().media.saveImageToAlbum('wxfile://tmp/poster.png')
    expect(result).toEqual({ ok: false, reason: 'cancelled' })
    expect(openSetting).not.toHaveBeenCalled()
    expect(saveImageToPhotosAlbum).not.toHaveBeenCalled()
  })

  it('saveImageToAlbum calls authorize when permission is unset and reports denied when rejected', async () => {
    const authorize = vi.fn((opts: { fail: (err: unknown) => void }) => {
      opts.fail({ errMsg: 'authorize:fail auth deny' })
    })
    const saveImageToPhotosAlbum = vi.fn()
    setUniMock({
      getSetting: (opts: { success: (res: { authSetting: Record<string, boolean> }) => void }) => {
        opts.success({ authSetting: {} })
      },
      authorize,
      saveImageToPhotosAlbum,
    })

    const result = await getPlatform().media.saveImageToAlbum('wxfile://tmp/poster.png')
    expect(result).toEqual({
      ok: false,
      reason: 'denied',
      message: 'authorize:fail auth deny',
    })
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(saveImageToPhotosAlbum).not.toHaveBeenCalled()
  })

  it('saveImageToAlbum returns cancelled when saveImageToPhotosAlbum fails with cancel', async () => {
    setUniMock({
      getSetting: (opts: { success: (res: { authSetting: Record<string, boolean> }) => void }) => {
        opts.success({ authSetting: { 'scope.writePhotosAlbum': true } })
      },
      saveImageToPhotosAlbum: (opts: { fail: (err: unknown) => void }) => {
        opts.fail({ errMsg: 'saveImageToPhotosAlbum:fail cancel' })
      },
    })

    const result = await getPlatform().media.saveImageToAlbum('wxfile://tmp/poster.png')
    expect(result).toEqual({
      ok: false,
      reason: 'cancelled',
      message: 'saveImageToPhotosAlbum:fail cancel',
    })
  })
})

describe('mp-weixin share adapter', () => {
  it('builds the expected template share payload with and without shareToken and imageUrl', () => {
    const { share } = getPlatform()

    expect(
      share.buildTemplateSharePayload({
        templateId: 42,
        title: '周末咖啡馆漫游',
      }),
    ).toEqual({
      title: '一起玩「周末咖啡馆漫游」城市漫步 Bingo',
      path: '/pages/index/index?shareTemplateId=42',
    })

    expect(
      share.buildTemplateSharePayload({
        templateId: 42,
        title: '周末咖啡馆漫游',
        shareToken: 'tok_abc+123',
      }),
    ).toEqual({
      title: '一起玩「周末咖啡馆漫游」城市漫步 Bingo',
      path: '/pages/index/index?shareTemplateId=42&shareToken=tok_abc%2B123',
    })

    expect(
      share.buildTemplateSharePayload({
        templateId: 7,
        title: '老街寻宝',
        shareToken: 'deadbeef01234567',
        imageUrl: 'https://cdn.example.com/share.png',
      }),
    ).toEqual({
      title: '一起玩「老街寻宝」城市漫步 Bingo',
      path: '/pages/index/index?shareTemplateId=7&shareToken=deadbeef01234567',
      imageUrl: 'https://cdn.example.com/share.png',
    })
  })
})

describe('mp-weixin network adapter', () => {
  it('reports online status from uni.getNetworkType', async () => {
    setUniMock({
      getNetworkType: (opts: { success: (res: { networkType: string }) => void }) => {
        opts.success({ networkType: 'none' })
      },
    })
    await expect(getPlatform().network.isOnline()).resolves.toBe(false)

    setUniMock({
      getNetworkType: (opts: { success: (res: { networkType: string }) => void }) => {
        opts.success({ networkType: 'wifi' })
      },
    })
    await expect(getPlatform().network.isOnline()).resolves.toBe(true)
  })

  it('subscribes and idempotently unsubscribes via onNetworkStatusChange / offNetworkStatusChange', () => {
    let registered: ((res: { isConnected: boolean; networkType: string }) => void) | null = null
    const onNetworkStatusChange = vi.fn(
      (cb: (res: { isConnected: boolean; networkType: string }) => void) => {
        registered = cb
      },
    )
    const offNetworkStatusChange = vi.fn()
    setUniMock({ onNetworkStatusChange, offNetworkStatusChange })

    const events: boolean[] = []
    const unsubscribe = getPlatform().network.onStatusChange((online) => {
      events.push(online)
    })

    expect(onNetworkStatusChange).toHaveBeenCalledTimes(1)
    registered?.({ isConnected: false, networkType: 'none' })
    registered?.({ isConnected: true, networkType: '4g' })
    expect(events).toEqual([false, true])

    unsubscribe()
    unsubscribe()
    expect(offNetworkStatusChange).toHaveBeenCalledTimes(1)
    expect(offNetworkStatusChange).toHaveBeenCalledWith(registered)
  })
})
