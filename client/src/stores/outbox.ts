import { getPlatform, type MediaAdapter, type PlatformAdapter } from '@/platform'
import type {
  BoardMetaPatch,
  CellUpdateOp,
  CellUpdatePatch,
  CellUploadPhotoOp,
  FlushResult,
  OutboxEnqueueResult,
  OutboxFlushHooks,
  OutboxOp,
  V2SyncApi,
} from './types'

export const MAX_OUTBOX_ENTRIES = 100
export const MAX_OUTBOX_RETRIES = 5

const OUTBOX_PREFIX = 'binwak-v2-outbox/'

export function outboxStorageKey(accountKey: string): string {
  return `${OUTBOX_PREFIX}${accountKey}`
}

export interface CreateOutboxOptions {
  accountKey: string
  platform?: PlatformAdapter
  now?: () => number
  idGenerator?: () => string
}

export interface Outbox {
  list(): OutboxOp[]
  pendingCount(): number
  pendingLocalFiles(): Set<string>
  enqueueCellUpdate(boardId: number, position: number, patch: CellUpdatePatch): OutboxEnqueueResult
  enqueuePhotoUpload(
    boardId: number,
    position: number,
    localFilePath: string,
    meta?: { note?: string; locationName?: string },
  ): Promise<OutboxEnqueueResult>
  enqueueCellUnmark(
    boardId: number,
    position: number,
    options?: { hadRemotePhoto?: boolean },
  ): Promise<OutboxEnqueueResult>
  enqueueBoardMeta(boardId: number, patch: BoardMetaPatch): OutboxEnqueueResult
  flush(api: V2SyncApi, hooks?: OutboxFlushHooks): Promise<FlushResult>
  retryFailed(): number
  clear(): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cleanCellPatch(patch: CellUpdatePatch): CellUpdatePatch {
  const cleaned: CellUpdatePatch = {}
  if (patch.title !== undefined) cleaned.title = patch.title
  if (patch.illustrationPath !== undefined) cleaned.illustrationPath = patch.illustrationPath
  if (patch.completed !== undefined) cleaned.completed = patch.completed
  if (patch.note !== undefined) cleaned.note = patch.note
  if (patch.locationName !== undefined) cleaned.locationName = patch.locationName
  return cleaned
}

function cleanBoardMetaPatch(patch: BoardMetaPatch): BoardMetaPatch {
  const cleaned: BoardMetaPatch = {}
  if (patch.title !== undefined) cleaned.title = patch.title
  if (patch.theme !== undefined) cleaned.theme = patch.theme
  return cleaned
}

function parseCellPatch(raw: unknown): CellUpdatePatch | null {
  if (!isRecord(raw)) return null
  const patch: CellUpdatePatch = {}
  if (typeof raw.title === 'string') patch.title = raw.title
  if (typeof raw.illustrationPath === 'string') patch.illustrationPath = raw.illustrationPath
  if (typeof raw.completed === 'boolean') patch.completed = raw.completed
  if (typeof raw.note === 'string') patch.note = raw.note
  if (typeof raw.locationName === 'string') patch.locationName = raw.locationName
  return patch
}

function parseBoardMetaPatch(raw: unknown): BoardMetaPatch | null {
  if (!isRecord(raw)) return null
  const patch: BoardMetaPatch = {}
  if (typeof raw.title === 'string') patch.title = raw.title
  if (typeof raw.theme === 'string') patch.theme = raw.theme
  return patch
}

function parseOutboxOp(raw: unknown): OutboxOp | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null
  if (typeof raw.boardId !== 'number' || !Number.isInteger(raw.boardId) || raw.boardId <= 0) {
    return null
  }
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null
  if (typeof raw.retries !== 'number' || !Number.isInteger(raw.retries) || raw.retries < 0) {
    return null
  }

  const lastError = typeof raw.lastError === 'string' ? raw.lastError : undefined

