/**
 * Template marketplace & P2P share snapshot API routes
 */
import crypto from 'crypto'
import { Router, Request, Response } from 'express'
import { config } from '../config'
import { getDb, SYSTEM_ADMIN_DISPLAY_NAME } from '../db/database'
import { asyncRoute } from '../middleware/asyncRoute'
import { authMiddleware, optionalAuth, AuthRequest } from '../middleware/auth'
import { getStorage } from '../services/storage'
import { validateIdParam, isValidCategory, escapeLikePattern } from '../middleware/validate'
import { parseTemplateCreate } from '../utils/writeValidation'
import { checkText } from '../services/moderation'
import {
  createBoardWithCells,
  getBoardDetail,
  sanitizeIllustrationKey,
} from '../services/boardService'
import { MAX_BOARDS_PER_USER, TITLE_MAX_LEN } from '../../../shared/constants'
import type {
  Template,
  TemplateListItem,
  TemplateCategory,
  TemplateVisibility,
} from '../../../shared/types'

const router = Router()

// :id param validation
router.param('id', (req, res, next) => validateIdParam(req, res, next))

// ── Validation constants ──
const DAILY_PUBLISH_LIMIT = 3
const MAX_TEMPLATES_PER_USER = 30
const VALID_VISIBILITIES = new Set<TemplateVisibility>(['unlisted', 'public'])

function isValidVisibility(value: unknown): value is TemplateVisibility {
  return typeof value === 'string' && VALID_VISIBILITIES.has(value as TemplateVisibility)
}

function requirePlazaEnabled(res: Response): boolean {
  if (!config.features.enablePlaza) {
    res.status(403).json({ success: false, error: '模板广场暂未开放' })
    return false
  }
  return true
}

function hasValidShareToken(expected: string | null | undefined, provided: unknown): boolean {
  if (!expected || typeof provided !== 'string' || !provided) return false
  const expectedBuf = Buffer.from(expected, 'utf8')
  const providedBuf = Buffer.from(provided, 'utf8')
  if (expectedBuf.length !== providedBuf.length) return false
  return crypto.timingSafeEqual(expectedBuf, providedBuf)
}

function checkTemplateAccess(
  row: { user_id: number; visibility: TemplateVisibility; share_token?: string | null },
  currentUserId: number | undefined,
  providedToken: unknown,
): 'ok' | 'not_found' | 'plaza_disabled' {
  if (row.visibility === 'unlisted') {
    if (currentUserId !== undefined && currentUserId === row.user_id) {
      return 'ok'
    }
    return hasValidShareToken(row.share_token, providedToken) ? 'ok' : 'not_found'
  }
  if (!config.features.enablePlaza && currentUserId !== row.user_id) {
    return 'plaza_disabled'
  }
  return 'ok'
}

// ── Helper: read cells from template_cells table ──
function getTemplateCells(
  db: ReturnType<typeof getDb>,
  templateId: number,
): Array<{ position: number; title: string; image_path: string }> {
  return db
    .prepare('SELECT position, title, image_path FROM template_cells WHERE template_id = ? ORDER BY position')
    .all(templateId) as Array<{ position: number; title: string; image_path: string }>
}

