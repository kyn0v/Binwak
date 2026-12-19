import { EffectScope, effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Board,
  BoardDetail,
  Cell,
  Template,
  UploadIllustrationResponse,
} from '../../shared/types'
import {
  DEFAULT_WORDS,
  NICETRY_WORDS,
  PRESET_PACKS,
  countBingoLines,
} from '../../shared/constants'
import { STORAGE_KEYS } from '@/config/storageKeys'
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
  resetApiClientState,
  setSessionTokens,
} from '@/services/api'
import {
  loadReadCache,
  resetAppStore,
  saveReadCache,
  useAppStore,
  type AccountReadCache,
  type CachedBoard,
} from '@/stores'

interface FakePlatformHarness {
  platform: PlatformAdapter
  storageMap: Map<string, unknown>
  requestMock: ReturnType<typeof vi.fn<(options: HttpRequestOptions) => Promise<HttpResponse<unknown>>>>
  uploadMock: ReturnType<typeof vi.fn<(options: UploadOptions) => Promise<HttpResponse<unknown>>>>
  setOnline(online: boolean): void
}

function createFakePlatform(initialOnline = true): FakePlatformHarness {
  const storageMap = new Map<string, unknown>()
  let online = initialOnline
  const networkListeners = new Set<(isOnline: boolean) => void>()

  const requestMock = vi.fn<(options: HttpRequestOptions) => Promise<HttpResponse<unknown>>>()
  const uploadMock = vi.fn<(options: UploadOptions) => Promise<HttpResponse<unknown>>>()

  const storage: StorageAdapter = {
    get<T = unknown>(key: string): T | undefined {
      return storageMap.has(key) ? (storageMap.get(key) as T) : undefined
    },
    set(key: string, value: unknown): boolean {
      storageMap.set(key, value)
      return true
    },
    remove(key: string): boolean {
      storageMap.delete(key)
      return true
    },
    keys(): string[] {
      return [...storageMap.keys()]
    },
  }

  const platform: PlatformAdapter = {
    name: 'fake-appstore-platform',
    storage,
    http: {
      request: <T = unknown>(options: HttpRequestOptions) =>
        requestMock(options) as Promise<HttpResponse<T>>,
      upload: <T = unknown>(options: UploadOptions) =>
        uploadMock(options) as Promise<HttpResponse<T>>,
      download: vi.fn(async () => ({ tempFilePath: '/tmp/download.png', statusCode: 200 })),
    },
    auth: {
      loginCode: vi.fn(async () => 'wx-test-code'),
    },
    media: {
      persistFile: vi.fn(async (tempFilePath: string) => tempFilePath),
      removeFile: vi.fn(async () => true),
      fileExists: vi.fn(async () => true),
      saveImageToAlbum: vi.fn(async () => ({ ok: true as const })),
    },
    share: {
      buildTemplateSharePayload: ({ templateId, title, shareToken, imageUrl }) => ({
        title,
        path: `/pages/index/index?shareTemplateId=${templateId}${shareToken ? `&shareToken=${encodeURIComponent(shareToken)}` : ''}`,
        ...(imageUrl ? { imageUrl } : {}),
      }),
    },
    network: {
      isOnline: async () => online,
      onStatusChange: (listener) => {
        networkListeners.add(listener)
        return () => {
          networkListeners.delete(listener)
        }
      },
    },
  }

  return {
    platform,
    storageMap,
    requestMock,
    uploadMock,
    setOnline(nextOnline: boolean) {
      online = nextOnline
      for (const listener of networkListeners) {
        listener(nextOnline)
      }
    },
  }
}

function okResponse<T>(data: T): HttpResponse<unknown> {
  return {
    statusCode: 200,
    data: { success: true, data },
    headers: {},
  }
}

function makeServerBoardDetail(
  id: number,
  gridSize: number,
  title: string,
  cellTitles?: string[],
): BoardDetail {
  const total = gridSize * gridSize
  const cells: Cell[] = Array.from({ length: total }, (_, position) => ({
    position,
    title: cellTitles?.[position] ?? '',
    illustrationPath: '',
    imageName: '',
    completed: false,
    note: '',
    locationName: '',
  }))
  return {
    id,
    userId: 1,
    sourceTemplateId: null,
    title,
    gridSize,
    theme: 'mono',
    isFavorite: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    cells,
  }
}