  switch (raw.kind) {
    case 'cell.update': {
      if (typeof raw.position !== 'number' || !Number.isInteger(raw.position) || raw.position < 0) {
        return null
      }
      const patch = parseCellPatch(raw.patch)
      if (!patch) return null
      return {
        kind: 'cell.update',
        id: raw.id,
        boardId: raw.boardId,
        position: raw.position,
        patch,
        createdAt: raw.createdAt,
        retries: raw.retries,
        ...(lastError !== undefined ? { lastError } : {}),
      }
    }
    case 'cell.uploadPhoto': {
      if (typeof raw.position !== 'number' || !Number.isInteger(raw.position) || raw.position < 0) {
        return null
      }
      if (typeof raw.localFilePath !== 'string' || raw.localFilePath.length === 0) return null
      return {
        kind: 'cell.uploadPhoto',
        id: raw.id,
        boardId: raw.boardId,
        position: raw.position,
        localFilePath: raw.localFilePath,
        ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
        ...(typeof raw.locationName === 'string' ? { locationName: raw.locationName } : {}),
        createdAt: raw.createdAt,
        retries: raw.retries,
        ...(lastError !== undefined ? { lastError } : {}),
      }
    }
    case 'cell.unmark': {
      if (typeof raw.position !== 'number' || !Number.isInteger(raw.position) || raw.position < 0) {
        return null
      }
      return {
        kind: 'cell.unmark',
        id: raw.id,
        boardId: raw.boardId,
        position: raw.position,
        createdAt: raw.createdAt,
        retries: raw.retries,
        ...(lastError !== undefined ? { lastError } : {}),
      }
    }
    case 'board.meta': {
      const patch = parseBoardMetaPatch(raw.patch)
      if (!patch) return null
      return {
        kind: 'board.meta',
        id: raw.id,
        boardId: raw.boardId,
        patch,
        createdAt: raw.createdAt,
        retries: raw.retries,
        ...(lastError !== undefined ? { lastError } : {}),
      }
    }
    default:
      return null
  }
}

function cloneOp(op: OutboxOp): OutboxOp {
  switch (op.kind) {
    case 'cell.update':
      return { ...op, patch: { ...op.patch } }
    case 'board.meta':
      return { ...op, patch: { ...op.patch } }
    case 'cell.uploadPhoto':
      return { ...op }
    case 'cell.unmark':
      return { ...op }
    default: {
      const _exhaustive: never = op
      return _exhaustive
    }
  }
}

function getErrorStatus(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined
  if (typeof error.status === 'number') return error.status
  if (typeof error.statusCode === 'number') return error.statusCode
  return undefined
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.length > 0) return error
  if (isRecord(error) && typeof error.message === 'string' && error.message.length > 0) {
    return error.message
  }
  return 'Unknown sync error'
}

async function safeRemoveFile(
  media: Pick<MediaAdapter, 'removeFile'>,
  filePath: string,
): Promise<void> {
  if (!filePath) return
  try {
    await media.removeFile(filePath)
  } catch {
    // Best-effort cleanup of local temp/persisted files.
  }
}

function isSameCellOp(
  op: OutboxOp,
  boardId: number,
  position: number,
): op is CellUpdateOp | CellUploadPhotoOp | Extract<OutboxOp, { kind: 'cell.unmark' }> {
  return op.kind !== 'board.meta' && op.boardId === boardId && op.position === position
}

function hasNonCompletedFields(patch: CellUpdatePatch): boolean {
  return (
    patch.title !== undefined ||
    patch.illustrationPath !== undefined ||
    patch.note !== undefined ||
    patch.locationName !== undefined
  )
}

