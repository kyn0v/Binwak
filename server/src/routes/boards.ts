import { Router, Request, Response } from 'express'
import path from 'path'
import crypto from 'crypto'
import { getDb } from '../db/database'
import { authMiddleware } from '../middleware/auth'
import { asyncRoute } from '../middleware/asyncRoute'
import { getStorage, validateStorageKey } from '../services/storage'
import { checkText } from '../services/moderation'
import { validateIdParam, isValidTheme } from '../middleware/validate'
import { isObject, parseCells } from '../utils/writeValidation'
import { deleteUnreferencedMedia } from '../services/mediaReferences'
import {
  boardRowToBoard,
  createBoardWithCells,
  getBoardCells,
  getBoardDetail,
  sanitizeIllustrationKey,
  type BoardRow,
} from '../services/boardService'
import {
  DEFAULT_WORDS,
  LOCATION_MAX_LEN,
  MAX_BOARDS_PER_USER,
  MAX_GRID_SIZE,
  MIN_GRID_SIZE,
  NOTE_MAX_LEN,
  TITLE_MAX_LEN,
} from '../../../shared/constants'
import type {
  Board,
  Cell,
  BoardDetail,
  CreateBoardRequest,
  UpdateBoardRequest,
  ApiResponse,
} from '../../../shared/types'

const router = Router()

// All board routes require auth
router.use(authMiddleware)

// :id param validation
router.param('id', (req, res, next) => validateIdParam(req, res, next))

// ---------- Validation helpers ----------

function validateGridSize(gridSize: unknown): string | null {
  if (gridSize === undefined) return null // optional
  if (typeof gridSize !== 'number' || !Number.isInteger(gridSize)) return '格子尺寸必须为整数'
  if (gridSize < MIN_GRID_SIZE || gridSize > MAX_GRID_SIZE) {
    return `格子尺寸必须在 ${MIN_GRID_SIZE}~${MAX_GRID_SIZE} 之间`
  }
  return null
}

function validateTitle(title: unknown): string | null {
  if (title === undefined) return null // optional
  if (typeof title !== 'string') return '标题必须为字符串'
  if (title.length === 0 || title.length > TITLE_MAX_LEN) {
    return `标题长度须在 1~${TITLE_MAX_LEN} 字符`
  }
  return null
}

function countCompletedCells(db: ReturnType<typeof getDb>, boardId: number): number {
  const row = db
    .prepare('SELECT COUNT(*) as cnt FROM cells WHERE board_id = ? AND completed = 1')
    .get(boardId) as { cnt: number }
  return row.cnt
}

interface ParsedCellUpdate {
  position: number
  title: string
  illustrationPath?: string
  completed?: boolean
  note?: string
  locationName?: string
  clearPhoto?: boolean
}

function parseCellUpdates(
  rawCells: unknown,
  gridSize: number,
): { ok: true; value: ParsedCellUpdate[] } | { ok: false; error: string } {
  const base = parseCells(rawCells, { gridSize, complete: false })
  if (!base.ok) return base

  const rawArray = rawCells as Record<string, unknown>[]
  const updates: ParsedCellUpdate[] = []

  for (let i = 0; i < base.value.length; i++) {
    const cell = base.value[i]
    const raw = rawArray[i]

    let note: string | undefined
    if (raw.note !== undefined) {
      if (typeof raw.note !== 'string') {
        return { ok: false, error: '笔记必须为字符串' }
      }
      const trimmed = raw.note.trim()
      if (trimmed.length > NOTE_MAX_LEN) {
        return { ok: false, error: `笔记不能超过 ${NOTE_MAX_LEN} 字符` }
      }
      note = trimmed
    }

    let locationName: string | undefined
    if (raw.locationName !== undefined) {
      if (typeof raw.locationName !== 'string') {
        return { ok: false, error: '地点名称必须为字符串' }
      }
      const trimmed = raw.locationName.trim()
      if (trimmed.length > LOCATION_MAX_LEN) {
        return { ok: false, error: `地点名称不能超过 ${LOCATION_MAX_LEN} 字符` }
      }
      locationName = trimmed
    }

    let clearPhoto: boolean | undefined
    if (raw.clearPhoto !== undefined) {
      if (typeof raw.clearPhoto !== 'boolean') {
        return { ok: false, error: 'clearPhoto 必须为布尔值' }
      }
      clearPhoto = raw.clearPhoto
    }

    updates.push({
      ...cell,
      note,
      locationName,
      clearPhoto,
    })
  }

  return { ok: true, value: updates }
}

