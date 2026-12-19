import { EffectScope } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { Board, BoardDetail, Cell, UploadResponse } from '../../shared/types'
import { PRESET_PACKS } from '../../shared/constants'
import type { PlatformAdapter, StorageAdapter } from '@/platform'
import {
  MAX_OUTBOX_ENTRIES,
  MAX_OUTBOX_RETRIES,
  clearReadCache,
  createBoardStore,
  createOutbox,
  loadReadCache,
  outboxStorageKey,
  readCacheKey,
  reconcileBoardsWithServer,
  saveReadCache,
  type AccountReadCache,
  type V2SyncApi,
} from '@/stores'

interface FakePlatformHarness {
  platform: PlatformAdapter
  storageMap: Map<string, unknown>
  files: Set<string>
  removedFiles: string[]
  setOnline: (online: boolean) => void
  removeFileMock: ReturnType<typeof vi.fn>
  persistFileMock: ReturnType<typeof vi.fn>
}

function createFakePlatform(initialOnline = true): FakePlatformHarness {
  const storageMap = new Map<string, unknown>()
  const files = new Set<string>()
  const removedFiles: string[] = []
  let online = initialOnline
  let persistSeq = 0

  const storage: StorageAdapter = {
    get<T = unknown>(key: string): T | undefined {
      const value = storageMap.get(key)
      if (value === undefined) return undefined
      return structuredClone(value) as T
    },
    set(key: string, value: unknown): boolean {
      storageMap.set(key, structuredClone(value))
      return true
    },
    remove(key: string): boolean {
      storageMap.delete(key)
      return true
    },
    keys(): string[] {
      return Array.from(storageMap.keys())
    },
  }

  const persistFileMock = vi.fn(async (tempFilePath: string): Promise<string> => {
    persistSeq += 1
    const persisted = `saved://photo-${persistSeq}-${tempFilePath.replace(/^.*\//, '')}`
    files.add(persisted)
    return persisted
  })

  const removeFileMock = vi.fn(async (filePath: string): Promise<boolean> => {
    removedFiles.push(filePath)
    files.delete(filePath)
    return true
  })

  const platform: PlatformAdapter = {
    name: 'test-memory',
    storage,
    http: {
      request: vi.fn(),
      upload: vi.fn(),
      download: vi.fn(),
    },
    auth: {
      loginCode: async () => 'test-code',
    },
    media: {
      persistFile: persistFileMock,
      removeFile: removeFileMock,
      fileExists: async (filePath: string) => files.has(filePath),
      saveImageToAlbum: async () => ({ ok: true }),
    },
    share: {
      buildTemplateSharePayload: ({ templateId, title }) => ({
        title,
        path: `/pages/index/index?templateId=${templateId}`,
      }),
    },
    network: {
      isOnline: async () => online,
      onStatusChange: () => () => {},
    },
  }

  return {
    platform,
    storageMap,
    files,
    removedFiles,
    setOnline(next: boolean) {
      online = next
    },
    removeFileMock,
    persistFileMock,
  }
}

function makeCells(gridSize: number, overrides: Partial<Record<number, Partial<Cell>>> = {}): Cell[] {
  return Array.from({ length: gridSize * gridSize }, (_, position) => ({
    position,
    title: `词条-${position}`,
    imageName: '',
    illustrationPath: '',
    completed: false,
    note: '',
    locationName: '',
    ...(overrides[position] ?? {}),
  }))
}