export function createOutbox(options: CreateOutboxOptions): Outbox {
  const platform = options.platform ?? getPlatform()
  const now = options.now ?? (() => Date.now())
  let sequence = 0
  const nextId =
    options.idGenerator ??
    (() => {
      sequence += 1
      return `op-${now()}-${sequence}`
    })

  const storageKey = outboxStorageKey(options.accountKey)

  function loadOps(): OutboxOp[] {
    const raw = platform.storage.get<unknown>(storageKey)
    if (!Array.isArray(raw)) return []
    const parsed: OutboxOp[] = []
    for (const item of raw) {
      const op = parseOutboxOp(item)
      if (op) parsed.push(op)
    }
    return parsed
  }

  let ops: OutboxOp[] = loadOps()
  let inflightFlush: Promise<FlushResult> | null = null
  let retryOfflineCheck = false

  function persist(): void {
    platform.storage.set(storageKey, ops)
  }

  function removeById(id: string): boolean {
    const index = ops.findIndex((item) => item.id === id)
    if (index === -1) return false
    ops.splice(index, 1)
    return true
  }

  function enqueueCellUpdate(
    boardId: number,
    position: number,
    patch: CellUpdatePatch,
  ): OutboxEnqueueResult {
    const cleaned = cleanCellPatch(patch)

    for (let i = ops.length - 1; i >= 0; i -= 1) {
      const existing = ops[i]
      if (!isSameCellOp(existing, boardId, position)) continue
      if (existing.kind === 'cell.unmark' || existing.kind === 'cell.uploadPhoto') {
        break
      }
      if (existing.kind === 'cell.update') {
        existing.patch = { ...existing.patch, ...cleaned }
        existing.retries = 0
        delete existing.lastError
        persist()
        return { ok: true, op: cloneOp(existing), coalesced: true }
      }
    }

    if (ops.length >= MAX_OUTBOX_ENTRIES) {
      return { ok: false, reason: 'queue_full' }
    }

    const op: CellUpdateOp = {
      kind: 'cell.update',
      id: nextId(),
      boardId,
      position,
      patch: cleaned,
      createdAt: now(),
      retries: 0,
    }
    ops.push(op)
    persist()
    return { ok: true, op: cloneOp(op), coalesced: false }
  }

  async function enqueuePhotoUpload(
    boardId: number,
    position: number,
    localFilePath: string,
    meta?: { note?: string; locationName?: string },
  ): Promise<OutboxEnqueueResult> {
    const supersededFiles: string[] = []
    const keptOps: OutboxOp[] = []

    for (const existing of ops) {
      if (
        isSameCellOp(existing, boardId, position) &&
        (existing.kind === 'cell.unmark' || existing.kind === 'cell.uploadPhoto')
      ) {
        if (existing.kind === 'cell.uploadPhoto' && existing.localFilePath !== localFilePath) {
          supersededFiles.push(existing.localFilePath)
        }
        continue
      }
      keptOps.push(existing)
    }

    if (keptOps.length >= MAX_OUTBOX_ENTRIES) {
      return { ok: false, reason: 'queue_full' }
    }

    const op: CellUploadPhotoOp = {
      kind: 'cell.uploadPhoto',
      id: nextId(),
      boardId,
      position,
      localFilePath,
      ...(meta?.note !== undefined ? { note: meta.note } : {}),
      ...(meta?.locationName !== undefined ? { locationName: meta.locationName } : {}),
      createdAt: now(),
      retries: 0,
    }

    keptOps.push(op)
    ops = keptOps
    persist()

    for (const filePath of supersededFiles) {
      await safeRemoveFile(platform.media, filePath)
    }

    return { ok: true, op: cloneOp(op), coalesced: false }
  }

  async function enqueueCellUnmark(
    boardId: number,
    position: number,
    unmarkOptions?: { hadRemotePhoto?: boolean },
  ): Promise<OutboxEnqueueResult> {
    const hadRemotePhoto = unmarkOptions?.hadRemotePhoto !== false
    const canceledFiles: string[] = []
    const keptOps: OutboxOp[] = []
    let existingUnmark: Extract<OutboxOp, { kind: 'cell.unmark' }> | null = null

    for (const existing of ops) {
      if (!isSameCellOp(existing, boardId, position)) {
        keptOps.push(existing)
        continue
      }

      if (existing.kind === 'cell.uploadPhoto') {
        canceledFiles.push(existing.localFilePath)
        continue
      }

      if (existing.kind === 'cell.update') {
        if (!hasNonCompletedFields(existing.patch)) {
          continue
        }
        const strippedPatch: CellUpdatePatch = { ...existing.patch }
        delete strippedPatch.completed
        keptOps.push({
          ...existing,
          patch: strippedPatch,
        })
        continue
      }

      if (existing.kind === 'cell.unmark') {
        existingUnmark = existing
        keptOps.push(existing)
      }
    }

    if (!hadRemotePhoto) {
      ops = keptOps
      persist()
      for (const filePath of canceledFiles) {
        await safeRemoveFile(platform.media, filePath)
      }
      return { ok: true }
    }

    if (existingUnmark) {
      existingUnmark.retries = 0
      delete existingUnmark.lastError
      ops = keptOps
      persist()
      for (const filePath of canceledFiles) {
        await safeRemoveFile(platform.media, filePath)
      }
      return { ok: true, op: cloneOp(existingUnmark), coalesced: true }
    }

    if (keptOps.length >= MAX_OUTBOX_ENTRIES) {
      return { ok: false, reason: 'queue_full' }
    }

    const op: Extract<OutboxOp, { kind: 'cell.unmark' }> = {
      kind: 'cell.unmark',
      id: nextId(),
      boardId,
      position,
      createdAt: now(),
      retries: 0,
    }
    keptOps.push(op)
    ops = keptOps
    persist()

    for (const filePath of canceledFiles) {
      await safeRemoveFile(platform.media, filePath)
    }

    return { ok: true, op: cloneOp(op), coalesced: false }
  }

  function enqueueBoardMeta(boardId: number, patch: BoardMetaPatch): OutboxEnqueueResult {
    const cleaned = cleanBoardMetaPatch(patch)

    for (let i = ops.length - 1; i >= 0; i -= 1) {
      const existing = ops[i]
      if (existing.kind === 'board.meta' && existing.boardId === boardId) {
        existing.patch = { ...existing.patch, ...cleaned }
        existing.retries = 0
        delete existing.lastError
        persist()
        return { ok: true, op: cloneOp(existing), coalesced: true }
      }
    }

    if (ops.length >= MAX_OUTBOX_ENTRIES) {
      return { ok: false, reason: 'queue_full' }
    }

    const op: Extract<OutboxOp, { kind: 'board.meta' }> = {
      kind: 'board.meta',
      id: nextId(),
      boardId,
      patch: cleaned,
      createdAt: now(),
      retries: 0,
    }
    ops.push(op)
    persist()
    return { ok: true, op: cloneOp(op), coalesced: false }
  }

  async function executeOp(
    op: OutboxOp,
    api: V2SyncApi,
    hooks?: OutboxFlushHooks,
  ): Promise<void> {
    switch (op.kind) {
      case 'cell.update': {
        const resolvedTitle =
          op.patch.title ?? hooks?.resolveCellTitle?.(op.boardId, op.position) ?? ''
        const updatedCells = await api.updateBoardCells(op.boardId, [
          {
            position: op.position,
            title: resolvedTitle,
            ...(op.patch.illustrationPath !== undefined
              ? { illustrationPath: op.patch.illustrationPath }
              : {}),
            ...(op.patch.completed !== undefined ? { completed: op.patch.completed } : {}),
            ...(op.patch.note !== undefined ? { note: op.patch.note } : {}),
            ...(op.patch.locationName !== undefined
              ? { locationName: op.patch.locationName }
              : {}),
          },
        ])
        const wasStillQueued = removeById(op.id)
        persist()
        if (wasStillQueued) {
          hooks?.onBoardCellsUpdated?.(op.boardId, updatedCells)
        }
        return
      }
      case 'cell.uploadPhoto': {
        const upload = await api.uploadCellPhoto(op.localFilePath, op.boardId, op.position)
        const stillQueued = ops.some((item) => item.id === op.id)

        if (stillQueued && (op.note !== undefined || op.locationName !== undefined)) {
          hooks?.onPhotoUploaded?.(op.boardId, op.position, upload)
          const resolvedTitle = hooks?.resolveCellTitle?.(op.boardId, op.position) ?? ''
          try {
            const updatedCells = await api.updateBoardCells(op.boardId, [
              {
                position: op.position,
                title: resolvedTitle,
                completed: true,
                ...(op.note !== undefined ? { note: op.note } : {}),
                ...(op.locationName !== undefined ? { locationName: op.locationName } : {}),
              },
            ])
            const wasStillQueuedAfterMeta = removeById(op.id)
            persist()
            await safeRemoveFile(platform.media, op.localFilePath)
            if (wasStillQueuedAfterMeta) {
              hooks?.onBoardCellsUpdated?.(op.boardId, updatedCells)
            }
            return
          } catch (metaErr) {
            // Photo is already safely uploaded; downgrade remaining op so retries
            // only send note/location without re-uploading the local photo file.
            const idx = ops.findIndex((item) => item.id === op.id)
            if (idx !== -1) {
              ops[idx] = {
                kind: 'cell.update',
                id: op.id,
                boardId: op.boardId,
                position: op.position,
                patch: {
                  completed: true,
                  ...(op.note !== undefined ? { note: op.note } : {}),
                  ...(op.locationName !== undefined ? { locationName: op.locationName } : {}),
                },
                createdAt: op.createdAt,
                retries: op.retries,
              }
              persist()
            }
            await safeRemoveFile(platform.media, op.localFilePath)
            throw metaErr
          }
        }

        const wasStillQueued = removeById(op.id)
        persist()
        await safeRemoveFile(platform.media, op.localFilePath)
        if (wasStillQueued) {
          hooks?.onPhotoUploaded?.(op.boardId, op.position, upload)
        }
        return
      }
      case 'cell.unmark': {
        const updatedCells = await api.deleteCellPhoto(op.boardId, op.position)
        const wasStillQueued = removeById(op.id)
        persist()
        if (wasStillQueued) {
          hooks?.onBoardCellsUpdated?.(op.boardId, updatedCells)
        }
        return
      }
      case 'board.meta': {
        const updatedBoard = await api.updateBoard(op.boardId, op.patch)
        const wasStillQueued = removeById(op.id)
        persist()
        if (wasStillQueued) {
          hooks?.onBoardMetaUpdated?.(updatedBoard)
        }
        return
      }
      default: {
        const _exhaustive: never = op
        return _exhaustive
      }
    }
  }

  async function runFlush(api: V2SyncApi, hooks?: OutboxFlushHooks): Promise<FlushResult> {
    try {
      let online = await platform.network.isOnline()
      if (!online && retryOfflineCheck) {
        retryOfflineCheck = false
        online = await platform.network.isOnline()
      }
      if (!online) {
        return {
          processed: 0,
          failed: 0,
          remaining: ops.length,
          stoppedOnAuth: false,
          stoppedOnOffline: true,
        }
      }

      let processed = 0
      let failed = 0
      let stoppedOnAuth = false

      while (true) {
        const nextOp = ops.find((item) => item.retries < MAX_OUTBOX_RETRIES)
        if (!nextOp) break

        try {
          await executeOp(nextOp, api, hooks)
          processed += 1
        } catch (error) {
          const status = getErrorStatus(error)

          if (status === 401) {
            stoppedOnAuth = true
            break
          }

          if (status === 404 || status === 409) {
            const current = ops.find((item) => item.id === nextOp.id)
            removeById(nextOp.id)
            persist()
            if (current?.kind === 'cell.uploadPhoto') {
              await safeRemoveFile(platform.media, current.localFilePath)
            }
            failed += 1
            continue
          }

          // Non-retryable 4xx client errors (e.g. 400 validation/moderation, 403, 413, 422)
          // must not head-of-line block valid operations queued behind them.
          const isPermanentClientError =
            status !== undefined &&
            status >= 400 &&
            status < 500 &&
            status !== 408 &&
            status !== 429

          const current = ops.find((item) => item.id === nextOp.id)
          if (current) {
            current.retries = isPermanentClientError
              ? MAX_OUTBOX_RETRIES
              : current.retries + 1
            current.lastError = getErrorMessage(error)
            persist()
          }
          failed += 1
          if (isPermanentClientError) {
            continue
          }
          break
        }
      }

      return {
        processed,
        failed,
        remaining: ops.length,
        stoppedOnAuth,
        stoppedOnOffline: false,
      }
    } finally {
      inflightFlush = null
      retryOfflineCheck = false
    }
  }

  function flush(api: V2SyncApi, hooks?: OutboxFlushHooks): Promise<FlushResult> {
    if (inflightFlush !== null) {
      retryOfflineCheck = true
      return inflightFlush
    }
    retryOfflineCheck = false
    inflightFlush = runFlush(api, hooks)
    return inflightFlush
  }

  function retryFailed(): number {
    let resetCount = 0
    for (const op of ops) {
      if (op.retries > 0 || op.lastError !== undefined) {
        op.retries = 0
        delete op.lastError
        resetCount += 1
      }
    }
    if (resetCount > 0) {
      persist()
    }
    return resetCount
  }

  function clear(): void {
    ops = []
    platform.storage.remove(storageKey)
  }

  return {
    list: () => ops.map(cloneOp),
    pendingCount: () => ops.length,
    pendingLocalFiles: () => {
      const files = new Set<string>()
      for (const op of ops) {
        if (op.kind === 'cell.uploadPhoto') {
          files.add(op.localFilePath)
        }
      }
      return files
    },
    enqueueCellUpdate,
    enqueuePhotoUpload,
    enqueueCellUnmark,
    enqueueBoardMeta,
    flush,
    retryFailed,
    clear,
  }
}