function toBoardSummary(detail: BoardDetail): Board {
  return {
    id: detail.id,
    userId: detail.userId,
    sourceTemplateId: detail.sourceTemplateId,
    title: detail.title,
    gridSize: detail.gridSize,
    theme: detail.theme,
    isFavorite: detail.isFavorite,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    completedCount: detail.cells.filter((cell) => cell.completed).length,
    totalCount: detail.cells.length,
  }
}

function makeCachedBoard(id: number, gridSize: number, title: string): CachedBoard {
  const total = gridSize * gridSize
  return {
    id,
    sourceTemplateId: null,
    title,
    gridSize,
    theme: 'mono',
    isFavorite: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    cells: Array.from({ length: total }, (_, position) => ({
      position,
      title: `词条 ${position}`,
      illustrationPath: '',
      imageName: '',
      completed: false,
      note: '',
      locationName: '',
    })),
  }
}

function requestPath(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return url
  }
}

describe('useAppStore', () => {
  let harness: FakePlatformHarness

  beforeEach(() => {
    resetAppStore()
    resetApiClientState()
    resetPlatform()
    harness = createFakePlatform(true)
    setPlatform(harness.platform)
  })

  afterEach(() => {
    resetAppStore()
    resetApiClientState()
    resetPlatform()
    vi.restoreAllMocks()
  })

  it('bootstrap() hydrates offline Read Cache cleanly without throwing when network is offline', async () => {
    harness.setOnline(false)

    const cachedBoard = makeCachedBoard(10, 3, '离线城市漫步')
    cachedBoard.cells[0].completed = true
    const cache: AccountReadCache = {
      version: 2,
      activeBoardId: cachedBoard.id,
      boards: { [String(cachedBoard.id)]: cachedBoard },
      updatedAt: '2026-01-02T00:00:00.000Z',
    }
    saveReadCache('guest', cache, harness.platform.storage)

    const store = useAppStore()
    await expect(store.bootstrap()).resolves.toBeUndefined()

    expect(store.isOffline.value).toBe(true)
    expect(store.activeBoardId.value).toBe(10)
    expect(store.activeBoard.value?.title).toBe('离线城市漫步')
    expect(store.activeBoard.value?.cells[0].completed).toBe(true)
    expect(store.boards.value).toHaveLength(1)
    expect(harness.requestMock).not.toHaveBeenCalled()
  })

  it('createNewBoard({ title, gridSize: 5, presetPackId: "nicetry" }) creates board and fills 25 NiceTry preset words', async () => {
    setSessionTokens('access-token-1', 'refresh-token-1')

    const serverBoards = new Map<number, BoardDetail>()
    let capturedPatchBody: { cells: Array<{ position: number; title?: string }> } | undefined

    harness.requestMock.mockImplementation(async (options) => {
      const path = requestPath(options.url)
      const method = options.method ?? 'GET'

      if (path === '/api/boards' && method === 'POST') {
        const body = options.data as { title?: string; gridSize?: number }
        const created = makeServerBoardDetail(101, body.gridSize ?? 5, body.title ?? 'Nice Try')
        serverBoards.set(created.id, created)
        return okResponse(created)
      }

      if (path === '/api/boards/101/cells' && method === 'PUT') {
        capturedPatchBody = options.data as { cells: Array<{ position: number; title?: string }> }
        const board = serverBoards.get(101)!
        board.cells = board.cells.map((cell) => {
          const patch = capturedPatchBody?.cells.find((entry) => entry.position === cell.position)
          return patch ? { ...cell, title: patch.title ?? cell.title } : cell
        })
        return okResponse(board.cells)
      }

      if (path === '/api/boards' && method === 'GET') {
        return okResponse([...serverBoards.values()].map(toBoardSummary))
      }

      if (path === '/api/boards/101' && method === 'GET') {
        return okResponse(serverBoards.get(101)!)
      }

      throw new Error(`Unexpected request: ${method} ${path}`)
    })

    const store = useAppStore()
    const created = await store.createNewBoard({
      title: 'Nice Try 挑战',
      gridSize: 5,
      presetPackId: 'nicetry',
    })

    expect(created.id).toBe(101)
    expect(created.gridSize).toBe(5)
    expect(created.cells).toHaveLength(25)
    expect(capturedPatchBody?.cells).toHaveLength(25)
    expect(capturedPatchBody?.cells.map((c) => c.title)).toEqual([...NICETRY_WORDS])
    expect(created.cells.map((c) => c.title)).toEqual([...NICETRY_WORDS])
    expect(store.activeBoardId.value).toBe(101)
    expect(store.activeBoard.value?.cells.map((c) => c.title)).toEqual([...NICETRY_WORDS])
  })

  it('createP2PShareSnapshot() creates an unlisted template with only position/title/illustrationPath and no private fields', async () => {
    setSessionTokens('access-token-1', 'refresh-token-1')

    const cachedBoard = makeCachedBoard(7, 3, '周末扫街卡')
    cachedBoard.cells[0] = {
      position: 0,
      title: '咖啡香气',
      illustrationPath: '/illustrations/coffee.png',
      illustrationUrl: 'https://cdn.example.com/illustrations/coffee.png',
      imageName: 'private-photo-0.jpg',
      imageUrl: 'https://cdn.example.com/uploads/private-photo-0.jpg',
      localPhotoPath: 'wxfile://saved/private-photo-0.jpg',
      completed: true,
      completedAt: '2026-01-03T12:00:00.000Z',
      note: '私密打卡笔记',
      locationName: '静安寺隐秘小巷',
    }
    cachedBoard.cells[1] = {
      position: 1,
      title: '流浪猫',
      illustrationPath: '',
      imageName: 'private-cat.jpg',
      completed: true,
      note: '不可以泄漏',
      locationName: '小区门口',
    }

    saveReadCache(
      'guest',
      {
        version: 2,
        activeBoardId: cachedBoard.id,
        boards: { [String(cachedBoard.id)]: cachedBoard },
        updatedAt: '2026-01-03T12:00:00.000Z',
      },
      harness.platform.storage,
    )

    let capturedTemplateBody: Record<string, unknown> | undefined
    harness.requestMock.mockImplementation(async (options) => {
      const path = requestPath(options.url)
      const method = options.method ?? 'GET'
      if (path === '/api/templates' && method === 'POST') {
        capturedTemplateBody = options.data as Record<string, unknown>
        const createdTemplate: Template = {
          id: 88,
          title: String(capturedTemplateBody.title ?? ''),
          description: '',
          gridSize: Number(capturedTemplateBody.gridSize ?? 3),
          cells: (capturedTemplateBody.cells as Template['cells']) ?? [],
          authorId: 1,
          authorNickname: 'Tester',
          usageCount: 0,
          visibility: 'unlisted',
          shareToken: 'share-tok-88',
          isOfficial: false,
          isFavorite: false,
          createdAt: '2026-01-03T12:00:00.000Z',
        }
        return okResponse(createdTemplate)
      }
      throw new Error(`Unexpected request: ${method} ${path}`)
    })

    const store = useAppStore()
    store.boardStore.hydrateFromCache()

    const result = await store.createP2PShareSnapshot()

    expect(capturedTemplateBody).toBeDefined()
    expect(capturedTemplateBody?.visibility).toBe('unlisted')
    expect(capturedTemplateBody?.title).toBe('周末扫街卡')
    expect(capturedTemplateBody?.gridSize).toBe(3)

    const sentCells = capturedTemplateBody?.cells as Array<Record<string, unknown>>
    expect(sentCells).toHaveLength(9)
    expect(sentCells[0]).toEqual({
      position: 0,
      title: '咖啡香气',
      illustrationPath: '/illustrations/coffee.png',
    })
    expect(sentCells[1]).toEqual({
      position: 1,
      title: '流浪猫',
    })

    for (const cell of sentCells) {
      const keys = Object.keys(cell)
      expect(keys.every((key) => ['position', 'title', 'illustrationPath'].includes(key))).toBe(true)
      expect('imageName' in cell).toBe(false)
      expect('imageUrl' in cell).toBe(false)
      expect('localPhotoPath' in cell).toBe(false)
      expect('note' in cell).toBe(false)
      expect('locationName' in cell).toBe(false)
      expect('completed' in cell).toBe(false)
      expect('completedAt' in cell).toBe(false)
    }

    expect(result.templateId).toBe(88)
    expect(result.sharePayload).toEqual({
      title: '周末扫街卡',
      path: '/pages/index/index?shareTemplateId=88&shareToken=share-tok-88',
    })
  })

  it('importSharedTemplate(id, title, shareToken) calls useTemplate with shareToken and selects the newly created board', async () => {
    setSessionTokens('access-token-1', 'refresh-token-1')

    const existing = makeServerBoardDetail(10, 3, '旧卡片')
    const imported = makeServerBoardDetail(55, 4, '好友分享卡', [
      '瀑布',
      '搭档',
      '作画',
    ])
    imported.sourceTemplateId = 42

    const serverBoards = new Map<number, BoardDetail>([[existing.id, existing]])
    let useTemplateRequestCount = 0
    let capturedUseBody: { title?: string; token?: string } | undefined

    harness.requestMock.mockImplementation(async (options) => {
      const path = requestPath(options.url)
      const method = options.method ?? 'GET'

      if (path === '/api/templates/42/use' && method === 'POST') {
        useTemplateRequestCount += 1
        capturedUseBody = options.data as { title?: string; token?: string } | undefined
        const boardToCreate = capturedUseBody?.title ? { ...imported, title: capturedUseBody.title } : imported
        serverBoards.set(boardToCreate.id, boardToCreate)
        return okResponse(boardToCreate)
      }

      if (path === '/api/boards' && method === 'GET') {
        return okResponse([...serverBoards.values()].map(toBoardSummary))
      }

      if (path === '/api/boards/55' && method === 'GET') {
        return okResponse(serverBoards.get(55)!)
      }

      if (path === '/api/boards/10' && method === 'GET') {
        return okResponse(serverBoards.get(10)!)
      }

      throw new Error(`Unexpected request: ${method} ${path}`)
    })

    const store = useAppStore()
    const created = await store.importSharedTemplate(42, '我的副本', 'share-tok-42')

    expect(useTemplateRequestCount).toBe(1)
    expect(capturedUseBody).toEqual({ title: '我的副本', token: 'share-tok-42' })
    expect(created.id).toBe(55)
    expect(created.title).toBe('我的副本')
    expect(store.activeBoardId.value).toBe(55)
    expect(store.activeBoard.value?.id).toBe(55)
    expect(store.activeBoard.value?.title).toBe('我的副本')
    expect(store.activeBoard.value?.cells[0].title).toBe('瀑布')
  })

  it('uploadArtworkForCell(position, tempFilePath) uploads UGC artwork and updates cached cell illustrationPath & illustrationUrl immediately', async () => {
    setSessionTokens('access-token-1', 'refresh-token-1')

    const cachedBoard = makeCachedBoard(21, 3, '插画打卡卡')
    saveReadCache(
      'guest',
      {
        version: 2,
        activeBoardId: cachedBoard.id,
        boards: { [String(cachedBoard.id)]: cachedBoard },
        updatedAt: '2026-01-04T00:00:00.000Z',
      },
      harness.platform.storage,
    )

    const uploadPayload: UploadIllustrationResponse = {
      illustrationPath: 'ugc/user-1/art-123.png',
      illustrationUrl: 'https://cdn.example.com/illustrations/ugc/user-1/art-123.png',
    }
    harness.uploadMock.mockResolvedValueOnce(okResponse(uploadPayload))

    const store = useAppStore()
    store.boardStore.hydrateFromCache()

    const uploaded = await store.uploadArtworkForCell(4, 'wxfile://tmp/handdrawn.png')

    expect(uploaded).toEqual(uploadPayload)
    expect(harness.uploadMock).toHaveBeenCalledTimes(1)
    expect(requestPath(harness.uploadMock.mock.calls[0][0].url)).toBe('/api/upload/illustration')
    expect(harness.uploadMock.mock.calls[0][0].filePath).toBe('wxfile://tmp/handdrawn.png')

    const updatedCell = store.activeBoard.value?.cells.find((cell) => cell.position === 4)
    expect(updatedCell?.illustrationPath).toBe(uploadPayload.illustrationPath)
    expect(updatedCell?.illustrationUrl).toBe(uploadPayload.illustrationUrl)

    const persistedCache = loadReadCache('guest', harness.platform.storage)
    const persistedCell = persistedCache.boards['21']?.cells.find((cell) => cell.position === 4)
    expect(persistedCell?.illustrationPath).toBe(uploadPayload.illustrationPath)
    expect(persistedCell?.illustrationUrl).toBe(uploadPayload.illustrationUrl)
  })

  it('setPolaroidBadge(false) persists preference in platform storage and reloads properly', () => {
    const store = useAppStore()
    expect(store.showPolaroidBadge.value).toBe(true)

    store.setPolaroidBadge(false)
    expect(store.showPolaroidBadge.value).toBe(false)
    expect(harness.platform.storage.get(STORAGE_KEYS.POLAROID_SHOW_BADGE)).toBe(false)

    // Recreate appStore singleton against the same platform storage to verify reload.
    resetAppStore()
    const reloaded = useAppStore()
    expect(reloaded.showPolaroidBadge.value).toBe(false)

    reloaded.setPolaroidBadge(true)
    expect(harness.platform.storage.get(STORAGE_KEYS.POLAROID_SHOW_BADGE)).toBe(true)

    resetAppStore()
    expect(useAppStore().showPolaroidBadge.value).toBe(true)
  })
})