function makeBoard(overrides: Partial<Board> = {}): Board {
  return {
    id: 1,
    userId: 100,
    sourceTemplateId: null,
    title: '城市漫步',
    gridSize: 3,
    theme: 'mono',
    isActive: true,
    isFavorite: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeBoardDetail(
  boardOverrides: Partial<Board> = {},
  cellOverrides: Partial<Record<number, Partial<Cell>>> = {},
): BoardDetail {
  const board = makeBoard(boardOverrides)
  return {
    ...board,
    cells: makeCells(board.gridSize, cellOverrides),
  }
}

function createFakeApi(initialBoards: BoardDetail[] = [makeBoardDetail()]): {
  api: V2SyncApi
  serverBoards: Map<number, BoardDetail>
  spies: {
    listBoards: ReturnType<typeof vi.fn>
    getBoard: ReturnType<typeof vi.fn>
    updateBoard: ReturnType<typeof vi.fn>
    updateBoardCells: ReturnType<typeof vi.fn>
    deleteCellPhoto: ReturnType<typeof vi.fn>
    uploadCellPhoto: ReturnType<typeof vi.fn>
  }
} {
  const serverBoards = new Map<number, BoardDetail>(
    initialBoards.map((board) => [board.id, structuredClone(board)]),
  )

  const listBoards = vi.fn(async (): Promise<Board[]> => {
    return Array.from(serverBoards.values()).map(({ cells: _cells, ...meta }) =>
      structuredClone(meta),
    )
  })

  const getBoard = vi.fn(async (boardId: number): Promise<BoardDetail> => {
    const found = serverBoards.get(boardId)
    if (!found) {
      throw Object.assign(new Error('Board not found'), { status: 404 })
    }
    return structuredClone(found)
  })

  const updateBoard = vi.fn(async (boardId: number, req: { title?: string; theme?: string }): Promise<Board> => {
    const found = serverBoards.get(boardId)
    if (!found) {
      throw Object.assign(new Error('Board not found'), { status: 404 })
    }
    if (req.title !== undefined) found.title = req.title
    if (req.theme !== undefined) found.theme = req.theme
    found.updatedAt = '2026-01-02T00:00:00.000Z'
    const { cells: _cells, ...meta } = found
    return structuredClone(meta)
  })

  const updateBoardCells = vi.fn(
    async (
      boardId: number,
      patches: Array<{
        position: number
        title: string
        illustrationPath?: string
        completed?: boolean
        note?: string
        locationName?: string
      }>,
    ): Promise<Cell[]> => {
      const found = serverBoards.get(boardId)
      if (!found) {
        throw Object.assign(new Error('Board not found'), { status: 404 })
      }
      for (const patch of patches) {
        const cell = found.cells.find((c) => c.position === patch.position)
        if (!cell) continue
        cell.title = patch.title
        if (patch.illustrationPath !== undefined) cell.illustrationPath = patch.illustrationPath
        if (patch.completed !== undefined) {
          cell.completed = patch.completed
          cell.completedAt = patch.completed ? '2026-01-02T00:00:00.000Z' : undefined
        }
        if (patch.note !== undefined) cell.note = patch.note
        if (patch.locationName !== undefined) cell.locationName = patch.locationName
      }
      return structuredClone(found.cells)
    },
  )

  const deleteCellPhoto = vi.fn(async (boardId: number, position: number): Promise<Cell[]> => {
    const found = serverBoards.get(boardId)
    if (!found) {
      throw Object.assign(new Error('Board not found'), { status: 404 })
    }
    const cell = found.cells.find((c) => c.position === position)
    if (cell) {
      cell.completed = false
      cell.completedAt = undefined
      cell.imageName = ''
      cell.imageUrl = undefined
    }
    return structuredClone(found.cells)
  })

  const uploadCellPhoto = vi.fn(
    async (filePath: string, boardId: number, position: number): Promise<UploadResponse> => {
      const found = serverBoards.get(boardId)
      if (!found) {
        throw Object.assign(new Error('Board not found'), { status: 404 })
      }
      const fileName = `uploads/b${boardId}-p${position}.jpg`
      const url = `https://cdn.example.com/${fileName}`
      const cell = found.cells.find((c) => c.position === position)
      if (cell) {
        cell.imageName = fileName
        cell.imageUrl = url
        cell.completed = true
        cell.completedAt = '2026-01-02T00:00:00.000Z'
      }
      return { fileName, url }
    },
  )

  const api: V2SyncApi = {
    listBoards,
    getBoard,
    updateBoard,
    updateBoardCells,
    deleteCellPhoto,
    uploadCellPhoto,
  }

  return {
    api,
    serverBoards,
    spies: {
      listBoards,
      getBoard,
      updateBoard,
      updateBoardCells,
      deleteCellPhoto,
      uploadCellPhoto,
    },
  }
}

describe('Scenario 1: Offline edit / note / location + reconnect flush', () => {
  it('optimistically updates Read Cache offline and syncs on reconnect', async () => {
    const harness = createFakePlatform(true)
    const { api, spies, serverBoards } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const store = createBoardStore({
      accountKey: 'acct-1',
      api,
      platform: harness.platform,
    })

    await store.refreshFromServer()
    harness.setOnline(false)

    const res = store.updateCell(2, {
      title: '转角咖啡馆',
      note: '手冲耶加雪菲很香',
      locationName: '安福路',
      completed: true,
    })
    expect(res.ok).toBe(true)

    const cachedCell = store.activeBoard.value?.cells.find((c) => c.position === 2)
    expect(cachedCell?.title).toBe('转角咖啡馆')
    expect(cachedCell?.note).toBe('手冲耶加雪菲很香')
    expect(cachedCell?.locationName).toBe('安福路')
    expect(cachedCell?.completed).toBe(true)
    expect(store.pendingSyncCount.value).toBe(1)

    const offlineFlush = await store.flushOutbox()
    expect(offlineFlush.stoppedOnOffline).toBe(true)
    expect(spies.updateBoardCells).not.toHaveBeenCalled()

    // Reconnect and sync
    harness.setOnline(true)
    const syncResult = await store.syncNow()
    expect(syncResult).toEqual({
      processed: 1,
      failed: 0,
      remaining: 0,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })
    expect(spies.updateBoardCells).toHaveBeenCalledTimes(1)
    expect(store.pendingSyncCount.value).toBe(0)

    const serverCell = serverBoards.get(1)?.cells.find((c) => c.position === 2)
    expect(serverCell?.title).toBe('转角咖啡馆')
    expect(serverCell?.note).toBe('手冲耶加雪菲很香')
    expect(serverCell?.locationName).toBe('安福路')
    expect(serverCell?.completed).toBe(true)
  })
})

describe('Scenario 2: Offline photo capture + reconnect upload + temp file deletion', () => {
  it('persists photo locally offline, uploads with note/location on reconnect, and deletes local file', async () => {
    const harness = createFakePlatform(true)
    const { api, spies, serverBoards } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const store = createBoardStore({
      accountKey: 'acct-1',
      api,
      platform: harness.platform,
    })

    await store.refreshFromServer()
    harness.setOnline(false)

    const captureRes = await store.captureCellPhoto(4, '/tmp/cam-001.jpg', {
      note: '傍晚的橘子海',
      locationName: '滨江大道',
    })
    expect(captureRes.ok).toBe(true)
    expect(harness.persistFileMock).toHaveBeenCalledWith('/tmp/cam-001.jpg')

    const localCell = store.activeBoard.value?.cells.find((c) => c.position === 4)
    expect(localCell?.completed).toBe(true)
    expect(localCell?.pendingUpload).toBe(true)
    expect(localCell?.localPhotoPath).toMatch(/^saved:\/\/photo-1-cam-001\.jpg$/)
    expect(localCell?.note).toBe('傍晚的橘子海')
    expect(localCell?.locationName).toBe('滨江大道')
    expect(store.pendingSyncCount.value).toBe(1)

    const persistedPath = localCell?.localPhotoPath as string
    expect(harness.files.has(persistedPath)).toBe(true)

    // Reconnect and flush
    harness.setOnline(true)
    const flushRes = await store.flushOutbox()
    expect(flushRes).toEqual({
      processed: 1,
      failed: 0,
      remaining: 0,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })

    expect(spies.uploadCellPhoto).toHaveBeenCalledWith(persistedPath, 1, 4)
    expect(spies.updateBoardCells).toHaveBeenCalledWith(1, [
      {
        position: 4,
        title: '词条-4',
        completed: true,
        note: '傍晚的橘子海',
        locationName: '滨江大道',
      },
    ])
    expect(harness.removeFileMock).toHaveBeenCalledWith(persistedPath)
    expect(harness.files.has(persistedPath)).toBe(false)

    const syncedCell = store.activeBoard.value?.cells.find((c) => c.position === 4)
    expect(syncedCell?.localPhotoPath).toBeUndefined()
    expect(syncedCell?.pendingUpload).toBeUndefined()
    expect(syncedCell?.imageName).toBe('uploads/b1-p4.jpg')
    expect(syncedCell?.imageUrl).toBe('https://cdn.example.com/uploads/b1-p4.jpg')
    expect(serverBoards.get(1)?.cells.find((c) => c.position === 4)?.note).toBe('傍晚的橘子海')
  })

  it('deletes superseded local file when capturing a replacement photo offline', async () => {
    const harness = createFakePlatform(true)
    const { api } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const store = createBoardStore({
      accountKey: 'acct-1',
      api,
      platform: harness.platform,
    })

    await store.refreshFromServer()
    harness.setOnline(false)

    await store.captureCellPhoto(0, '/tmp/first.jpg')
    const firstPath = store.activeBoard.value?.cells[0]?.localPhotoPath as string
    await store.captureCellPhoto(0, '/tmp/second.jpg')
    const secondPath = store.activeBoard.value?.cells[0]?.localPhotoPath as string

    expect(firstPath).not.toBe(secondPath)
    expect(harness.removedFiles).toContain(firstPath)
    expect(harness.files.has(firstPath)).toBe(false)
    expect(harness.files.has(secondPath)).toBe(true)
    expect(store.pendingSyncCount.value).toBe(1)
  })
})

describe('Scenario 3: Offline photo capture + offline unmark cancels upload & deletes local file', () => {
  it('cancels pending upload, deletes local photo, and skips server unmark call', async () => {
    const harness = createFakePlatform(true)
    const { api, spies } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const store = createBoardStore({
      accountKey: 'acct-1',
      api,
      platform: harness.platform,
    })

    await store.refreshFromServer()
    harness.setOnline(false)

    await store.captureCellPhoto(1, '/tmp/offline-only.jpg', { note: 'temp' })
    const localPath = store.activeBoard.value?.cells.find((c) => c.position === 1)
      ?.localPhotoPath as string
    expect(store.pendingSyncCount.value).toBe(1)

    const unmarkRes = await store.unmarkCell(1)
    expect(unmarkRes.ok).toBe(true)
    expect(store.pendingSyncCount.value).toBe(0)
    expect(harness.removeFileMock).toHaveBeenCalledTimes(1)
    expect(harness.removeFileMock).toHaveBeenCalledWith(localPath)
    expect(harness.files.has(localPath)).toBe(false)

    const cell = store.activeBoard.value?.cells.find((c) => c.position === 1)
    expect(cell?.completed).toBe(false)
    expect(cell?.localPhotoPath).toBeUndefined()
    expect(cell?.pendingUpload).toBe(false)

    harness.setOnline(true)
    const flushRes = await store.flushOutbox()
    expect(flushRes.processed).toBe(0)
    expect(spies.uploadCellPhoto).not.toHaveBeenCalled()
    expect(spies.deleteCellPhoto).not.toHaveBeenCalled()
  })
})

describe('Scenario 4: Synced cell unmark calls deleteCellPhoto', () => {
  it('queues cell.unmark (deduped) and calls deleteCellPhoto on flush', async () => {
    const harness = createFakePlatform(true)
    const { api, spies, serverBoards } = createFakeApi([
      makeBoardDetail(
        { id: 1, gridSize: 3 },
        {
          3: {
            completed: true,
            completedAt: '2026-01-01T10:00:00.000Z',
            imageName: 'uploads/remote-3.jpg',
            imageUrl: 'https://cdn.example.com/uploads/remote-3.jpg',
          },
        },
      ),
    ])
    const store = createBoardStore({
      accountKey: 'acct-1',
      api,
      platform: harness.platform,
    })

    await store.refreshFromServer()
    harness.setOnline(false)

    await store.unmarkCell(3)
    // Second unmark on same cell should not duplicate server op
    await store.outbox.enqueueCellUnmark(1, 3, { hadRemotePhoto: true })
    expect(store.outbox.list().filter((op) => op.kind === 'cell.unmark')).toHaveLength(1)

    const optimisticCell = store.activeBoard.value?.cells.find((c) => c.position === 3)
    expect(optimisticCell?.completed).toBe(false)
    expect(optimisticCell?.imageName).toBe('')
    expect(optimisticCell?.imageUrl).toBeUndefined()

    harness.setOnline(true)
    const flushRes = await store.flushOutbox()
    expect(flushRes.processed).toBe(1)
    expect(spies.deleteCellPhoto).toHaveBeenCalledTimes(1)
    expect(spies.deleteCellPhoto).toHaveBeenCalledWith(1, 3)
    expect(serverBoards.get(1)?.cells.find((c) => c.position === 3)?.completed).toBe(false)
    expect(serverBoards.get(1)?.cells.find((c) => c.position === 3)?.imageName).toBe('')
  })
})

describe('Scenario 5: Edit coalescing (cell.update & board.meta)', () => {
  it('coalesces repeated cell.update patches unless blocked by upload/unmark, and coalesces board.meta', async () => {
    const harness = createFakePlatform(false)
    const outbox = createOutbox({ accountKey: 'acct-coalesce', platform: harness.platform })

    const first = outbox.enqueueCellUpdate(1, 0, { title: '老书店' })
    const second = outbox.enqueueCellUpdate(1, 0, { note: '二楼有猫' })
    const third = outbox.enqueueCellUpdate(1, 0, { locationName: '思南路', completed: true })

    expect(first.ok && !first.coalesced).toBe(true)
    expect(second.ok && second.coalesced).toBe(true)
    expect(third.ok && third.coalesced).toBe(true)
    expect(outbox.pendingCount()).toBe(1)

    const [merged] = outbox.list()
    expect(merged.kind).toBe('cell.update')
    if (merged.kind === 'cell.update') {
      expect(merged.patch).toEqual({
        title: '老书店',
        note: '二楼有猫',
        locationName: '思南路',
        completed: true,
      })
    }

    // Adding uploadPhoto creates a barrier; subsequent cell.update must NOT coalesce before it
    await outbox.enqueuePhotoUpload(1, 0, 'saved://p0.jpg')
    const afterUpload = outbox.enqueueCellUpdate(1, 0, { note: '拍完照后的补充' })
    expect(afterUpload.ok && !afterUpload.coalesced).toBe(true)
    expect(outbox.pendingCount()).toBe(3)

    // board.meta coalescing
    const m1 = outbox.enqueueBoardMeta(1, { title: '周末散步' })
    const m2 = outbox.enqueueBoardMeta(1, { theme: 'mono', title: '周末散步 V2' })
    expect(m1.ok && !m1.coalesced).toBe(true)
    expect(m2.ok && m2.coalesced).toBe(true)
    const metaOps = outbox.list().filter((op) => op.kind === 'board.meta')
    expect(metaOps).toHaveLength(1)
    if (metaOps[0]?.kind === 'board.meta') {
      expect(metaOps[0].patch).toEqual({ title: '周末散步 V2', theme: 'mono' })
    }
  })
})

describe('Scenario 6: Queue cap, retry ceiling, retryFailed, and single-flight flush lock', () => {
  it('enforces MAX_OUTBOX_ENTRIES and MAX_OUTBOX_RETRIES with manual retryFailed', async () => {
    const harness = createFakePlatform(true)
    const outbox = createOutbox({ accountKey: 'acct-limits', platform: harness.platform })

    for (let i = 0; i < MAX_OUTBOX_ENTRIES; i += 1) {
      const res = outbox.enqueueCellUpdate(i + 1, 0, { title: `t-${i}` })
      expect(res.ok).toBe(true)
    }
    expect(outbox.pendingCount()).toBe(MAX_OUTBOX_ENTRIES)

    const overflow = outbox.enqueueCellUpdate(9999, 0, { title: 'overflow' })
    expect(overflow).toEqual({ ok: false, reason: 'queue_full' })

    // Test retry ceiling on transient 500 error
    outbox.clear()
    outbox.enqueueCellUpdate(1, 0, { title: 'flaky' })
    outbox.enqueueCellUpdate(2, 0, { title: 'healthy' })

    let flakyShouldFail = true
    const { api, spies } = createFakeApi([
      makeBoardDetail({ id: 1, gridSize: 3 }),
      makeBoardDetail({ id: 2, gridSize: 3 }),
    ])
    spies.updateBoardCells.mockImplementation(async (boardId: number, cells: Cell[]) => {
      if (boardId === 1 && flakyShouldFail) {
        throw Object.assign(new Error('Server overloaded'), { status: 503 })
      }
      return cells
    })

    for (let attempt = 1; attempt <= MAX_OUTBOX_RETRIES; attempt += 1) {
      const res = await outbox.flush(api)
      expect(res.failed).toBe(1)
      expect(res.processed).toBe(0)
      expect(outbox.list()[0]?.retries).toBe(attempt)
      expect(outbox.list()[0]?.lastError).toBe('Server overloaded')
    }

    // 6th flush skips exhausted op #1 and processes eligible op #2
    const callsBeforeSkip = spies.updateBoardCells.mock.calls.length
    const skipRes = await outbox.flush(api)
    expect(skipRes).toEqual({
      processed: 1,
      failed: 0,
      remaining: 1,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })
    expect(spies.updateBoardCells.mock.calls.length).toBe(callsBeforeSkip + 1)
    expect(spies.updateBoardCells.mock.calls[callsBeforeSkip]?.[0]).toBe(2)

    // Manual retryFailed resets retries so op #1 succeeds once server recovers
    flakyShouldFail = false
    expect(outbox.retryFailed()).toBe(1)
    expect(outbox.list()[0]?.retries).toBe(0)
    const recovered = await outbox.flush(api)
    expect(recovered.processed).toBe(1)
    expect(recovered.remaining).toBe(0)
  })

  it('deduplicates concurrent flush() calls via single-flight lock', async () => {
    const harness = createFakePlatform(true)
    const outbox = createOutbox({ accountKey: 'acct-flight', platform: harness.platform })
    outbox.enqueueCellUpdate(1, 0, { title: 'once' })

    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const { api, spies } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    spies.updateBoardCells.mockImplementation(async () => {
      await gate
      return makeCells(3)
    })

    const p1 = outbox.flush(api)
    const p2 = outbox.flush(api)
    expect(p1).toBe(p2)

    release()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual(r2)
    expect(spies.updateBoardCells).toHaveBeenCalledTimes(1)
  })
})

describe('Scenario 7: 404/409 dead-op drop vs 401 auth pause', () => {
  it('drops 404/409 dead ops (cleaning up upload file) and continues flushing remaining ops', async () => {
    const harness = createFakePlatform(true)
    const outbox = createOutbox({ accountKey: 'acct-errors', platform: harness.platform })

    harness.files.add('saved://dead-404.jpg')
    await outbox.enqueuePhotoUpload(99, 0, 'saved://dead-404.jpg')
    outbox.enqueueCellUpdate(88, 9, { title: 'out-of-bounds-409' })
    outbox.enqueueCellUpdate(1, 0, { title: 'valid-survives' })

    const { api, spies } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    spies.uploadCellPhoto.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }))
    spies.updateBoardCells
      .mockRejectedValueOnce(Object.assign(new Error('Grid resized'), { status: 409 }))
      .mockResolvedValueOnce(makeCells(3))

    const res = await outbox.flush(api)
    expect(res).toEqual({
      processed: 1,
      failed: 2,
      remaining: 0,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })
    expect(harness.removeFileMock).toHaveBeenCalledWith('saved://dead-404.jpg')
    expect(harness.files.has('saved://dead-404.jpg')).toBe(false)
  })

  it('pauses flush immediately on 401 without incrementing retries', async () => {
    const harness = createFakePlatform(true)
    const { api, spies } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const store = createBoardStore({
      accountKey: 'acct-auth',
      api,
      platform: harness.platform,
    })
    await store.refreshFromServer()

    spies.updateBoardCells.mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }))
    harness.setOnline(false)
    store.updateCell(0, { title: '待登录同步' })
    store.updateCell(1, { title: '第二条' })

    harness.setOnline(true)
    const res = await store.flushOutbox()
    expect(res).toEqual({
      processed: 0,
      failed: 0,
      remaining: 2,
      stoppedOnAuth: true,
      stoppedOnOffline: false,
    })
    expect(store.outbox.list().every((op) => op.retries === 0)).toBe(true)
    expect(store.lastSyncError.value).toBe('AUTH_REQUIRED')
  })
})