// ── Helper: batch fetch preview cells ──
function getPreviewCellsBatch(db: ReturnType<typeof getDb>, templateIds: number[]): Map<number, string[]> {
  const result = new Map<number, string[]>()
  if (templateIds.length === 0) return result

  const placeholders = templateIds.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT template_id, position, title FROM template_cells WHERE template_id IN (${placeholders}) AND position < 9 ORDER BY template_id, position`,
    )
    .all(...templateIds) as Array<{ template_id: number; position: number; title: string }>

  const grouped = new Map<number, string[]>()
  for (const r of rows) {
    if (!grouped.has(r.template_id)) grouped.set(r.template_id, [])
    grouped.get(r.template_id)!.push(r.title)
  }

  for (const id of templateIds) {
    result.set(id, grouped.get(id) ?? [])
  }

  return result
}

// ── Helper: write template_cells ──
function saveTemplateCells(
  db: ReturnType<typeof getDb>,
  templateId: number,
  cells: Array<{ position: number; title: string; image_path?: string }>,
) {
  const insertCell = db.prepare(
    'INSERT INTO template_cells (template_id, position, title, image_path) VALUES (?, ?, ?, ?)',
  )
  for (const cell of cells) {
    insertCell.run(templateId, cell.position, cell.title || '', cell.image_path || '')
  }
}

// ── Helper: check if user has favorited ──
function getUserFavoriteSet(
  db: ReturnType<typeof getDb>,
  userId: number | undefined,
  templateIds: number[],
): Set<number> {
  if (!userId || templateIds.length === 0) return new Set()
  const placeholders = templateIds.map(() => '?').join(',')
  const rows = db
    .prepare(`SELECT template_id FROM template_favorites WHERE user_id = ? AND template_id IN (${placeholders})`)
    .all(userId, ...templateIds) as Array<{ template_id: number }>
  return new Set(rows.map((r) => r.template_id))
}

// ── Helper: get author nickname map ──
function getAuthorNames(db: ReturnType<typeof getDb>, userIds: number[]): Map<number, string> {
  const map = new Map<number, string>()
  if (userIds.length === 0) return map
  const unique = [...new Set(userIds)]
  const placeholders = unique.map(() => '?').join(',')
  const rows = db
    .prepare(`SELECT id, nickname, kind FROM users WHERE id IN (${placeholders})`)
    .all(...unique) as Array<{ id: number; nickname: string | null; kind: string }>
  for (const r of rows) {
    map.set(r.id, r.kind === 'system' ? SYSTEM_ADMIN_DISPLAY_NAME : (r.nickname || '匿名用户'))
  }
  return map
}

// ── GET /api/templates/publish-quota ──
router.get('/publish-quota', authMiddleware, (req: AuthRequest, res: Response) => {
  if (!requirePlazaEnabled(res)) return
  const db = getDb()
  const userId = req.user!.userId

  const todayCount = db
    .prepare(
      "SELECT COUNT(*) as cnt FROM templates WHERE user_id = ? AND status = 'active' AND created_at >= date('now', 'start of day')",
    )
    .get(userId) as { cnt: number }

  const totalCount = db
    .prepare("SELECT COUNT(*) as cnt FROM templates WHERE user_id = ? AND status = 'active'")
    .get(userId) as { cnt: number }

  res.json({
    success: true,
    data: {
      dailyLimit: DAILY_PUBLISH_LIMIT,
      dailyUsed: todayCount.cnt,
      dailyRemaining: Math.max(0, DAILY_PUBLISH_LIMIT - todayCount.cnt),
      totalLimit: MAX_TEMPLATES_PER_USER,
      totalUsed: totalCount.cnt,
    },
  })
})

// ── GET /api/templates/mine - current user's templates ──
router.get('/mine', authMiddleware, (req: AuthRequest, res: Response) => {
  if (!requirePlazaEnabled(res)) return
  const db = getDb()
  const userId = req.user!.userId

  const rows = db
    .prepare(`
      SELECT id, title, description, grid_size, category, visibility, is_pinned,
             favorite_count, use_count, created_at
      FROM templates
      WHERE user_id = ? AND status = 'active'
      ORDER BY created_at DESC
    `)
    .all(userId) as Array<{
    id: number
    title: string
    description: string
    grid_size: number
    category: TemplateCategory | null
    visibility: TemplateVisibility
    is_pinned: number
    favorite_count: number
    use_count: number
    created_at: string
  }>

  const templateIds = rows.map((r) => r.id)
  const previewMap = getPreviewCellsBatch(db, templateIds)
  const authorNames = getAuthorNames(db, [userId])
  const favoriteSet = getUserFavoriteSet(db, userId, templateIds)

  const templates: TemplateListItem[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description || undefined,
    gridSize: row.grid_size,
    category: row.category || undefined,
    visibility: row.visibility,
    isPinned: !!row.is_pinned,
    favoriteCount: row.favorite_count,
    isFavorite: favoriteSet.has(row.id),
    authorName: authorNames.get(userId) || '匿名用户',
    useCount: row.use_count,
    previewCells: previewMap.get(row.id) || [],
    createdAt: row.created_at,
  }))

  res.json({ success: true, data: { templates, total: templates.length } })
})

// ── GET /api/templates - public plaza list ──
router.get('/', optionalAuth, (req: Request, res: Response) => {
  if (!requirePlazaEnabled(res)) return
  const db = getDb()
  const currentUserId = (req as AuthRequest).user?.userId

  const category = req.query.category as TemplateCategory | undefined
  const keyword = req.query.keyword as string | undefined
  const sort = (req.query.sort as string) || 'newest'
  const page = Math.max(1, parseInt(req.query.page as string) || 1)
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit as string) || 20))
  const offset = (page - 1) * limit

  // Build WHERE clause (only public & active templates appear in Plaza)
  const conditions: string[] = ["t.status = 'active'", "t.visibility = 'public'"]
  const params: unknown[] = []

  if (category) {
    conditions.push('t.category = ?')
    params.push(category)
  }

  const favoriteOnly = req.query.favorite === 'true'
  if (favoriteOnly && currentUserId) {
    conditions.push('EXISTS (SELECT 1 FROM template_favorites tf WHERE tf.template_id = t.id AND tf.user_id = ?)')
    params.push(currentUserId)
  }

  if (keyword && keyword.trim()) {
    conditions.push("t.title LIKE ? ESCAPE '\\'")
    params.push(`%${escapeLikePattern(keyword.trim())}%`)
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`

  // Sort
  let orderBy: string
  if (sort === 'popular') {
    orderBy = 't.is_pinned DESC, t.use_count DESC, t.created_at DESC, t.id DESC'
  } else if (sort === 'recommend') {
    // Recommend: pinned first, then by favorites, uses, time
    orderBy = 't.is_pinned DESC, t.favorite_count DESC, t.use_count DESC, t.created_at DESC, t.id DESC'
  } else {
    // newest (default)
    orderBy = 't.created_at DESC, t.id DESC'
  }

  // Count total
  const countSql = `SELECT COUNT(*) as total FROM templates t ${whereClause}`
  const { total } = db.prepare(countSql).get(...params) as { total: number }

  // Fetch list
  const listSql = `
    SELECT t.id, t.user_id, t.title, t.description, t.grid_size, t.category, t.visibility,
           t.is_pinned, t.favorite_count, t.use_count, t.created_at
    FROM templates t
    ${whereClause}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `
  const rows = db.prepare(listSql).all(...params, limit, offset) as Array<{
    id: number
    user_id: number
    title: string
    description: string
    grid_size: number
    category: TemplateCategory | null
    visibility: TemplateVisibility
    is_pinned: number
    favorite_count: number
    use_count: number
    created_at: string
  }>

  // Batch fetch liked set and author names
  const templateIds = rows.map((r) => r.id)
  const userIds = rows.map((r) => r.user_id)
  const favoriteSet = getUserFavoriteSet(db, currentUserId, templateIds)
  const authorNames = getAuthorNames(db, userIds)
  const previewMap = getPreviewCellsBatch(db, templateIds)

  const templates: TemplateListItem[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description || undefined,
    gridSize: row.grid_size,
    category: row.category || undefined,
    visibility: row.visibility,
    isPinned: !!row.is_pinned,
    favoriteCount: row.favorite_count,
    isFavorite: favoriteSet.has(row.id),
    authorName: authorNames.get(row.user_id) || '匿名用户',
    useCount: row.use_count,
    previewCells: previewMap.get(row.id) || [],
    createdAt: row.created_at,
  }))

  res.json({ success: true, data: { templates, total, page, limit } })
})