describe('shared/constants: countBingoLines & PRESET_PACKS', () => {
  it('counts completed rows, columns, and diagonals accurately', () => {
    const empty3 = Array(9).fill(false)
    expect(countBingoLines(empty3, 3)).toBe(0)

    // Single row (row 1)
    const rowOnly = [false, false, false, true, true, true, false, false, false]
    expect(countBingoLines(rowOnly, 3)).toBe(1)

    // Single column (col 2)
    const colOnly = [false, false, true, false, false, true, false, false, true]
    expect(countBingoLines(colOnly, 3)).toBe(1)

    // Main diagonal
    const mainDiag = [true, false, false, false, true, false, false, false, true]
    expect(countBingoLines(mainDiag, 3)).toBe(1)

    // Anti-diagonal
    const antiDiag = [false, false, true, false, true, false, true, false, false]
    expect(countBingoLines(antiDiag, 3)).toBe(1)

    // Both diagonals (X shape)
    const bothDiags = [true, false, true, false, true, false, true, false, true]
    expect(countBingoLines(bothDiags, 3)).toBe(2)

    // Partial board with no complete line (6/9 filled)
    const partialNoLine = [true, true, false, true, false, true, false, true, true]
    expect(countBingoLines(partialNoLine, 3)).toBe(0)

    // Full boards: N rows + N cols + 2 diagonals
    expect(countBingoLines(Array(9).fill(true), 3)).toBe(8)
    expect(countBingoLines(Array(16).fill(true), 4)).toBe(10)
    expect(countBingoLines(Array(25).fill(true), 5)).toBe(12)
    expect(countBingoLines(Array(36).fill(true), 6)).toBe(14)
  })

  it('returns 0 for invalid gridSize or truncated completed arrays', () => {
    const manyTrue = Array(50).fill(true)
    expect(countBingoLines(manyTrue, 0)).toBe(0)
    expect(countBingoLines(manyTrue, -3)).toBe(0)
    expect(countBingoLines(manyTrue, 2)).toBe(0)
    expect(countBingoLines(manyTrue, 7)).toBe(0)
    expect(countBingoLines(manyTrue, 3.5)).toBe(0)
    expect(countBingoLines(manyTrue, Number.NaN)).toBe(0)

    // Fewer cells than gridSize * gridSize
    expect(countBingoLines(Array(8).fill(true), 3)).toBe(0)
    expect(countBingoLines(Array(24).fill(true), 5)).toBe(0)
  })

  it('maintains valid PRESET_PACKS integrity', () => {
    expect(PRESET_PACKS.length).toBeGreaterThanOrEqual(2)

    const ids = new Set<string>()
    for (const pack of PRESET_PACKS) {
      expect(pack.id.trim().length).toBeGreaterThan(0)
      expect(pack.name.trim().length).toBeGreaterThan(0)
      expect(pack.description.trim().length).toBeGreaterThan(0)
      expect(ids.has(pack.id)).toBe(false)
      ids.add(pack.id)

      expect(pack.words.length).toBeGreaterThanOrEqual(25)
      const uniqueWords = new Set<string>()
      for (const word of pack.words) {
        expect(word.trim()).toBe(word)
        expect(word.length).toBeGreaterThan(0)
        expect(uniqueWords.has(word)).toBe(false)
        uniqueWords.add(word)
      }
    }

    const nicetry = PRESET_PACKS.find((pack) => pack.id === 'nicetry')
    const citywalk = PRESET_PACKS.find((pack) => pack.id === 'citywalk')
    expect(nicetry?.words).toEqual(NICETRY_WORDS)
    expect(citywalk?.words).toEqual(DEFAULT_WORDS)
  })

  it('keeps singleton computed refs reactive after the creating component effectScope stops', () => {
    resetAppStore()
    resetApiClientState()
    const { platform } = createFakePlatform(false)
    setPlatform(platform)

    platform.storage.set('binwak-v2-cache/guest', {
      version: 2,
      activeBoardId: 1,
      boards: {
        '1': {
          id: 1,
          sourceTemplateId: null,
          title: '首屏卡片',
          gridSize: 3,
          theme: 'mono',
          isFavorite: false,
          createdAt: '2026-06-01T00:00:00.000Z',
          updatedAt: '2026-06-01T00:00:00.000Z',
          cells: Array.from({ length: 9 }, (_, position) => ({
            position,
            title: `词${position}`,
            illustrationPath: '',
            imageName: '',
            completed: position < 2,
            note: '',
            locationName: '',
          })),
        },
      },
      updatedAt: '2026-06-01T00:00:00.000Z',
    })

    // Simulate first component mounting and initializing singleton useAppStore()
    const firstComponentScope = effectScope()
    const store = firstComponentScope.run(() => {
      const s = useAppStore()
      s.boardStore.hydrateFromCache()
      return s
    })!
    expect(store.activeBoard.value?.title).toBe('首屏卡片')
    expect(store.bingoLines.value).toBe(0)

    // Unmount first component (e.g. wx.reLaunch / route change)
    firstComponentScope.stop()

    // Completing cell 2 must still recompute activeBoard and bingoLines to 1
    const res = store.boardStore.updateCell(2, { completed: true })
    expect(res.ok).toBe(true)
    expect(store.activeBoard.value?.cells[2]?.completed).toBe(true)
    expect(store.bingoLines.value).toBe(1)
  })

  it('disposes previous BoardStore storeScope on account switch and on resetAppStore()', async () => {
    resetAppStore()
    resetApiClientState()
    const { platform } = createFakePlatform(false)
    setPlatform(platform)

    const capturedScopes: EffectScope[] = []
    const origRun = EffectScope.prototype.run
    const runSpy = vi.spyOn(EffectScope.prototype, 'run').mockImplementation(function (
      this: EffectScope,
      fn,
    ) {
      capturedScopes.push(this)
      return origRun.call(this, fn)
    })

    try {
      const store = useAppStore()
      // 1 outer appStore scope + 1 guest boardStore storeScope (no redundant wrapper scope)
      expect(capturedScopes).toHaveLength(2)
      const [appScope, guestBoardScope] = capturedScopes
      expect(appScope?.active).toBe(true)
      expect(guestBoardScope?.active).toBe(true)

      await store.bootstrap()

      // Account switch via auth change -> disposes guest boardStore storeScope and creates user-42 storeScope
      setSessionTokens('access-42', 'refresh-42', { userId: 42 })
      expect(capturedScopes).toHaveLength(3)
      const user42BoardScope = capturedScopes[2]
      expect(guestBoardScope?.active).toBe(false)
      expect(user42BoardScope?.active).toBe(true)
      expect(appScope?.active).toBe(true)

      // Logout switches back to guest -> disposes user-42 boardStore storeScope
      store.logoutAndReset()
      expect(capturedScopes).toHaveLength(4)
      const nextGuestBoardScope = capturedScopes[3]
      expect(user42BoardScope?.active).toBe(false)
      expect(nextGuestBoardScope?.active).toBe(true)

      // resetAppStore() stops both active boardStore storeScope and outer appStore scope
      resetAppStore()
      expect(nextGuestBoardScope?.active).toBe(false)
      expect(appScope?.active).toBe(false)
    } finally {
      runSpy.mockRestore()
    }
  })
})