describe('Scenario 8: Server reconciliation pruning deleted boards & orphan files', () => {
  it('prunes deleted boards, adjusts activeBoardId, removes orphaned files, and preserves pending local state', async () => {
    const harness = createFakePlatform(true)
    harness.files.add('saved://orphan-deleted-board.jpg')
    harness.files.add('saved://orphan-old-active.jpg')
    harness.files.add('saved://still-pending.jpg')

    const initialCache: AccountReadCache = {
      version: 2,
      activeBoardId: 2,
      updatedAt: '2026-01-01T00:00:00.000Z',
      boards: {
        '1': {
          id: 1,
          sourceTemplateId: null,
          title: '保留卡片',
          gridSize: 3,
          theme: 'mono',
          isFavorite: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          cells: [
            {
              position: 0,
              title: '旧词',
              illustrationPath: '',
              imageName: '',
              localPhotoPath: 'saved://orphan-old-active.jpg',
              completed: true,
              note: '',
              locationName: '',
            },
            {
              position: 1,
              title: '待传词',
              illustrationPath: '',
              imageName: '',
              localPhotoPath: 'saved://still-pending.jpg',
              completed: true,
              pendingUpload: true,
              note: '',
              locationName: '',
            },
          ],
        },
        '2': {
          id: 2,
          sourceTemplateId: null,
          title: '已在服务端删除',
          gridSize: 3,
          theme: 'mono',
          isFavorite: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          cells: [
            {
              position: 0,
              title: '删掉的图',
              illustrationPath: '',
              imageName: '',
              localPhotoPath: 'saved://orphan-deleted-board.jpg',
              completed: true,
              note: '',
              locationName: '',
            },
          ],
        },
      },
    }

    const serverBoard1 = makeBoard({ id: 1, title: '服务端新标题', gridSize: 3 })
    const serverDetail1 = makeBoardDetail({ id: 1, title: '服务端新标题', gridSize: 3 })

    const reconciled = await reconcileBoardsWithServer(
      initialCache,
      [serverBoard1],
      serverDetail1,
      new Set(['saved://still-pending.jpg']),
      harness.platform.media,
    )

    expect(reconciled.prunedBoardIds).toEqual([2])
    expect(Object.keys(reconciled.cache.boards)).toEqual(['1'])
    expect(reconciled.cache.activeBoardId).toBe(1)
    expect(reconciled.cache.boards['1']?.title).toBe('服务端新标题')
    expect(reconciled.removedOrphanFiles.sort()).toEqual([
      'saved://orphan-deleted-board.jpg',
      'saved://orphan-old-active.jpg',
    ])
    expect(harness.files.has('saved://still-pending.jpg')).toBe(true)

    const pendingCell = reconciled.cache.boards['1']?.cells.find((c) => c.position === 1)
    expect(pendingCell?.localPhotoPath).toBe('saved://still-pending.jpg')
    expect(pendingCell?.pendingUpload).toBe(true)
  })

  it('preserves pending outbox edits across refreshFromServer and handles corrupt storage safely', async () => {
    const harness = createFakePlatform(true)
    harness.storageMap.set(readCacheKey('acct-corrupt'), { version: 999, garbage: true })
    const recovered = loadReadCache('acct-corrupt', harness.platform.storage)
    expect(recovered.version).toBe(2)
    expect(recovered.activeBoardId).toBeNull()
    expect(recovered.boards).toEqual({})

    const { api } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const store = createBoardStore({
      accountKey: 'acct-overlay',
      api,
      platform: harness.platform,
    })
    await store.refreshFromServer()

    harness.setOnline(false)
    store.updateCell(0, { title: '离线未同步标题', note: '离线笔记' })
    store.updateActiveBoardMeta({ title: '离线卡片名' })

    // Refresh from server while outbox still has unsent ops
    await store.refreshFromServer()
    expect(store.activeBoard.value?.title).toBe('离线卡片名')
    expect(store.activeBoard.value?.cells[0]?.title).toBe('离线未同步标题')
    expect(store.activeBoard.value?.cells[0]?.note).toBe('离线笔记')
  })

  it('switches activeBoardId purely in Read Cache without any server call', async () => {
    const harness = createFakePlatform(true)
    const { api, spies } = createFakeApi([
      makeBoardDetail({ id: 1, title: '卡一', gridSize: 3 }),
      makeBoardDetail({ id: 2, title: '卡二', gridSize: 3 }),
    ])
    const store = createBoardStore({
      accountKey: 'acct-switch',
      api,
      platform: harness.platform,
    })

    await store.refreshFromServer()
    expect(store.activeBoardId.value).toBe(1)

    const callsBefore =
      spies.listBoards.mock.calls.length +
      spies.getBoard.mock.calls.length +
      spies.updateBoard.mock.calls.length

    expect(store.selectBoard(2)).toBe(true)
    expect(store.activeBoardId.value).toBe(2)
    expect(store.activeBoard.value?.title).toBe('卡二')
    expect(store.selectBoard(999)).toBe(false)

    const callsAfter =
      spies.listBoards.mock.calls.length +
      spies.getBoard.mock.calls.length +
      spies.updateBoard.mock.calls.length
    expect(callsAfter).toBe(callsBefore)
  })
})