// ---------- Routes ----------

/**
 * GET /api/boards
 */
router.get('/', (req: Request, res: Response): void => {
  const db = getDb()
  const rows = db
    .prepare(`
      SELECT b.*,
        COUNT(CASE WHEN c.completed = 1 THEN 1 END) as completed_count,
        COUNT(CASE WHEN c.image_name != '' THEN 1 END) as image_count
      FROM boards b
      LEFT JOIN cells c ON b.id = c.board_id
      WHERE b.user_id = ?
      GROUP BY b.id
      ORDER BY b.updated_at DESC
    `)
    .all(req.user!.userId) as BoardRow[]

  const boards: Board[] = rows.map((r) => boardRowToBoard(r))

  res.json({ success: true, data: boards } as ApiResponse<Board[]>)
})

/**
 * POST /api/boards
 */
router.post('/', (req: Request, res: Response): void => {
  const { title = 'Binwak', gridSize = 3, theme = 'mono' } = req.body as CreateBoardRequest
  const userId = req.user!.userId

  // Count limit
  const db = getDb()
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM boards WHERE user_id = ?').get(userId) as { cnt: number }
  if (countRow.cnt >= MAX_BOARDS_PER_USER) {
    res.status(400).json({ success: false, error: `最多创建 ${MAX_BOARDS_PER_USER} 个 Bingo 卡` } as ApiResponse)
    return
  }

  // Input validation
  const titleErr = validateTitle(title)
  if (titleErr) { res.status(400).json({ success: false, error: titleErr } as ApiResponse); return }
  const gsErr = validateGridSize(gridSize)
  if (gsErr) { res.status(400).json({ success: false, error: gsErr } as ApiResponse); return }
  if (!isValidTheme(theme)) { res.status(400).json({ success: false, error: '无效的主题' } as ApiResponse); return }

  const totalCells = gridSize * gridSize
  const initialCells = Array.from({ length: totalCells }, (_, i) => ({
    position: i,
    title: DEFAULT_WORDS[i] ?? '',
  }))

  let boardId: number
  try {
    boardId = createBoardWithCells(
      {
        userId,
        title,
        gridSize,
        theme,
        isActive: true,
        deactivateExisting: true,
        cells: initialCells,
      },
      db,
    )
  } catch (err: any) {
    if (err?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      res.status(401).json({ success: false, error: '用户不存在，请重新登录' } as ApiResponse)
      return
    }
    throw err
  }

  const detail = getBoardDetail(boardId, db)!
  res.status(201).json({ success: true, data: detail } as ApiResponse<BoardDetail>)
})

/**
 * GET /api/boards/:id
 */
router.get('/:id', (req: Request, res: Response): void => {
  const db = getDb()
  const board = db
    .prepare('SELECT * FROM boards WHERE id = ? AND user_id = ?')
    .get(parseInt(req.params.id as string), req.user!.userId) as BoardRow | undefined

  if (!board) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  const detail: BoardDetail = {
    ...boardRowToBoard(board),
    cells: getBoardCells(board.id, db),
  }

  res.json({ success: true, data: detail } as ApiResponse<BoardDetail>)
})

/**
 * POST /api/boards/:id/activate
 */
router.post('/:id/activate', (req: Request, res: Response): void => {
  const db = getDb()
  const boardId = parseInt(req.params.id as string)
  const userId = req.user!.userId

  const board = db
    .prepare('SELECT id FROM boards WHERE id = ? AND user_id = ?')
    .get(boardId, userId)

  if (!board) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  const switchBoard = db.transaction(() => {
    db.prepare('UPDATE boards SET is_active = 0 WHERE user_id = ?').run(userId)
    db.prepare('UPDATE boards SET is_active = 1 WHERE id = ?').run(boardId)
  })
  switchBoard()

  const detail = getBoardDetail(boardId, db)!
  res.json({ success: true, data: detail } as ApiResponse<BoardDetail>)
})

