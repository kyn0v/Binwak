import type { Board, BoardDetail, Cell } from '../../../shared/types'
import type { MediaAdapter, StorageAdapter } from '@/platform'
import type { AccountReadCache, CachedBoard, CachedCell, ReconcileResult } from './types'

const READ_CACHE_PREFIX = 'binwak-v2-cache/'

export function readCacheKey(accountKey: string): string {
  return `${READ_CACHE_PREFIX}${accountKey}`
}

export function createEmptyReadCache(nowIso: string = new Date().toISOString()): AccountReadCache {
  return {
    version: 2,
    activeBoardId: null,
    boards: {},
    updatedAt: nowIso,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function parseCachedCell(raw: unknown): CachedCell | null {
  if (!isRecord(raw)) return null
  if (typeof raw.position !== 'number' || !Number.isInteger(raw.position) || raw.position < 0) {
    return null
  }
  if (typeof raw.title !== 'string') return null
  if (typeof raw.completed !== 'boolean') return null

  const cell: CachedCell = {
    position: raw.position,
    title: raw.title,
    illustrationPath: typeof raw.illustrationPath === 'string' ? raw.illustrationPath : '',
    imageName: typeof raw.imageName === 'string' ? raw.imageName : '',
    completed: raw.completed,
    note: typeof raw.note === 'string' ? raw.note : '',
    locationName: typeof raw.locationName === 'string' ? raw.locationName : '',
  }

  const illustrationUrl = parseOptionalString(raw.illustrationUrl)
  if (illustrationUrl !== undefined) cell.illustrationUrl = illustrationUrl

  const imageUrl = parseOptionalString(raw.imageUrl)
  if (imageUrl !== undefined) cell.imageUrl = imageUrl

  const localPhotoPath = parseOptionalString(raw.localPhotoPath)
  if (localPhotoPath !== undefined && localPhotoPath.length > 0) {
    cell.localPhotoPath = localPhotoPath
  }

  const completedAt = parseOptionalString(raw.completedAt)
  if (completedAt !== undefined) cell.completedAt = completedAt

  if (typeof raw.pendingUpload === 'boolean') {
    cell.pendingUpload = raw.pendingUpload
  }

  return cell
}

function parseCachedBoard(raw: unknown): CachedBoard | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'number' || !Number.isInteger(raw.id) || raw.id <= 0) return null
  if (typeof raw.title !== 'string') return null
  if (typeof raw.gridSize !== 'number' || !Number.isInteger(raw.gridSize) || raw.gridSize <= 0) {
    return null
  }
  if (typeof raw.theme !== 'string') return null
  if (!Array.isArray(raw.cells)) return null

  const cells: CachedCell[] = []
  for (const rawCell of raw.cells) {
    const parsed = parseCachedCell(rawCell)
    if (!parsed) return null
    cells.push(parsed)
  }

  const sourceTemplateId =
    raw.sourceTemplateId === null ||
    (typeof raw.sourceTemplateId === 'number' && Number.isInteger(raw.sourceTemplateId))
      ? raw.sourceTemplateId
      : null

  return {
    id: raw.id,
    sourceTemplateId,
    title: raw.title,
    gridSize: raw.gridSize,
    theme: raw.theme,
    isFavorite: typeof raw.isFavorite === 'boolean' ? raw.isFavorite : false,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    cells,
  }
}

export function loadReadCache(accountKey: string, storage: StorageAdapter): AccountReadCache {
  const raw = storage.get<unknown>(readCacheKey(accountKey))
  if (!isRecord(raw) || raw.version !== 2) {
    return createEmptyReadCache()
  }

  if (!isRecord(raw.boards)) {
    return createEmptyReadCache()
  }

  const boards: Record<string, CachedBoard> = {}
  for (const [key, value] of Object.entries(raw.boards)) {
    const board = parseCachedBoard(value)
    if (!board) continue
    boards[String(board.id)] = board
    if (key !== String(board.id)) {
      delete boards[key]
    }
  }

  const rawActiveId = raw.activeBoardId
  let activeBoardId: number | null =
    rawActiveId === null || (typeof rawActiveId === 'number' && Number.isInteger(rawActiveId))
      ? rawActiveId
      : null

  if (activeBoardId !== null && !boards[String(activeBoardId)]) {
    const firstBoard = Object.values(boards)[0]
    activeBoardId = firstBoard ? firstBoard.id : null
  }

  return {
    version: 2,
    activeBoardId,
    boards,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  }
}

export function saveReadCache(
  accountKey: string,
  cache: AccountReadCache,
  storage: StorageAdapter,
): boolean {
  const payload: AccountReadCache = {
    version: 2,
    activeBoardId: cache.activeBoardId,
    boards: cache.boards,
    updatedAt: cache.updatedAt,
  }
  return storage.set(readCacheKey(accountKey), payload)
}