describe('Scenario 9: Multi-account isolation', () => {
  it('isolates Read Cache and Outbox by accountKey with zero cross-contamination', async () => {
    const harness = createFakePlatform(false)
    const apiA = createFakeApi([makeBoardDetail({ id: 10, title: '用户A卡', gridSize: 3 })])
    const apiB = createFakeApi([makeBoardDetail({ id: 20, title: '用户B卡', gridSize: 3 })])

    const storeA = createBoardStore({
      accountKey: 'user-A',
      api: apiA.api,
      platform: harness.platform,
    })
    const storeB = createBoardStore({
      accountKey: 'user-B',
      api: apiB.api,
      platform: harness.platform,
    })

    await storeA.refreshFromServer()
    await storeB.refreshFromServer()

    storeA.updateCell(0, { title: 'A专属编辑' })
    expect(storeA.pendingSyncCount.value).toBe(1)
    expect(storeB.pendingSyncCount.value).toBe(0)

    expect(harness.storageMap.has(readCacheKey('user-A'))).toBe(true)
    expect(harness.storageMap.has(readCacheKey('user-B'))).toBe(true)
    expect(harness.storageMap.has(outboxStorageKey('user-A'))).toBe(true)

    // Hydrating fresh storeB sees only B's state
    const rehydratedB = createBoardStore({
      accountKey: 'user-B',
      api: apiB.api,
      platform: harness.platform,
    })
    rehydratedB.hydrateFromCache()
    expect(rehydratedB.activeBoard.value?.title).toBe('用户B卡')
    expect(rehydratedB.pendingSyncCount.value).toBe(0)

    // Clearing A's cache does not touch B
    clearReadCache('user-A', harness.platform.storage)
    expect(loadReadCache('user-A', harness.platform.storage).activeBoardId).toBeNull()
    expect(loadReadCache('user-B', harness.platform.storage).activeBoardId).toBe(20)

    // Verify saveReadCache contains no legacy recovery or tombstones
    const rawB = harness.storageMap.get(readCacheKey('user-B')) as Record<string, unknown>
    expect(rawB.version).toBe(2)
    expect('recovery' in rawB).toBe(false)
    expect('deleted' in rawB).toBe(false)
    expect(saveReadCache('user-B', loadReadCache('user-B', harness.platform.storage), harness.platform.storage)).toBe(true)
  })
})