/**
 * PUT /api/boards/:id
 */
router.put('/:id', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const db = getDb()
  const boardId = parseInt(req.params.id as string)
  const userId = req.user!.userId
  const { title, gridSize, theme } = req.body as UpdateBoardRequest

  // Input validation
  const titleErr = validateTitle(title)
  if (titleErr) { res.status(400).json({ success: false, error: titleErr } as ApiResponse); return }
  const gsErr = validateGridSize(gridSize)
  if (gsErr) { res.status(400).json({ success: false, error: gsErr } as ApiResponse); return }
  if (theme !== undefined && !isValidTheme(theme)) { res.status(400).json({ success: false, error: '无效的主题' } as ApiResponse); return }

  // Verify board belongs to current user
  const existing = db
    .prepare('SELECT id, grid_size FROM boards WHERE id = ? AND user_id = ?')
    .get(boardId, userId) as { id: number; grid_size: number } | undefined

  if (!existing) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  // Build update statement dynamically
  const updates: string[] = []
  const values: unknown[] = []

  if (title !== undefined) {
    updates.push('title = ?')
    values.push(title)
  }
  if (theme !== undefined) {
    updates.push('theme = ?')
    values.push(theme)
  }
  if (gridSize !== undefined) {
    updates.push('grid_size = ?')
    values.push(gridSize)
  }

  const shouldResizeGrid = gridSize !== undefined && gridSize !== existing.grid_size
  const targetGridSize = gridSize ?? existing.grid_size
  const hasBoardFieldUpdates = updates.length > 0
  let imageNamesToDelete: string[] = []

  if (hasBoardFieldUpdates || shouldResizeGrid) {
    const applyBoardUpdates = db.transaction(() => {
      if (hasBoardFieldUpdates) {
        updates.push('updated_at = CURRENT_TIMESTAMP')
        values.push(boardId)
        db.prepare(`UPDATE boards SET ${updates.join(', ')} WHERE id = ?`).run(...values)
      }

      if (shouldResizeGrid) {
        const oldTotal = existing.grid_size * existing.grid_size
        const newTotal = targetGridSize * targetGridSize

        if (newTotal > oldTotal) {
          const insertCell = db.prepare('INSERT INTO cells (board_id, position) VALUES (?, ?)')
          for (let i = oldTotal; i < newTotal; i++) {
            insertCell.run(boardId, i)
          }
        } else if (newTotal < oldTotal) {
          const excessCells = db
            .prepare("SELECT image_name FROM cells WHERE board_id = ? AND position >= ? AND image_name != ''")
            .all(boardId, newTotal) as Array<{ image_name: string }>
          imageNamesToDelete = excessCells.map((cell) => cell.image_name)
          db.prepare('DELETE FROM cells WHERE board_id = ? AND position >= ?').run(boardId, newTotal)
        }
      }
    })

    applyBoardUpdates()
  }

  // Clean up files after DB commit to avoid partial state
  const storage = getStorage()
  for (const imageName of imageNamesToDelete) {
    try {
      validateStorageKey(imageName)
    } catch {
      continue
    }
    await deleteUnreferencedMedia(db, storage, imageName)
  }

  const detail = getBoardDetail(boardId, db)!
  res.json({ success: true, data: detail } as ApiResponse<BoardDetail>)
}))

/**
 * POST /api/boards/:id/reset
 * Reset board: clear completion state and images, keep titles
 */
