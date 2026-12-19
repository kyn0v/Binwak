import { computed, effectScope, ref, type ComputedRef, type Ref } from 'vue'
import type { Board, Cell, UploadResponse } from '../../../shared/types'
import { PRESET_PACKS, countBingoLines } from '../../../shared/constants'
import { getPlatform, type PlatformAdapter } from '@/platform'
import { createOutbox, type Outbox } from './outbox'
import {
  cachedCellFromServer,
  createEmptyReadCache,
  loadReadCache,
  reconcileBoardsWithServer,
  saveReadCache,
} from './readCache'
import type {
  AccountReadCache,
  BoardMetaPatch,
  CachedBoard,
  CachedCell,
  CellUpdatePatch,
  FlushResult,
  OutboxEnqueueResult,
  OutboxFlushHooks,
  OutboxOp,
  V2SyncApi,
} from './types'

export interface CreateBoardStoreOptions {
  accountKey: string
  api: V2SyncApi
  platform?: PlatformAdapter
  now?: () => number
}

export interface BoardStore {
  boards: Ref<CachedBoard[]>
  activeBoardId: Ref<number | null>
  activeBoard: ComputedRef<CachedBoard | null>
  bingoLines: ComputedRef<number>
  pendingSyncCount: Ref<number>
  isSyncing: Ref<boolean>
  lastSyncError: Ref<string | null>
  outbox: Outbox
  hydrateFromCache(): AccountReadCache
  refreshFromServer(): Promise<void>
  selectBoard(boardId: number): boolean
  updateCell(position: number, patch: CellUpdatePatch): OutboxEnqueueResult
  captureCellPhoto(
    position: number,
    tempFilePath: string,
    meta?: { note?: string; locationName?: string },
  ): Promise<OutboxEnqueueResult>
  unmarkCell(position: number): Promise<OutboxEnqueueResult>
  updateActiveBoardMeta(patch: BoardMetaPatch): OutboxEnqueueResult
  fillEmptyCellsFromPreset(
    packId: string,
    random?: () => number,
  ): { filledCount: number; failedCount: number }
  pickInspirationWord(exclude?: Iterable<string>, random?: () => number): string | null
  flushOutbox(): Promise<FlushResult>
  retryFailedSync(): Promise<FlushResult>
  syncNow(): Promise<FlushResult>
  dispose(): void
}

function shuffleWith<T>(items: readonly T[], random: () => number): T[] {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i -= 1) {
    const r = Math.min(Math.max(random(), 0), 0.9999999)
    const j = Math.floor(r * (i + 1))
    const tmp = result[i]
    result[i] = result[j]
    result[j] = tmp
  }
  return result
}

function findOrCreateCell(board: CachedBoard, position: number): CachedCell | null {
  const maxCells = board.gridSize * board.gridSize
  if (!Number.isInteger(position) || position < 0 || position >= maxCells) {
    return null
  }
  const existing = board.cells.find((cell) => cell.position === position)
  if (existing) return existing

  const created: CachedCell = {
    position,
    title: '',
    illustrationPath: '',
    imageName: '',
    completed: false,
    note: '',
    locationName: '',
  }
  board.cells.push(created)
  board.cells.sort((a, b) => a.position - b.position)
  return created
}

function applyOpToCache(cache: AccountReadCache, op: OutboxOp, nowIso: string): void {
  const board = cache.boards[String(op.boardId)]
  if (!board) return

  switch (op.kind) {
    case 'board.meta': {
      if (op.patch.title !== undefined) board.title = op.patch.title
      if (op.patch.theme !== undefined) board.theme = op.patch.theme
      return
    }
    case 'cell.update': {
      const cell = findOrCreateCell(board, op.position)
      if (!cell) return
      if (op.patch.title !== undefined) cell.title = op.patch.title
      if (op.patch.illustrationPath !== undefined) cell.illustrationPath = op.patch.illustrationPath
      if (op.patch.note !== undefined) cell.note = op.patch.note
      if (op.patch.locationName !== undefined) cell.locationName = op.patch.locationName
      if (op.patch.completed !== undefined) {
        cell.completed = op.patch.completed
        if (op.patch.completed) {
          cell.completedAt = cell.completedAt ?? nowIso
        } else {
          delete cell.completedAt
        }
      }
      return
    }
    case 'cell.uploadPhoto': {
      const cell = findOrCreateCell(board, op.position)
      if (!cell) return
      cell.localPhotoPath = op.localFilePath
      cell.completed = true
      cell.completedAt = cell.completedAt ?? nowIso
      cell.pendingUpload = true
      if (op.note !== undefined) cell.note = op.note
      if (op.locationName !== undefined) cell.locationName = op.locationName
      return
    }
    case 'cell.unmark': {
      const cell = findOrCreateCell(board, op.position)
      if (!cell) return
      cell.completed = false
      delete cell.completedAt
      cell.imageName = ''
      delete cell.imageUrl
      delete cell.localPhotoPath
      cell.pendingUpload = false
      return
    }
    default: {
      const _exhaustive: never = op
      return _exhaustive
    }
  }
}