describe('Scenario 10: Preset pack fill, pickInspirationWord, and countBingoLines', () => {
  it('fills empty cells from PRESET_PACKS without duplicating existing words and computes bingoLines', async () => {
    const harness = createFakePlatform(false)
    const { api } = createFakeApi([
      makeBoardDetail(
        { id: 1, gridSize: 3 },
        {
          0: { title: PRESET_PACKS[0].words[0], completed: true },
          1: { title: '', completed: true },
          2: { title: '', completed: true },
          3: { title: '', completed: false },
          4: { title: '', completed: true },
          5: { title: '', completed: false },
          6: { title: '', completed: false },
          7: { title: '', completed: false },
          8: { title: '', completed: true },
        },
      ),
    ])

    const store = createBoardStore({
      accountKey: 'acct-preset',
      api,
      platform: harness.platform,
    })
    await store.refreshFromServer()

    // Top row (0,1,2) + main diagonal (0,4,8) = 2 Bingo lines
    expect(store.bingoLines.value).toBe(2)

    const fillResult = store.fillEmptyCellsFromPreset('nicetry', () => 0)
    expect(fillResult).toEqual({ filledCount: 8, failedCount: 0 })

    const titles = store.activeBoard.value?.cells.map((c) => c.title) ?? []
    expect(titles.every((t) => t.trim().length > 0)).toBe(true)
    // All 9 titles should be unique (including pre-existing cell 0)
    expect(new Set(titles).size).toBe(9)
    expect(titles[0]).toBe(PRESET_PACKS[0].words[0])
    expect(store.pendingSyncCount.value).toBe(8)

    // pickInspirationWord excludes board titles and explicit exclude list
    const picked = store.pickInspirationWord([PRESET_PACKS[0].words[9]], () => 0)
    expect(picked).not.toBeNull()
    expect(titles).not.toContain(picked)
    expect(picked).not.toBe(PRESET_PACKS[0].words[9])

    // Completing cells 3 and 6 completes left col (0,3,6) AND anti-diagonal (2,4,6)
    store.updateCell(3, { completed: true })
    store.updateCell(6, { completed: true })
    // Now: top row (0,1,2), left col (0,3,6), main diag (0,4,8), anti-diag (2,4,6) = 4 lines
    expect(store.bingoLines.value).toBe(4)
  })
})