export function clearReadCache(accountKey: string, storage: StorageAdapter): boolean {
  return storage.remove(readCacheKey(accountKey))
}

export function cachedCellFromServer(
  cell: Cell,
  existing?: CachedCell,
  pendingLocalFiles?: ReadonlySet<string>,
): CachedCell {
  const result: CachedCell = {
    position: cell.position,
    title: cell.title,
    illustrationPath: cell.illustrationPath ?? '',
    imageName: cell.imageName,
    completed: cell.completed,
    note: cell.note ?? '',
    locationName: cell.locationName ?? '',
  }

  if (cell.illustrationUrl !== undefined) result.illustrationUrl = cell.illustrationUrl
  if (cell.imageUrl !== undefined) result.imageUrl = cell.imageUrl
  if (cell.completedAt !== undefined) result.completedAt = cell.completedAt

  if (
    existing?.localPhotoPath &&
    pendingLocalFiles !== undefined &&
    pendingLocalFiles.has(existing.localPhotoPath)
  ) {
    result.localPhotoPath = existing.localPhotoPath
    result.pendingUpload = true
  }

  return result
}

function cachedBoardFromServer(
  board: Board,
  existing: CachedBoard | undefined,
  detailCells: readonly Cell[] | undefined,
  pendingLocalFiles: ReadonlySet<string>,
): CachedBoard {
  const existingByPos = new Map<number, CachedCell>()
  if (existing) {
    for (const cell of existing.cells) {
      existingByPos.set(cell.position, cell)
    }
  }

  const cells: CachedCell[] =
    detailCells !== undefined
      ? detailCells.map((serverCell) =>
          cachedCellFromServer(serverCell, existingByPos.get(serverCell.position), pendingLocalFiles),
        )
      : existing
        ? existing.cells.map((cell) => ({ ...cell }))
        : []

  return {
    id: board.id,
    sourceTemplateId: board.sourceTemplateId ?? null,
    title: board.title,
    gridSize: board.gridSize,
    theme: board.theme,
    isFavorite: Boolean(board.isFavorite),
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    cells,
  }
}

function collectLocalPhotoPaths(boards: Record<string, CachedBoard>): Set<string> {
  const paths = new Set<string>()
  for (const board of Object.values(boards)) {
    for (const cell of board.cells) {
      if (cell.localPhotoPath) {
        paths.add(cell.localPhotoPath)
      }
    }
  }
  return paths
}

export async function reconcileBoardsWithServer(
  cache: AccountReadCache,
  serverBoards: readonly Board[],
  activeDetail: BoardDetail | null,
  pendingLocalFiles: ReadonlySet<string>,
  media: Pick<MediaAdapter, 'removeFile'>,
): Promise<ReconcileResult> {
  const previousLocalFiles = collectLocalPhotoPaths(cache.boards)
  const serverIds = new Set<number>(serverBoards.map((board) => board.id))

  const prunedBoardIds: number[] = []
  for (const existingBoard of Object.values(cache.boards)) {
    if (!serverIds.has(existingBoard.id)) {
      prunedBoardIds.push(existingBoard.id)
    }
  }

  const nextBoards: Record<string, CachedBoard> = {}
  for (const serverBoard of serverBoards) {
    const key = String(serverBoard.id)
    const existing = cache.boards[key]
    const detailCells =
      activeDetail && activeDetail.id === serverBoard.id ? activeDetail.cells : undefined
    nextBoards[key] = cachedBoardFromServer(serverBoard, existing, detailCells, pendingLocalFiles)
  }

  let nextActiveBoardId: number | null = null
  if (cache.activeBoardId !== null && serverIds.has(cache.activeBoardId)) {
    nextActiveBoardId = cache.activeBoardId
  } else if (activeDetail && serverIds.has(activeDetail.id)) {
    nextActiveBoardId = activeDetail.id
  } else if (serverBoards.length > 0) {
    nextActiveBoardId = serverBoards[0].id
  }

  const referencedPaths = collectLocalPhotoPaths(nextBoards)
  for (const pendingPath of pendingLocalFiles) {
    referencedPaths.add(pendingPath)
  }

  const removedOrphanFiles: string[] = []
  for (const localPath of previousLocalFiles) {
    if (referencedPaths.has(localPath)) continue
    try {
      const removed = await media.removeFile(localPath)
      if (removed) {
        removedOrphanFiles.push(localPath)
      }
    } catch {
      // Best-effort orphan file cleanup; never block reconciliation.
    }
  }

  const nextCache: AccountReadCache = {
    version: 2,
    activeBoardId: nextActiveBoardId,
    boards: nextBoards,
    updatedAt: new Date().toISOString(),
  }

  return {
    cache: nextCache,
    prunedBoardIds,
    removedOrphanFiles,
  }
}