router.post('/:id/reset', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const db = getDb()
  const boardId = parseInt(req.params.id as string)
  const userId = req.user!.userId

  const board = db
    .prepare('SELECT id FROM boards WHERE id = ? AND user_id = ?')
    .get(boardId, userId) as { id: number } | undefined

  if (!board) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  // Find images to delete
  const cellImages = db
    .prepare("SELECT image_name FROM cells WHERE board_id = ? AND image_name != ''")
    .all(boardId) as Array<{ image_name: string }>

  const reset = db.transaction(() => {
    db.prepare(
      "UPDATE cells SET completed = 0, image_name = '', completed_at = NULL WHERE board_id = ?",
    ).run(boardId)
    db.prepare('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(boardId)
  })
  reset()

  const storage = getStorage()
  for (const { image_name } of cellImages) {
    await deleteUnreferencedMedia(db, storage, image_name)
  }

  res.json({ success: true } as ApiResponse)
}))

/**
 * DELETE /api/boards/:id
 */
router.delete('/:id', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const db = getDb()
  const boardId = parseInt(req.params.id as string)
  const userId = req.user!.userId

  // Check board exists
  const board = db
    .prepare('SELECT id, is_active FROM boards WHERE id = ? AND user_id = ?')
    .get(boardId, userId) as { id: number; is_active: number } | undefined

  if (!board) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  // Cannot delete active board
  if (board.is_active === 1) {
    res.status(400).json({ success: false, error: '不能删除当前活跃Bingo卡，请先切换到其他Bingo卡' } as ApiResponse)
    return
  }

  // Clean up associated images via storage driver
  const cellImages = db
    .prepare("SELECT image_name FROM cells WHERE board_id = ? AND image_name != ''")
    .all(boardId) as Array<{ image_name: string }>

  db.prepare('DELETE FROM boards WHERE id = ?').run(boardId)

  const storage = getStorage()
  for (const { image_name } of cellImages) {
    await deleteUnreferencedMedia(db, storage, image_name)
  }

  res.json({ success: true } as ApiResponse)
}))

/**
 * POST /api/boards/:id/clone
 */