describe('Scenario 11: Permanent 4xx non-blocking & accurate boardStore enqueue error reasons', () => {
  it('marks permanent 4xx errors as failed without head-of-line blocking subsequent ops', async () => {
    const harness = createFakePlatform(true)
    const { api, spies } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const outbox = createOutbox({ accountKey: 'acct-4xx', platform: harness.platform })

    outbox.enqueueCellUpdate(1, 0, { title: '违规内容' })
    outbox.enqueueCellUpdate(1, 1, { title: '正常内容' })

    spies.updateBoardCells.mockRejectedValueOnce(
      Object.assign(new Error('内容未通过安全审核'), { status: 400 }),
    )

    const result = await outbox.flush(api)
    expect(result).toEqual({
      processed: 1,
      failed: 1,
      remaining: 1,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })

    const remaining = outbox.list()
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.kind).toBe('cell.update')
    if (remaining[0]?.kind === 'cell.update') {
      expect(remaining[0].position).toBe(0)
      expect(remaining[0].retries).toBe(MAX_OUTBOX_RETRIES)
      expect(remaining[0].lastError).toContain('内容未通过安全审核')
    }
  })

  it('handles cell.uploadPhoto 400 as exhausted (preserving local file & flushing subsequent ops) vs 429 as transient retry', async () => {
    // 400: permanent client error -> exhausted, keeps local photo file, allows subsequent ops to flush
    const harness400 = createFakePlatform(true)
    const { api: api400, spies: spies400 } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const outbox400 = createOutbox({ accountKey: 'acct-photo-400', platform: harness400.platform })

    harness400.files.add('saved://photo-400.jpg')
    await outbox400.enqueuePhotoUpload(1, 0, 'saved://photo-400.jpg')
    outbox400.enqueueCellUpdate(1, 1, { title: '后续正常词条' })

    spies400.uploadCellPhoto.mockRejectedValueOnce(
      Object.assign(new Error('图片未通过审核'), { status: 400 }),
    )

    const res400 = await outbox400.flush(api400)
    expect(res400).toEqual({
      processed: 1,
      failed: 1,
      remaining: 1,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })
    expect(spies400.updateBoardCells).toHaveBeenCalledTimes(1)
    expect(harness400.removeFileMock).not.toHaveBeenCalled()
    expect(harness400.files.has('saved://photo-400.jpg')).toBe(true)

    const remaining400 = outbox400.list()
    expect(remaining400).toHaveLength(1)
    expect(remaining400[0]?.kind).toBe('cell.uploadPhoto')
    expect(remaining400[0]?.retries).toBe(MAX_OUTBOX_RETRIES)
    expect(remaining400[0]?.lastError).toBe('图片未通过审核')

    // 429: transient rate limit -> increments retries by 1, pauses flush, preserves local file, retries later
    const harness429 = createFakePlatform(true)
    const { api: api429, spies: spies429 } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const outbox429 = createOutbox({ accountKey: 'acct-photo-429', platform: harness429.platform })

    harness429.files.add('saved://photo-429.jpg')
    await outbox429.enqueuePhotoUpload(1, 0, 'saved://photo-429.jpg')
    outbox429.enqueueCellUpdate(1, 1, { title: '排队中的词条' })

    spies429.uploadCellPhoto.mockRejectedValueOnce(
      Object.assign(new Error('Too Many Requests'), { status: 429 }),
    )

    const res429 = await outbox429.flush(api429)
    expect(res429).toEqual({
      processed: 0,
      failed: 1,
      remaining: 2,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })
    expect(spies429.updateBoardCells).not.toHaveBeenCalled()
    expect(harness429.files.has('saved://photo-429.jpg')).toBe(true)
    expect(outbox429.list()[0]?.retries).toBe(1)
    expect(outbox429.list()[0]?.lastError).toBe('Too Many Requests')

    // Succeeds on subsequent flush without needing retryFailed()
    const recovered429 = await outbox429.flush(api429)
    expect(recovered429).toEqual({
      processed: 2,
      failed: 0,
      remaining: 0,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })
    expect(harness429.files.has('saved://photo-429.jpg')).toBe(false)
  })

  it('keeps lastSyncError non-null when an exhausted 4xx op remains after a subsequent edit succeeds', async () => {
    const harness = createFakePlatform(true)
    const { api, spies } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const store = createBoardStore({
      accountKey: 'acct-sticky-error',
      api,
      platform: harness.platform,
    })
    await store.refreshFromServer()

    harness.setOnline(false)
    store.updateCell(0, { title: '违规内容' })
    store.updateCell(1, { title: '正常内容-1' })

    spies.updateBoardCells.mockRejectedValueOnce(
      Object.assign(new Error('内容未通过安全审核'), { status: 400 }),
    )

    harness.setOnline(true)
    const firstFlush = await store.flushOutbox()
    expect(firstFlush).toEqual({
      processed: 1,
      failed: 1,
      remaining: 1,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })
    expect(store.pendingSyncCount.value).toBe(1)
    expect(store.lastSyncError.value).toBe('内容未通过安全审核')

    // Subsequent valid edit flushes with failed === 0, but exhausted 4xx op still remains
    harness.setOnline(false)
    store.updateCell(2, { title: '正常内容-2' })
    harness.setOnline(true)

    const secondFlush = await store.flushOutbox()
    expect(secondFlush).toEqual({
      processed: 1,
      failed: 0,
      remaining: 1,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })
    expect(store.pendingSyncCount.value).toBe(1)
    expect(store.lastSyncError.value).toBe('内容未通过安全审核')

    // Manual retryFailedSync clears the exhausted op & resets lastSyncError once accepted
    const retryRes = await store.retryFailedSync()
    expect(retryRes).toEqual({
      processed: 1,
      failed: 0,
      remaining: 0,
      stoppedOnAuth: false,
      stoppedOnOffline: false,
    })
    expect(store.pendingSyncCount.value).toBe(0)
    expect(store.lastSyncError.value).toBeNull()
  })

  it('BoardStore.dispose() stops its detached storeScope cleanly', () => {
    const harness = createFakePlatform(false)
    const { api } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])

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
      const store = createBoardStore({
        accountKey: 'acct-dispose',
        api,
        platform: harness.platform,
      })

      expect(capturedScopes).toHaveLength(1)
      expect(capturedScopes[0]?.active).toBe(true)

      store.dispose()
      expect(capturedScopes[0]?.active).toBe(false)
    } finally {
      runSpy.mockRestore()
    }
  })

  it('returns accurate error reasons instead of queue_full when board or cell is missing', async () => {
    const harness = createFakePlatform(false)
    const { api } = createFakeApi([makeBoardDetail({ id: 1, gridSize: 3 })])
    const store = createBoardStore({
      accountKey: 'acct-reasons',
      api,
      platform: harness.platform,
    })

    expect(store.updateCell(0, { title: '无卡片' })).toEqual({
      ok: false,
      reason: 'no_active_board',
    })
    expect(store.updateActiveBoardMeta({ title: '无卡片' })).toEqual({
      ok: false,
      reason: 'no_active_board',
    })
    expect(await store.unmarkCell(0)).toEqual({
      ok: false,
      reason: 'no_active_board',
    })

    await store.refreshFromServer()
    expect(store.updateCell(99, { title: '越界格子' })).toEqual({
      ok: false,
      reason: 'cell_not_found',
    })
    expect(await store.unmarkCell(-1)).toEqual({
      ok: false,
      reason: 'cell_not_found',
    })
  })
})
