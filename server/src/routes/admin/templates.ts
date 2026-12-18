/**
 * Admin template moderation & management routes:
 *  - GET    /api/admin/templates
 *  - POST   /api/admin/templates
 *  - POST   /api/admin/templates/generate
 *  - GET    /api/admin/templates/:id
 *  - PUT    /api/admin/templates/:id
 *  - DELETE /api/admin/templates/:id
 *  - PATCH  /api/admin/templates/:id/pin
 *  - PATCH  /api/admin/templates/:id/status
 */
import { Router, Request, Response } from 'express'
import { ensureSystemAdminUser, getDb } from '../../db/database'
import { parseGeneratedTemplate, parseTemplateCreate, parseTemplateUpdate } from '../../utils/writeValidation'
import { escapeLikePattern, validateIdParam } from '../../middleware/validate'
import { asyncRoute } from '../../middleware/asyncRoute'
import { copyIllustrationsToTemplate } from '../../services/templateSnapshot'
import type { ApiResponse } from '../../../../shared/types'

const router = Router()

router.param('id', (req, res, next) => validateIdParam(req, res, next))

function getAdminUserId(): number | null {
  try {
    return ensureSystemAdminUser(getDb())
  } catch {
    return null
  }
}

// POST /api/admin/templates/generate
router.post('/generate', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const parsed = parseGeneratedTemplate(req.body)
  if (!parsed.ok) {
    res.status(400).json({ success: false, error: parsed.error } as ApiResponse)
    return
  }
  const { title, description, category, cells } = parsed.value
  const words = cells.map((cell) => cell.title)
  const adminUserId = getAdminUserId()
  if (!adminUserId) {
    res.status(500).json({ success: false, error: '系统用户初始化失败' } as ApiResponse)
    return
  }

  const db = getDb()
  const validCategory = category || 'creative'

  const insertTemplate = db.prepare(`
    INSERT INTO templates (user_id, title, description, grid_size, category, status)
    VALUES (?, ?, ?, 5, ?, 'active')
  `)

  const insertCell = db.prepare(`
    INSERT INTO template_cells (template_id, position, title)
    VALUES (?, ?, ?)
  `)

  const transaction = db.transaction(() => {
    const result = insertTemplate.run(adminUserId, title.trim(), description?.trim() || '', validCategory)
    const templateId = Number(result.lastInsertRowid)

    words.forEach((word, idx) => {
      insertCell.run(templateId, idx, word.trim())
    })

    return templateId
  })

  const templateId = transaction()
  await copyIllustrationsToTemplate(db, templateId, adminUserId, words.map((w) => w.trim()))

  res.json({ success: true, data: { templateId } } as ApiResponse)
}))

