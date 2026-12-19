import type {
  Board,
  BoardDetail,
  Cell,
  UpdateBoardRequest,
  UpdateCellsRequest,
  UploadResponse,
} from '../../../shared/types'

export interface CachedCell {
  position: number
  title: string
  illustrationPath: string
  illustrationUrl?: string
  imageName: string
  imageUrl?: string
  localPhotoPath?: string
  completed: boolean
  completedAt?: string
  note: string
  locationName: string
  pendingUpload?: boolean
}

export interface CachedBoard {
  id: number
  sourceTemplateId: number | null
  title: string
  gridSize: number
  theme: string
  isFavorite: boolean
  createdAt: string
  updatedAt: string
  cells: CachedCell[]
}

export interface AccountReadCache {
  version: 2
  activeBoardId: number | null
  boards: Record<string, CachedBoard>
  updatedAt: string
}

export interface CellUpdatePatch {
  title?: string
  illustrationPath?: string
  completed?: boolean
  note?: string
  locationName?: string
}

export interface BoardMetaPatch {
  title?: string
  theme?: string
}

export interface CellUpdateOp {
  kind: 'cell.update'
  id: string
  boardId: number
  position: number
  patch: CellUpdatePatch
  createdAt: number
  retries: number
  lastError?: string
}

export interface CellUploadPhotoOp {
  kind: 'cell.uploadPhoto'
  id: string
  boardId: number
  position: number
  localFilePath: string
  note?: string
  locationName?: string
  createdAt: number
  retries: number
  lastError?: string
}

export interface CellUnmarkOp {
  kind: 'cell.unmark'
  id: string
  boardId: number
  position: number
  createdAt: number
  retries: number
  lastError?: string
}

export interface BoardMetaOp {
  kind: 'board.meta'
  id: string
  boardId: number
  patch: BoardMetaPatch
  createdAt: number
  retries: number
  lastError?: string
}

export type OutboxOp = CellUpdateOp | CellUploadPhotoOp | CellUnmarkOp | BoardMetaOp

export type OutboxEnqueueResult =
  | { ok: true; op?: OutboxOp; coalesced?: boolean }
  | { ok: false; reason: 'queue_full' | 'no_active_board' | 'cell_not_found' }

export interface V2SyncApi {
  listBoards(): Promise<Board[]>
  getBoard(boardId: number): Promise<BoardDetail>
  updateBoard(boardId: number, req: UpdateBoardRequest): Promise<Board>
  updateBoardCells(boardId: number, cells: UpdateCellsRequest['cells']): Promise<Cell[]>
  deleteCellPhoto(boardId: number, position: number): Promise<Cell[]>
  uploadCellPhoto(filePath: string, boardId: number, position: number): Promise<UploadResponse>
}

export interface FlushResult {
  processed: number
  failed: number
  remaining: number
  stoppedOnAuth: boolean
  stoppedOnOffline: boolean
}

export interface OutboxFlushHooks {
  onBoardCellsUpdated?: (boardId: number, cells: Cell[]) => void
  onBoardMetaUpdated?: (board: Board) => void
  onPhotoUploaded?: (boardId: number, position: number, upload: UploadResponse) => void
  resolveCellTitle?: (boardId: number, position: number) => string | undefined
}

export interface ReconcileResult {
  cache: AccountReadCache
  prunedBoardIds: number[]
  removedOrphanFiles: string[]
}