router.post('/:id/clone', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const db = getDb()
  const boardId = parseInt(req.params.id as string)
  const userId = req.user!.userId
  const { title } = req.body as { title?: string }

  // Count limit
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM boards WHERE user_id = ?').get(userId) as { cnt: number }
  if (countRow.cnt >= MAX_BOARDS_PER_USER) {
    res.status(400).json({ success: false, error: `最多创建 ${MAX_BOARDS_PER_USER} 个 Bingo 卡` } as ApiResponse)
    return
  }

  const source = db
    .prepare('SELECT * FROM boards WHERE id = ? AND user_id = ?')
    .get(boardId, userId) as BoardRow | undefined

  if (!source) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  // Clone title validation & safe truncation for default suffix
  if (title !== undefined) {
    const titleErr = validateTitle(title)
    if (titleErr) {
      res.status(400).json({ success: false, error: titleErr } as ApiResponse)
      return
    }
  }
  const suffix = '_1'
  const defaultCloneTitle = source.title.length + suffix.length <= TITLE_MAX_LEN
    ? `${source.title}${suffix}`
    : `${source.title.slice(0, TITLE_MAX_LEN - suffix.length)}${suffix}`
  const cloneTitle = title ?? defaultCloneTitle

  const doClone = db.transaction(() => {
    // Create new board (inactive)
    const result = db
      .prepare('INSERT INTO boards (user_id, source_template_id, title, grid_size, theme, is_active) VALUES (?, ?, ?, ?, ?, 0)')
      .run(userId, source.source_template_id ?? null, cloneTitle, source.grid_size, source.theme)

    const newBoardId = Number(result.lastInsertRowid)

    // Read source cells inside transaction for consistent snapshot
    const sourceCells = db
      .prepare(
        'SELECT position, title, image_name, illustration_path, completed, completed_at, note, location_name FROM cells WHERE board_id = ? ORDER BY position',
      )
      .all(boardId) as Array<{
      position: number
      title: string
      image_name: string
      illustration_path: string
      completed: number
      completed_at: string | null
      note: string
      location_name: string
    }>

    const insertCell = db.prepare(
      'INSERT INTO cells (board_id, position, title, image_name, illustration_path, completed, completed_at, note, location_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    // Pin captured photos and illustrations before any awaited copy. An interrupted
    // clone remains a complete board, with same-owner photo references if needed.
    const clonedCells = sourceCells.map((cell) => {
      const inserted = insertCell.run(
        newBoardId,
        cell.position,
        cell.title,
        cell.image_name,
        cell.illustration_path,
        cell.completed,
        cell.completed_at,
        cell.note,
        cell.location_name,
      )
      return { ...cell, id: Number(inserted.lastInsertRowid) }
    })

    return { newBoardId, clonedCells }
  })

  let newBoardId: number | undefined
  const copiedImageNames: string[] = []
  try {
    const cloneResult = doClone()
    newBoardId = cloneResult.newBoardId

    const storage = getStorage()
    const updatePhoto = db.prepare('UPDATE cells SET image_name = ? WHERE id = ? AND image_name = ?')
    for (const cell of cloneResult.clonedCells) {
      if (!cell.image_name) continue
      let newImageName = ''
      try {
        validateStorageKey(cell.image_name)
        const ext = path.extname(cell.image_name)
        newImageName = `photos/u${userId}/b${newBoardId}/${crypto.randomBytes(16).toString('hex')}${ext}`
        await storage.copy(cell.image_name, newImageName)
        copiedImageNames.push(newImageName)
      } catch {
        newImageName = ''
      }
      // A concurrent reset, resize or upload on the new board wins over this copy.
      const updated = updatePhoto.run(newImageName, cell.id, cell.image_name)
      if (!updated.changes && newImageName) {
        await deleteUnreferencedMedia(db, storage, newImageName)
      }
    }
  } catch (err: any) {
    if (newBoardId !== undefined) {
      db.prepare('DELETE FROM boards WHERE id = ?').run(newBoardId)
    }
    const storage = getStorage()
    for (const imageName of copiedImageNames) {
      await deleteUnreferencedMedia(db, storage, imageName)
    }
    if (err?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      res.status(401).json({ success: false, error: '用户不存在，请重新登录' } as ApiResponse)
      return
    }
    throw err
  }

  const board = db.prepare('SELECT * FROM boards WHERE id = ?').get(newBoardId) as BoardRow | undefined
  if (!board) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }
  const detail: BoardDetail = {
    ...boardRowToBoard(board),
    completedCount: countCompletedCells(db, newBoardId),
    totalCount: source.grid_size * source.grid_size,
    cells: getBoardCells(newBoardId, db),
  }

  res.status(201).json({ success: true, data: detail } as ApiResponse<BoardDetail>)
}))

/**
 * PATCH /api/boards/:id/publish
 */