// ── GET /api/templates/:id - template detail (public & unlisted when active) ──
router.get('/:id', optionalAuth, (req: Request, res: Response) => {
  const db = getDb()
  const currentUserId = (req as AuthRequest).user?.userId
  const templateId = parseInt(req.params.id as string)

  const row = db
    .prepare("SELECT * FROM templates WHERE id = ? AND status = 'active'")
    .get(templateId) as any

  if (!row) {
    res.status(404).json({ success: false, error: '模板不存在' })
    return
  }

  const access = checkTemplateAccess(row, currentUserId, req.query.token)
  if (access === 'not_found') {
    res.status(404).json({ success: false, error: '模板不存在' })
    return
  }
  if (access === 'plaza_disabled') {
    res.status(403).json({ success: false, error: '模板广场暂未开放' })
    return
  }

  const favoriteSet = getUserFavoriteSet(db, currentUserId, [templateId])
  const authorNames = getAuthorNames(db, [row.user_id])
  const rawCells = getTemplateCells(db, templateId)
  const storage = getStorage()
  const cells = rawCells.map((c) => ({
    position: c.position,
    title: c.title,
    illustrationPath: c.image_path || undefined,
    imageUrl: c.image_path ? storage.getImageUrl(c.image_path) : undefined,
  }))

  const template: Template = {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description || undefined,
    gridSize: row.grid_size,
    cells,
    category: row.category || undefined,
    visibility: row.visibility,
    shareToken: row.visibility === 'unlisted' ? (row.share_token || undefined) : undefined,
    isPinned: !!row.is_pinned,
    favoriteCount: row.favorite_count,
    isFavorite: favoriteSet.has(row.id),
    authorName: authorNames.get(row.user_id) || '匿名用户',
    useCount: row.use_count,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }

  res.json({ success: true, data: template })
})