function applyPendingOpsOverlay(
  cache: AccountReadCache,
  pendingOps: readonly OutboxOp[],
  nowIso: string,
): void {
  for (const op of pendingOps) {
    applyOpToCache(cache, op, nowIso)
  }
}

function cloneBoard(board: CachedBoard): CachedBoard {
  return {
    ...board,
    cells: board.cells.map((cell) => ({ ...cell })),
  }
}

export function createBoardStore(options: CreateBoardStoreOptions): BoardStore {
  const platform = options.platform ?? getPlatform()
  const now = options.now ?? (() => Date.now())
  const nowIso = (): string => new Date(now()).toISOString()

  const outbox = createOutbox({
    accountKey: options.accountKey,
    platform,
    now,
  })

  let cache: AccountReadCache = createEmptyReadCache(nowIso())

  const boards = ref<CachedBoard[]>([])
  const activeBoardId = ref<number | null>(null)
  const pendingSyncCount = ref<number>(outbox.pendingCount())
  const isSyncing = ref<boolean>(false)
  const lastSyncError = ref<string | null>(null)

  const storeScope = effectScope(true)
  const { activeBoard, bingoLines } = storeScope.run(() => {
    const activeBoardRef = computed<CachedBoard | null>(() => {
      if (activeBoardId.value === null) return null
      return boards.value.find((board) => board.id === activeBoardId.value) ?? null
    })

    const bingoLinesRef = computed<number>(() => {
      const board = activeBoardRef.value
      if (!board) return 0
      const total = board.gridSize * board.gridSize
      const completed = Array.from({ length: total }, () => false)
      for (const cell of board.cells) {
        if (cell.position >= 0 && cell.position < total) {
          completed[cell.position] = cell.completed
        }
      }
      return countBingoLines(completed, board.gridSize)
    })

    return { activeBoard: activeBoardRef, bingoLines: bingoLinesRef }
  })!

  function syncRefs(): void {
    boards.value = Object.values(cache.boards).map(cloneBoard)
    activeBoardId.value = cache.activeBoardId
    pendingSyncCount.value = outbox.pendingCount()
  }

  function commitCache(): void {
    cache.updatedAt = nowIso()
    saveReadCache(options.accountKey, cache, platform.storage)
    syncRefs()
  }

  function getActiveCachedBoard(): CachedBoard | null {
    if (cache.activeBoardId === null) return null
    return cache.boards[String(cache.activeBoardId)] ?? null
  }

  function buildFlushHooks(): OutboxFlushHooks {
    return {
      resolveCellTitle: (boardId, position) => {
        const board = cache.boards[String(boardId)]
        return board?.cells.find((cell) => cell.position === position)?.title
      },
      onPhotoUploaded: (boardId: number, position: number, upload: UploadResponse) => {
        const board = cache.boards[String(boardId)]
        if (!board) return
        const cell = findOrCreateCell(board, position)
        if (!cell) return
        cell.imageName = upload.fileName
        cell.imageUrl = upload.url
        delete cell.localPhotoPath
        cell.pendingUpload = false
        cell.completed = true
        cell.completedAt = cell.completedAt ?? nowIso()
        commitCache()
      },
      onBoardCellsUpdated: (boardId: number, serverCells: Cell[]) => {
        const board = cache.boards[String(boardId)]
        if (!board) return
        const existingByPos = new Map(board.cells.map((cell) => [cell.position, cell]))
        const pendingFiles = outbox.pendingLocalFiles()
        board.cells = serverCells.map((cell) =>
          cachedCellFromServer(cell, existingByPos.get(cell.position), pendingFiles),
        )
        const remainingForBoard = outbox.list().filter((op) => op.boardId === boardId)
        applyPendingOpsOverlay(cache, remainingForBoard, nowIso())
        commitCache()
      },
      onBoardMetaUpdated: (serverBoard: Board) => {
        const board = cache.boards[String(serverBoard.id)]
        if (!board) return
        board.title = serverBoard.title
        board.theme = serverBoard.theme
        board.gridSize = serverBoard.gridSize
        board.isFavorite = Boolean(serverBoard.isFavorite)
        board.updatedAt = serverBoard.updatedAt
        commitCache()
      },
    }
  }

  async function flushOutbox(): Promise<FlushResult> {
    isSyncing.value = true
    try {
      const result = await outbox.flush(options.api, buildFlushHooks())
      pendingSyncCount.value = outbox.pendingCount()
      const remainingErr = outbox.list().find((op) => op.lastError)?.lastError ?? null
      if (result.stoppedOnAuth) {
        lastSyncError.value = 'AUTH_REQUIRED'
      } else if (result.failed > 0) {
        lastSyncError.value = remainingErr ?? 'SYNC_FAILED'
      } else {
        lastSyncError.value = remainingErr
      }
      return result
    } finally {
      isSyncing.value = false
    }
  }

  function triggerBackgroundFlush(): void {
    void flushOutbox().catch(() => {
      // Best-effort background sync; errors are recorded in lastSyncError/outbox.
    })
  }

  function hydrateFromCache(): AccountReadCache {
    cache = loadReadCache(options.accountKey, platform.storage)
    syncRefs()
    return cache
  }

  async function refreshFromServer(): Promise<void> {
    const serverBoards = await options.api.listBoards()
    const preferredId =
      cache.activeBoardId !== null && serverBoards.some((b) => b.id === cache.activeBoardId)
        ? cache.activeBoardId
        : (serverBoards[0]?.id ?? null)

    const activeDetail =
      preferredId !== null ? await options.api.getBoard(preferredId) : null

    const reconciled = await reconcileBoardsWithServer(
      cache,
      serverBoards,
      activeDetail,
      outbox.pendingLocalFiles(),
      platform.media,
    )

    cache = reconciled.cache
    applyPendingOpsOverlay(cache, outbox.list(), nowIso())
    commitCache()
  }

  function selectBoard(boardId: number): boolean {
    if (!cache.boards[String(boardId)]) return false
    cache.activeBoardId = boardId
    commitCache()
    return true
  }

  function updateCell(position: number, patch: CellUpdatePatch): OutboxEnqueueResult {
    const board = getActiveCachedBoard()
    if (!board) return { ok: false, reason: 'no_active_board' }

    const cell = findOrCreateCell(board, position)
    if (!cell) return { ok: false, reason: 'cell_not_found' }

    const result = outbox.enqueueCellUpdate(board.id, position, patch)
    if (!result.ok) return result

    const stamp = nowIso()
    if (patch.title !== undefined) cell.title = patch.title
    if (patch.illustrationPath !== undefined) cell.illustrationPath = patch.illustrationPath
    if (patch.note !== undefined) cell.note = patch.note
    if (patch.locationName !== undefined) cell.locationName = patch.locationName
    if (patch.completed !== undefined) {
      cell.completed = patch.completed
      if (patch.completed) {
        cell.completedAt = cell.completedAt ?? stamp
      } else {
        delete cell.completedAt
      }
    }
    board.updatedAt = stamp
    commitCache()
    triggerBackgroundFlush()
    return result
  }

  async function captureCellPhoto(
    position: number,
    tempFilePath: string,
    meta?: { note?: string; locationName?: string },
  ): Promise<OutboxEnqueueResult> {
    const board = getActiveCachedBoard()
    if (!board) return { ok: false, reason: 'no_active_board' }

    const cell = findOrCreateCell(board, position)
    if (!cell) return { ok: false, reason: 'cell_not_found' }

    const persistedPath = await platform.media.persistFile(tempFilePath)
    const result = await outbox.enqueuePhotoUpload(board.id, position, persistedPath, meta)
    if (!result.ok) {
      try {
        await platform.media.removeFile(persistedPath)
      } catch {
        // Best-effort cleanup when queue is full.
      }
      return result
    }

    const stamp = nowIso()
    cell.localPhotoPath = persistedPath
    cell.completed = true
    cell.completedAt = cell.completedAt ?? stamp
    cell.pendingUpload = true
    if (meta?.note !== undefined) cell.note = meta.note
    if (meta?.locationName !== undefined) cell.locationName = meta.locationName
    board.updatedAt = stamp
    commitCache()
    triggerBackgroundFlush()
    return result
  }

  async function unmarkCell(position: number): Promise<OutboxEnqueueResult> {
    const board = getActiveCachedBoard()
    if (!board) return { ok: false, reason: 'no_active_board' }

    const cell = findOrCreateCell(board, position)
    if (!cell) return { ok: false, reason: 'cell_not_found' }

    const isPendingLocalOnly =
      Boolean(cell.pendingUpload) && !cell.imageName && !cell.imageUrl
    const hadRemotePhoto =
      !isPendingLocalOnly && (Boolean(cell.imageName) || Boolean(cell.imageUrl) || cell.completed)

    const previousLocalPath = cell.localPhotoPath
    const wasTrackedByOutbox = previousLocalPath
      ? outbox.pendingLocalFiles().has(previousLocalPath)
      : false
    const result = await outbox.enqueueCellUnmark(board.id, position, { hadRemotePhoto })
    if (!result.ok) return result

    cell.completed = false
    delete cell.completedAt
    cell.imageName = ''
    delete cell.imageUrl
    delete cell.localPhotoPath
    cell.pendingUpload = false
    board.updatedAt = nowIso()

    if (previousLocalPath && !wasTrackedByOutbox) {
      try {
        await platform.media.removeFile(previousLocalPath)
      } catch {
        // Best-effort cleanup of untracked local file.
      }
    }

    commitCache()
    triggerBackgroundFlush()
    return result
  }

  function updateActiveBoardMeta(patch: BoardMetaPatch): OutboxEnqueueResult {
    const board = getActiveCachedBoard()
    if (!board) return { ok: false, reason: 'no_active_board' }

    const result = outbox.enqueueBoardMeta(board.id, patch)
    if (!result.ok) return result

    if (patch.title !== undefined) board.title = patch.title
    if (patch.theme !== undefined) board.theme = patch.theme
    board.updatedAt = nowIso()
    commitCache()
    triggerBackgroundFlush()
    return result
  }

  function fillEmptyCellsFromPreset(
    packId: string,
    random: () => number = Math.random,
  ): { filledCount: number; failedCount: number } {
    const board = getActiveCachedBoard()
    const pack = PRESET_PACKS.find((candidate) => candidate.id === packId)
    if (!board || !pack) {
      return { filledCount: 0, failedCount: 0 }
    }

    const total = board.gridSize * board.gridSize
    const emptyPositions: number[] = []
    const usedWords = new Set<string>()

    for (let position = 0; position < total; position += 1) {
      const cell = findOrCreateCell(board, position)
      if (!cell) continue
      const trimmed = cell.title.trim()
      if (trimmed.length === 0) {
        emptyPositions.push(position)
      } else {
        usedWords.add(trimmed)
      }
    }

    if (emptyPositions.length === 0) {
      return { filledCount: 0, failedCount: 0 }
    }

    const primaryPool = shuffleWith(
      pack.words.filter((word) => !usedWords.has(word.trim())),
      random,
    )
    const fallbackPool = shuffleWith(
      PRESET_PACKS.filter((other) => other.id !== pack.id)
        .flatMap((other) => other.words)
        .filter((word) => !usedWords.has(word.trim()) && !primaryPool.includes(word)),
      random,
    )
    const candidates = [...primaryPool, ...fallbackPool]

    let filledCount = 0
    let failedCount = 0
    const stamp = nowIso()

    for (let i = 0; i < emptyPositions.length; i += 1) {
      const word = candidates[i]
      if (!word) break
      const position = emptyPositions[i]
      const result = outbox.enqueueCellUpdate(board.id, position, { title: word })
      if (!result.ok) {
        failedCount += 1
        continue
      }
      const cell = findOrCreateCell(board, position)
      if (cell) {
        cell.title = word
        filledCount += 1
      }
    }

    if (filledCount > 0) {
      board.updatedAt = stamp
      commitCache()
      triggerBackgroundFlush()
    }

    return { filledCount, failedCount }
  }

  function pickInspirationWord(
    exclude?: Iterable<string>,
    random: () => number = Math.random,
  ): string | null {
    const excluded = new Set<string>()
    const board = getActiveCachedBoard()
    if (board) {
      for (const cell of board.cells) {
        const trimmed = cell.title.trim()
        if (trimmed) excluded.add(trimmed)
      }
    }
    if (exclude) {
      for (const word of exclude) {
        const trimmed = word.trim()
        if (trimmed) excluded.add(trimmed)
      }
    }

    const uniqueWords: string[] = []
    const seen = new Set<string>()
    for (const pack of PRESET_PACKS) {
      for (const word of pack.words) {
        const trimmed = word.trim()
        if (!trimmed || seen.has(trimmed) || excluded.has(trimmed)) continue
        seen.add(trimmed)
        uniqueWords.push(word)
      }
    }

    if (uniqueWords.length === 0) return null
    const r = Math.min(Math.max(random(), 0), 0.9999999)
    return uniqueWords[Math.floor(r * uniqueWords.length)] ?? null
  }

  async function retryFailedSync(): Promise<FlushResult> {
    outbox.retryFailed()
    return flushOutbox()
  }

  async function syncNow(): Promise<FlushResult> {
    const flushResult = await flushOutbox()
    if (!flushResult.stoppedOnAuth && !flushResult.stoppedOnOffline) {
      await refreshFromServer()
    }
    return flushResult
  }

  function dispose(): void {
    storeScope.stop()
  }

  return {
    boards,
    activeBoardId,
    activeBoard,
    bingoLines,
    pendingSyncCount,
    isSyncing,
    lastSyncError,
    outbox,
    hydrateFromCache,
    refreshFromServer,
    selectBoard,
    updateCell,
    captureCellPhoto,
    unmarkCell,
    updateActiveBoardMeta,
    fillEmptyCellsFromPreset,
    pickInspirationWord,
    flushOutbox,
    retryFailedSync,
    syncNow,
    dispose,
  }
}