router.patch('/:id/publish', (req: Request, res: Response): void => {
  const db = getDb()
  const boardId = parseInt(req.params.id as string)
  const userId = req.user!.userId
  const { publishedTemplateId } = req.body as { publishedTemplateId: unknown }

  const board = db
    .prepare('SELECT id FROM boards WHERE id = ? AND user_id = ?')
    .get(boardId, userId)

  if (!board) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  let targetTemplateId: number | null = null
  if (publishedTemplateId !== null && publishedTemplateId !== undefined) {
    if (
      typeof publishedTemplateId !== 'number' ||
      !Number.isInteger(publishedTemplateId) ||
      publishedTemplateId <= 0
    ) {
      res.status(400).json({ success: false, error: '无效的模板 ID' } as ApiResponse)
      return
    }

    const tpl = db
      .prepare("SELECT id FROM templates WHERE id = ? AND user_id = ? AND status != 'deleted'")
      .get(publishedTemplateId, userId) as { id: number } | undefined
    if (!tpl) {
      res.status(400).json({ success: false, error: '模板不存在或无权关联' } as ApiResponse)
      return
    }
    targetTemplateId = tpl.id
  }

  db.prepare('UPDATE boards SET published_template_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(targetTemplateId, boardId)

  res.json({ success: true } as ApiResponse)
})

/**
 * PUT /api/boards/:id/cells
 */
router.put('/:id/cells', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const db = getDb()
  const boardId = parseInt(req.params.id as string)
  const userId = req.user!.userId
  if (!isObject(req.body)) {
    res.status(400).json({ success: false, error: '请求必须为对象' } as ApiResponse)
    return
  }

  const board = db
    .prepare('SELECT id, grid_size FROM boards WHERE id = ? AND user_id = ?')
    .get(boardId, userId) as { id: number; grid_size: number } | undefined

  if (!board) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  const parsed = parseCellUpdates(req.body.cells, board.grid_size)
  if (!parsed.ok) {
    res.status(400).json({ success: false, error: parsed.error } as ApiResponse)
    return
  }
  const cells = parsed.value

  const textsToCheck = cells
    .flatMap((c) => [c.title, c.note ?? '', c.locationName ?? ''])
    .filter((t) => t.trim().length > 0)
    .join('\n')
  if (textsToCheck.trim()) {
    const modResult = await checkText(req.user!.openid, textsToCheck, 2)
    if (!modResult.pass) {
      if (modResult.error) {
        res.status(503).json({ success: false, error: '内容审核服务暂不可用，请稍后重试' } as ApiResponse)
        return
      }
      res.status(400).json({ success: false, error: '内容含违规信息，请修改后重试' } as ApiResponse)
      return
    }
  }

  const selectCell = db.prepare(
    'SELECT title, image_name, illustration_path, completed, completed_at, note, location_name FROM cells WHERE board_id = ? AND position = ?',
  )
  const updateClearPhotoStmt = db.prepare(
    "UPDATE cells SET title = ?, illustration_path = ?, image_name = '', completed = 0, completed_at = NULL, note = ?, location_name = ? WHERE board_id = ? AND position = ?",
  )
  const updateCompleteStmt = db.prepare(
    'UPDATE cells SET title = ?, illustration_path = ?, completed = 1, completed_at = CASE WHEN completed = 1 AND completed_at IS NOT NULL THEN completed_at ELSE CURRENT_TIMESTAMP END, note = ?, location_name = ? WHERE board_id = ? AND position = ?',
  )
  const updateUncompleteStmt = db.prepare(
    'UPDATE cells SET title = ?, illustration_path = ?, completed = 0, completed_at = NULL, note = ?, location_name = ? WHERE board_id = ? AND position = ?',
  )

  const imagesToDelete: string[] = []
  const updateAll = db.transaction((): 200 | 404 | 409 => {
    const currentBoard = db
      .prepare('SELECT grid_size FROM boards WHERE id = ? AND user_id = ?')
      .get(boardId, userId) as { grid_size: number } | undefined
    if (!currentBoard) return 404
    if (cells.some((cell) => cell.position >= currentBoard.grid_size * currentBoard.grid_size)) return 409

    for (const cell of cells) {
      const existing = selectCell.get(boardId, cell.position) as
        | {
          title: string
          image_name: string
          illustration_path: string
          completed: number
          completed_at: string | null
          note: string
          location_name: string
        }
        | undefined

      let illustPath: string
      if (cell.illustrationPath !== undefined) {
        illustPath = sanitizeIllustrationKey(cell.illustrationPath || '')
      } else {
        illustPath = existing && existing.title === cell.title ? existing.illustration_path || '' : ''
      }

      const nextNote = cell.note !== undefined ? cell.note : (existing?.note ?? '')
      const nextLocation = cell.locationName !== undefined ? cell.locationName : (existing?.location_name ?? '')

      if (cell.clearPhoto) {
        if (existing?.image_name) {
          imagesToDelete.push(existing.image_name)
        }
        updateClearPhotoStmt.run(cell.title, illustPath, nextNote, nextLocation, boardId, cell.position)
      } else {
        const nextCompleted = cell.completed !== undefined ? (cell.completed ? 1 : 0) : (existing?.completed ?? 0)
        if (nextCompleted === 1) {
          updateCompleteStmt.run(cell.title, illustPath, nextNote, nextLocation, boardId, cell.position)
        } else {
          updateUncompleteStmt.run(cell.title, illustPath, nextNote, nextLocation, boardId, cell.position)
        }
      }
    }
    db.prepare('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(boardId)
    return 200
  })

  const status = updateAll()
  if (status !== 200) {
    const error = status === 404 ? 'Bingo卡不存在' : 'Bingo卡尺寸已变更，请刷新后重试'
    res.status(status).json({ success: false, error } as ApiResponse)
    return
  }

  if (imagesToDelete.length > 0) {
    const storage = getStorage()
    for (const imageName of imagesToDelete) {
      await deleteUnreferencedMedia(db, storage, imageName)
    }
  }

  const updatedCells = getBoardCells(boardId, db)
  res.json({ success: true, data: updatedCells } as ApiResponse<Cell[]>)
}))