// ── POST /api/templates - create template (auth required) ──
router.post('/', authMiddleware, asyncRoute(async (req: AuthRequest, res: Response) => {
  const parsed = parseTemplateCreate(req.body)
  if (!parsed.ok) {
    res.status(400).json({ success: false, error: parsed.error })
    return
  }

  // Validate visibility strictly against 'unlisted' | 'public' (default 'public')
  const rawVisibility = (req.body as Record<string, unknown>).visibility
  let visibility: TemplateVisibility = 'public'
  if (rawVisibility !== undefined) {
    if (!isValidVisibility(rawVisibility)) {
      res.status(400).json({ success: false, error: 'visibility 必须为 unlisted 或 public' })
      return
    }
    visibility = rawVisibility
  }

  if (visibility === 'public' && !requirePlazaEnabled(res)) return

  const { title, description, gridSize, cells, category } = parsed.value

  // Validate optional UGC cells[i].illustrationPath storage keys
  const sanitizedCells: Array<{ position: number; title: string; image_path: string }> = []
  for (const cell of cells) {
    let imagePath = ''
    if (cell.illustrationPath !== undefined && cell.illustrationPath.trim() !== '') {
      const sanitized = sanitizeIllustrationKey(cell.illustrationPath)
      if (!sanitized) {
        res.status(400).json({ success: false, error: '插画路径不合法' })
        return
      }
      imagePath = sanitized
    }
    sanitizedCells.push({
      position: cell.position,
      title: cell.title,
      image_path: imagePath,
    })
  }

  const db = getDb()
  const userId = req.user!.userId

  // Total limit
  const countRow = db
    .prepare("SELECT COUNT(*) as cnt FROM templates WHERE user_id = ? AND status = 'active'")
    .get(userId) as { cnt: number }
  if (countRow.cnt >= MAX_TEMPLATES_PER_USER) {
    res.status(400).json({ success: false, error: `最多发布 ${MAX_TEMPLATES_PER_USER} 个模板` })
    return
  }

  // Daily publish limit (skip in test environment)
  if (process.env.NODE_ENV !== 'test') {
    const todayCount = db
      .prepare(
        "SELECT COUNT(*) as cnt FROM templates WHERE user_id = ? AND status = 'active' AND created_at >= date('now', 'start of day')",
      )
      .get(userId) as { cnt: number }
    if (todayCount.cnt >= DAILY_PUBLISH_LIMIT) {
      res.status(400).json({ success: false, error: `每天最多发布 ${DAILY_PUBLISH_LIMIT} 个模板，明天再来吧` })
      return
    }
  }

  // category whitelist
  const safeCategory = category && isValidCategory(category) ? category : 'other'

  // ── Content moderation ──
  const cellTitles = cells.map((c) => c.title || '').filter(Boolean)
  const textToCheck = [title.trim(), description || '', ...cellTitles].filter(Boolean).join('\n')
  const modResult = await checkText(req.user!.openid, textToCheck, 3)
  if (!modResult.pass) {
    if (modResult.error) {
      res.status(503).json({ success: false, error: '内容审核服务暂不可用，请稍后重试' })
      return
    }
    res.status(400).json({ success: false, error: '内容含违规信息，请修改后重试' })
    return
  }

  const shareToken = visibility === 'unlisted' ? crypto.randomBytes(16).toString('hex') : null

  let templateId: number
  try {
    const createTemplate = db.transaction(() => {
      const result = db
        .prepare(`
          INSERT INTO templates (user_id, title, description, grid_size, category, visibility, share_token)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(userId, title.trim(), description || '', gridSize, safeCategory, visibility, shareToken)

      const id = Number(result.lastInsertRowid)
      saveTemplateCells(db, id, sanitizedCells)
      return id
    })
    templateId = createTemplate()
  } catch (err: any) {
    if (err?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      res.status(401).json({ success: false, error: '用户不存在，请重新登录' })
      return
    }
    throw err
  }

  // Fetch and return
  const row = db.prepare('SELECT * FROM templates WHERE id = ?').get(templateId) as any
  const savedCells = getTemplateCells(db, templateId)
  const storage = getStorage()
  const authorNames = getAuthorNames(db, [userId])

  const template: Template = {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description || undefined,
    gridSize: row.grid_size,
    cells: savedCells.map((c) => ({
      position: c.position,
      title: c.title,
      illustrationPath: c.image_path || undefined,
      imageUrl: c.image_path ? storage.getImageUrl(c.image_path) : undefined,
    })),
    category: row.category || undefined,
    visibility: row.visibility,
    shareToken: row.visibility === 'unlisted' ? (row.share_token || undefined) : undefined,
    isPinned: false,
    favoriteCount: 0,
    isFavorite: false,
    authorName: authorNames.get(userId) || '匿名用户',
    useCount: 0,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }

  res.status(201).json({ success: true, data: template })
}))

// ── POST /api/templates/:id/favorite - toggle favorite (auth required) ──
router.post('/:id/favorite', authMiddleware, (req: AuthRequest, res: Response) => {
  if (!requirePlazaEnabled(res)) return
  const db = getDb()
  const userId = req.user!.userId
  const templateId = parseInt(req.params.id as string)

  const template = db
    .prepare("SELECT id FROM templates WHERE id = ? AND status = 'active'")
    .get(templateId) as { id: number } | undefined

  if (!template) {
    res.status(404).json({ success: false, error: '模板不存在' })
    return
  }

  const toggleFavorite = db.transaction(() => {
    const existing = db
      .prepare('SELECT id FROM template_favorites WHERE user_id = ? AND template_id = ?')
      .get(userId, templateId) as { id: number } | undefined

    let favorite: boolean
    if (existing) {
      db.prepare('DELETE FROM template_favorites WHERE id = ?').run(existing.id)
      db.prepare('UPDATE templates SET favorite_count = MAX(0, favorite_count - 1) WHERE id = ?').run(templateId)
      favorite = false
    } else {
      db.prepare('INSERT INTO template_favorites (user_id, template_id) VALUES (?, ?)').run(userId, templateId)
      db.prepare('UPDATE templates SET favorite_count = favorite_count + 1 WHERE id = ?').run(templateId)
      favorite = true
    }

    const updated = db
      .prepare('SELECT favorite_count FROM templates WHERE id = ?')
      .get(templateId) as { favorite_count: number }
    return { favorite, favoriteCount: updated.favorite_count }
  })

  let result: { favorite: boolean; favoriteCount: number }
  try {
    result = toggleFavorite()
  } catch (err: any) {
    if (err?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      res.status(401).json({ success: false, error: '用户不存在，请重新登录' })
      return
    }
    throw err
  }

  res.json({ success: true, data: result })
})

// ── POST /api/templates/:id/use - use template to create a board (auth required) ──
router.post('/:id/use', authMiddleware, (req: AuthRequest, res: Response) => {
  const db = getDb()
  const userId = req.user!.userId
  const templateId = parseInt(req.params.id as string)

  // Board count limit
  const boardCount = db
    .prepare('SELECT COUNT(*) as cnt FROM boards WHERE user_id = ?')
    .get(userId) as { cnt: number }
  if (boardCount.cnt >= MAX_BOARDS_PER_USER) {
    res.status(400).json({ success: false, error: `最多创建 ${MAX_BOARDS_PER_USER} 个 Bingo 卡` })
    return
  }

  // Get template (active public or unlisted)
  const template = db
    .prepare("SELECT * FROM templates WHERE id = ? AND status = 'active'")
    .get(templateId) as { id: number; user_id: number; title: string; grid_size: number; visibility: TemplateVisibility; share_token: string | null } | undefined

  if (!template) {
    res.status(404).json({ success: false, error: '模板不存在' })
    return
  }

  const access = checkTemplateAccess(template, userId, req.body?.token ?? req.query.token)
  if (access === 'not_found') {
    res.status(404).json({ success: false, error: '模板不存在' })
    return
  }
  if (access === 'plaza_disabled') {
    res.status(403).json({ success: false, error: '模板广场暂未开放' })
    return
  }

  const cells = getTemplateCells(db, templateId)
  let boardTitle = template.title
  if (req.body?.title !== undefined) {
    if (typeof req.body.title !== 'string') {
      res.status(400).json({ success: false, error: '标题必须是字符串' })
      return
    }
    const trimmedTitle = req.body.title.trim()
    if (trimmedTitle.length > TITLE_MAX_LEN) {
      res.status(400).json({ success: false, error: `标题长度不能超过 ${TITLE_MAX_LEN} 字符` })
      return
    }
    if (trimmedTitle) boardTitle = trimmedTitle
  }

  let boardId: number
  try {
    boardId = createBoardWithCells(
      {
        userId,
        title: boardTitle,
        gridSize: template.grid_size,
        theme: 'mono',
        isActive: true,
        deactivateExisting: true,
        sourceTemplateId: templateId,
        cells: cells.map((cell) => ({
          position: cell.position,
          title: cell.title,
          illustrationPath: cell.image_path || '',
          completed: false,
        })),
        onCreatedInTx: (_newBoardId, txDb) => {
          const alreadyUsed = txDb
            .prepare('SELECT 1 FROM template_uses WHERE user_id = ? AND template_id = ?')
            .get(userId, templateId)
          if (!alreadyUsed) {
            txDb.prepare('INSERT INTO template_uses (user_id, template_id) VALUES (?, ?)').run(userId, templateId)
            txDb.prepare('UPDATE templates SET use_count = use_count + 1 WHERE id = ?').run(templateId)
          }
        },
      },
      db,
    )
  } catch (err: any) {
    if (err?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      res.status(401).json({ success: false, error: '用户不存在，请重新登录' })
      return
    }
    throw err
  }

  const detail = getBoardDetail(boardId, db)!
  res.status(201).json({ success: true, data: detail })
})

// ── DELETE /api/templates/:id - delete own template (auth required) ──
router.delete('/:id', authMiddleware, (req: AuthRequest, res: Response) => {
  const db = getDb()
  const userId = req.user!.userId
  const templateId = parseInt(req.params.id as string)

  const template = db.prepare('SELECT * FROM templates WHERE id = ?').get(templateId) as
    | { id: number; user_id: number }
    | undefined

  if (!template) {
    res.status(404).json({ success: false, error: '模板不存在' })
    return
  }

  if (template.user_id !== userId) {
    res.status(403).json({ success: false, error: '无权删除此模板' })
    return
  }

  db.prepare("UPDATE templates SET status = 'deleted', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(templateId)

  res.json({ success: true })
})

export default router
