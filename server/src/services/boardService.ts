import type { Database } from 'better-sqlite3'
import { getDb } from '../db/database'
import { getStorage, validateStorageKey } from './storage'
import { extractStorageKey } from './mediaReferences'
import type { Board, BoardDetail, Cell } from '../../../shared/types'

export interface BoardRow {
  id: number
  user_id: number
  source_template_id?: number | null
  title: string
  grid_size: number
  theme: string
  is_active: number
  is_favorite: number
  published_template_id?: number | null
  completed_count?: number
  image_count?: number
  created_at: string
  updated_at: string
}

export interface CellRow {
  position: number
  title: string
  image_name: string
  illustration_path: string
  completed: number
  completed_at: string | null
  note: string
  location_name: string
}

export interface CreateBoardCellInput {
  position: number
  title: string
  illustrationPath?: string
  completed?: boolean
  completedAt?: string | null
  imageName?: string
  note?: string
  locationName?: string
}

export interface CreateBoardWithCellsOptions {
  userId: number
  title: string
  gridSize: number
  theme?: string
  isActive?: boolean
  deactivateExisting?: boolean
  sourceTemplateId?: number | null
  cells: CreateBoardCellInput[]
  onCreatedInTx?: (boardId: number, db: Database) => void
}

/**
 * Sanitize a client-supplied illustration storage key before persisting it.
 *
 * Only shareable namespaces (`illustrations/...` and `templates/...`) are allowed,
 * preventing a user from storing another user's private `photos/...` key or
 * path-traversal keys.
 */
export function sanitizeIllustrationKey(value: string): string {
  const key = extractStorageKey(value || '')
  if (!key) return ''
  try {
    validateStorageKey(key)
  } catch {
    return ''
  }
  if (key.startsWith('illustrations/') || key.startsWith('templates/')) {
    return key
  }
  return ''
}

export function getBoardCells(boardId: number, db: Database = getDb()): Cell[] {
  const storage = getStorage()
  const rows = db
    .prepare(
      'SELECT position, title, image_name, illustration_path, completed, completed_at, note, location_name FROM cells WHERE board_id = ? ORDER BY position',
    )
    .all(boardId) as CellRow[]

  return rows.map((c) => {
    const illustKey = extractStorageKey(c.illustration_path)

    return {
      position: c.position,
      title: c.title,
      imageName: c.image_name,
      imageUrl: c.image_name ? storage.getImageUrl(c.image_name) : undefined,
      illustrationPath: illustKey || undefined,
      illustrationUrl: illustKey ? storage.getImageUrl(illustKey) : undefined,
      completed: c.completed === 1,
      completedAt: c.completed_at || undefined,
      note: c.note || '',
      locationName: c.location_name || '',
    }
  })
}

export function boardRowToBoard(row: BoardRow): Board {
  const board: Board = {
    id: row.id,
    userId: row.user_id,
    sourceTemplateId: row.source_template_id ?? null,
    title: row.title,
    gridSize: row.grid_size,
    theme: row.theme,
    isActive: row.is_active === 1,
    isFavorite: row.is_favorite === 1,
    publishedTemplateId: row.published_template_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }

  if (row.completed_count !== undefined) {
    board.completedCount = row.completed_count
    board.totalCount = row.grid_size * row.grid_size
  }

  if (row.image_count !== undefined) {
    board.imageCount = row.image_count
  }

  return board
}

export function getBoardDetail(boardId: number, db: Database = getDb()): BoardDetail | null {
  const row = db.prepare('SELECT * FROM boards WHERE id = ?').get(boardId) as BoardRow | undefined
  if (!row) return null
  return {
    ...boardRowToBoard(row),
    cells: getBoardCells(boardId, db),
  }
}

export function createBoardWithCells(
  options: CreateBoardWithCellsOptions,
  db: Database = getDb(),
): number {
  const {
    userId,
    title,
    gridSize,
    theme = 'mono',
    isActive = true,
    deactivateExisting = isActive,
    sourceTemplateId = null,
    cells,
    onCreatedInTx,
  } = options

  const insertCell = db.prepare(`
    INSERT INTO cells (board_id, position, title, image_name, illustration_path, completed, completed_at, note, location_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const run = db.transaction(() => {
    if (deactivateExisting) {
      db.prepare('UPDATE boards SET is_active = 0 WHERE user_id = ?').run(userId)
    }

    const result = db
      .prepare(
        'INSERT INTO boards (user_id, source_template_id, title, grid_size, theme, is_active) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(userId, sourceTemplateId, title, gridSize, theme, isActive ? 1 : 0)

    const boardId = Number(result.lastInsertRowid)

    for (const cell of cells) {
      insertCell.run(
        boardId,
        cell.position,
        cell.title,
        cell.imageName ?? '',
        cell.illustrationPath ?? '',
        cell.completed ? 1 : 0,
        cell.completedAt ?? null,
        cell.note ?? '',
        cell.locationName ?? '',
      )
    }

    if (onCreatedInTx) {
      onCreatedInTx(boardId, db)
    }

    return boardId
  })

  return run()
}