/**
 * DELETE /api/boards/:id/cells/:position/photo
 */
router.delete('/:id/cells/:position/photo', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const db = getDb()
  const boardId = parseInt(req.params.id as string)
  const userId = req.user!.userId
  const rawPosition = String(req.params.position ?? '')

  if (!/^\d+$/.test(rawPosition)) {
    res.status(400).json({ success: false, error: '无效的格子位置' } as ApiResponse)
    return
  }
  const position = Number(rawPosition)

  const board = db
    .prepare('SELECT id, grid_size FROM boards WHERE id = ? AND user_id = ?')
    .get(boardId, userId) as { id: number; grid_size: number } | undefined

  if (!board) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  const maxPos = board.grid_size * board.grid_size
  if (!Number.isSafeInteger(position) || position < 0 || position >= maxPos) {
    res.status(400).json({ success: false, error: `格子位置必须在 0~${maxPos - 1} 之间` } as ApiResponse)
    return
  }

  const clearCellPhoto = db.transaction((): { outcome: 'ok'; oldImage: string } | { outcome: 'not_found' } | { outcome: 'out_of_bounds'; maxPos: number } => {
    const currentBoard = db
      .prepare('SELECT grid_size FROM boards WHERE id = ? AND user_id = ?')
      .get(boardId, userId) as { grid_size: number } | undefined
    if (!currentBoard) return { outcome: 'not_found' }

    const currentMax = currentBoard.grid_size * currentBoard.grid_size
    if (position >= currentMax) return { outcome: 'out_of_bounds', maxPos: currentMax }

    const cell = db
      .prepare('SELECT image_name FROM cells WHERE board_id = ? AND position = ?')
      .get(boardId, position) as { image_name: string } | undefined

    const oldImage = cell?.image_name || ''
    db.prepare(
      "UPDATE cells SET image_name = '', completed = 0, completed_at = NULL WHERE board_id = ? AND position = ?",
    ).run(boardId, position)
    db.prepare('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(boardId)

    return { outcome: 'ok', oldImage }
  })

  const result = clearCellPhoto()
  if (result.outcome === 'not_found') {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }
  if (result.outcome === 'out_of_bounds') {
    res.status(400).json({ success: false, error: `格子位置必须在 0~${result.maxPos - 1} 之间` } as ApiResponse)
    return
  }

  if (result.oldImage) {
    await deleteUnreferencedMedia(db, getStorage(), result.oldImage)
  }

  res.json({ success: true, data: { cells: getBoardCells(boardId, db) } } as ApiResponse<{ cells: Cell[] }>)
}))

/**
 * PATCH /api/boards/:id/favorite
 */
router.patch('/:id/favorite', (req: Request, res: Response): void => {
  const db = getDb()
  const boardId = Number(req.params.id)
  const userId = req.user!.userId

  const board = db
    .prepare('SELECT id, is_favorite FROM boards WHERE id = ? AND user_id = ?')
    .get(boardId, userId) as { id: number; is_favorite: number } | undefined

  if (!board) {
    res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
    return
  }

  const newVal = board.is_favorite === 1 ? 0 : 1
  db.prepare('UPDATE boards SET is_favorite = ? WHERE id = ?').run(newVal, boardId)

  res.json({ success: true, data: { isFavorite: newVal === 1 } } as ApiResponse<{ isFavorite: boolean }>)
})

export default router