// GET /api/admin/templates
router.get('/', (req: Request, res: Response): void => {
  const db = getDb()
  const page = Math.max(1, parseInt(req.query.page as string) || 1)
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20))
  const offset = (page - 1) * limit
  const status = (req.query.status as string) || ''
  const category = (req.query.category as string) || ''
  const search = ((req.query.search as string) || '').trim()
  const sort = (req.query.sort as string) || 'newest'

  const conditions: string[] = []
  const params: unknown[] = []

  if (status) {
    conditions.push('t.status = ?')
    params.push(status)
  }
  if (category) {
    conditions.push('t.category = ?')
    params.push(category)
  }
  if (search) {
    conditions.push("t.title LIKE ? ESCAPE '\\'")
    params.push(`%${escapeLikePattern(search)}%`)
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''

  let orderBy: string
  switch (sort) {
    case 'popular': orderBy = 't.use_count DESC, t.id DESC'; break
    case 'favorites': orderBy = 't.favorite_count DESC, t.id DESC'; break
    case 'oldest': orderBy = 't.created_at ASC, t.id ASC'; break
    default: orderBy = 't.created_at DESC, t.id DESC'
  }

  const { total } = db.prepare(`SELECT COUNT(*) as total FROM templates t ${where}`).get(...params) as { total: number }

  const rows = db.prepare(`
    SELECT t.id, t.title, t.description, t.grid_size, t.category, t.status,
      t.is_pinned, t.favorite_count, t.use_count, t.created_at, t.updated_at,
      u.nickname as authorName
    FROM templates t
    LEFT JOIN users u ON t.user_id = u.id
    ${where}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset)

  res.json({ success: true, data: { templates: rows, total, page, limit } } as ApiResponse)
})

// POST /api/admin/templates
router.post('/', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const parsed = parseTemplateCreate(req.body)
  if (!parsed.ok) {
    res.status(400).json({ success: false, error: parsed.error } as ApiResponse)
    return
  }
  const { title, description, gridSize, cells, category } = parsed.value
  const adminUserId = getAdminUserId()
  if (!adminUserId) {
    res.status(500).json({ success: false, error: '系统用户初始化失败' } as ApiResponse)
    return
  }

  const db = getDb()
  let templateId = 0
  const create = db.transaction(() => {
    const result = db.prepare(
      "INSERT INTO templates (user_id, title, description, grid_size, category, status) VALUES (?, ?, ?, ?, ?, 'active')",
    ).run(adminUserId, title.trim(), description?.trim() || null, gridSize, category?.trim() || null)
    templateId = Number(result.lastInsertRowid)

    const insertCell = db.prepare('INSERT INTO template_cells (template_id, position, title) VALUES (?, ?, ?)')
    for (const cell of cells) {
      insertCell.run(templateId, cell.position, cell.title || '')
    }
  })

  create()

  // Sync words to admin word bank
  const maxRow = db
    .prepare('SELECT MAX(sort_order) as max_order FROM word_banks WHERE user_id = ?')
    .get(adminUserId) as { max_order: number | null }
  let nextOrder = (maxRow?.max_order ?? -1) + 1
  const insertWord = db.prepare('INSERT OR IGNORE INTO word_banks (user_id, word, sort_order) VALUES (?, ?, ?)')
  for (const cell of cells) {
    const word = cell.title?.trim()
    if (!word) continue
    const result = insertWord.run(adminUserId, word, nextOrder)
    if (result.changes > 0) nextOrder++
  }

  await copyIllustrationsToTemplate(db, templateId, adminUserId, cells.map((c) => c.title))

  res.status(201).json({ success: true, data: { id: templateId, title: title.trim() } } as ApiResponse)
}))

// GET /api/admin/templates/:id
router.get('/:id', (req: Request, res: Response): void => {
  const db = getDb()
  const id = Number(req.params.id)

  const tpl = db.prepare(`
    SELECT t.*, u.nickname as authorName
    FROM templates t LEFT JOIN users u ON t.user_id = u.id
    WHERE t.id = ?
  `).get(id) as any

  if (!tpl) {
    res.status(404).json({ success: false, error: '模板不存在' } as ApiResponse)
    return
  }

  const cells = db.prepare('SELECT position, title FROM template_cells WHERE template_id = ? ORDER BY position').all(id)
  tpl.cells = cells

  res.json({ success: true, data: tpl } as ApiResponse)
})

// PUT /api/admin/templates/:id
router.put('/:id', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const db = getDb()
  const id = Number(req.params.id)
  const tpl = db.prepare('SELECT id, grid_size FROM templates WHERE id = ?').get(id) as
    | { id: number; grid_size: number }
    | undefined
  if (!tpl) {
    res.status(404).json({ success: false, error: '模板不存在' } as ApiResponse)
    return
  }

  const parsed = parseTemplateUpdate(req.body, tpl.grid_size)
  if (!parsed.ok) {
    res.status(400).json({ success: false, error: parsed.error } as ApiResponse)
    return
  }
  const { title, description, category, cells } = parsed.value

  const transaction = db.transaction(() => {
    if (title !== undefined) {
      db.prepare('UPDATE templates SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(title.trim(), id)
    }
    if (description !== undefined) {
      db.prepare('UPDATE templates SET description = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(description.trim(), id)
    }
    if (category !== undefined) {
      db.prepare('UPDATE templates SET category = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(category, id)
    }
    if (cells !== undefined) {
      db.prepare('DELETE FROM template_cells WHERE template_id = ?').run(id)
      const insertCell = db.prepare('INSERT INTO template_cells (template_id, position, title) VALUES (?, ?, ?)')
      for (const cell of cells) {
        insertCell.run(id, cell.position, cell.title?.trim() || '')
      }
    }
  })

  transaction()

  if (cells !== undefined) {
    const adminUserId = getAdminUserId()
    if (!adminUserId) {
      res.status(500).json({ success: false, error: '系统用户初始化失败' } as ApiResponse)
      return
    }
    await copyIllustrationsToTemplate(db, id, adminUserId, cells.map((c) => c.title))
  }
  res.json({ success: true, data: { id } } as ApiResponse)
}))

// DELETE /api/admin/templates/:id
router.delete('/:id', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const db = getDb()
  const id = Number(req.params.id)

  const tpl = db.prepare('SELECT id FROM templates WHERE id = ?').get(id) as { id: number } | undefined
  if (!tpl) {
    res.status(404).json({ success: false, error: '模板不存在' } as ApiResponse)
    return
  }

  const transaction = db.transaction(() => {
    db.prepare('DELETE FROM template_cells WHERE template_id = ?').run(id)
    db.prepare('DELETE FROM template_favorites WHERE template_id = ?').run(id)
    db.prepare('DELETE FROM template_uses WHERE template_id = ?').run(id)
    db.prepare('DELETE FROM templates WHERE id = ?').run(id)
  })

  transaction()
  res.json({ success: true } as ApiResponse)
}))

// PATCH /api/admin/templates/:id/pin
router.patch('/:id/pin', (req: Request, res: Response): void => {
  const db = getDb()
  const id = Number(req.params.id)

  const tpl = db.prepare('SELECT id, is_pinned FROM templates WHERE id = ?').get(id) as
    | { id: number; is_pinned: number }
    | undefined
  if (!tpl) {
    res.status(404).json({ success: false, error: '模板不存在' } as ApiResponse)
    return
  }

  const newVal = tpl.is_pinned ? 0 : 1
  db.prepare('UPDATE templates SET is_pinned = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(newVal, id)

  res.json({ success: true, data: { isPinned: !!newVal } } as ApiResponse)
})

// PATCH /api/admin/templates/:id/status
router.patch('/:id/status', (req: Request, res: Response): void => {
  const db = getDb()
  const id = Number(req.params.id)
  const { status } = req.body as { status?: string }

  if (!status || !['active', 'hidden'].includes(status)) {
    res.status(400).json({ success: false, error: 'status 必须为 active 或 hidden' } as ApiResponse)
    return
  }

  const tpl = db.prepare('SELECT id FROM templates WHERE id = ?').get(id) as { id: number } | undefined
  if (!tpl) {
    res.status(404).json({ success: false, error: '模板不存在' } as ApiResponse)
    return
  }

  db.prepare('UPDATE templates SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, id)

  res.json({ success: true, data: { status } } as ApiResponse)
})

export default router
