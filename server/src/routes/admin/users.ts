/**
 * Admin user management routes:
 *  - GET    /api/admin/users
 *  - GET    /api/admin/users/:id
 *  - DELETE /api/admin/users/:id
 */
import { Router, Request, Response } from 'express'
import { getDb } from '../../db/database'
import { escapeLikePattern, validateIdParam } from '../../middleware/validate'
import type { ApiResponse } from '../../../../shared/types'

const router = Router()

router.param('id', (req, res, next) => validateIdParam(req, res, next))

// GET /api/admin/users
router.get('/', (req: Request, res: Response): void => {
  const db = getDb()
  const page = Math.max(1, parseInt(req.query.page as string) || 1)
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20))
  const offset = (page - 1) * limit
  const search = (req.query.search as string || '').trim()
  const sort = (req.query.sort as string) || 'newest'

  const conditions: string[] = []
  const params: unknown[] = []

  if (search) {
    conditions.push("(u.nickname LIKE ? ESCAPE '\\' OR CAST(u.id AS TEXT) = ?)")
    params.push(`%${escapeLikePattern(search)}%`, search)
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const orderBy = sort === 'oldest' ? 'u.created_at ASC' : 'u.created_at DESC'

  const { total } = db.prepare(`SELECT COUNT(*) as total FROM users u ${where}`).get(...params) as { total: number }

  const rows = db.prepare(`
    SELECT u.id, u.nickname, u.created_at, u.updated_at,
      (SELECT COUNT(*) FROM boards WHERE user_id = u.id) as boardCount,
      (SELECT COUNT(*) FROM templates WHERE user_id = u.id AND status != 'deleted') as templateCount,
      (SELECT COUNT(*) FROM word_banks WHERE user_id = u.id) as wordCount,
      (SELECT COUNT(*) FROM illustrations WHERE user_id = u.id) as illustrationCount
    FROM users u
    ${where}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset)

  res.json({ success: true, data: { users: rows, total, page, limit } } as ApiResponse)
})

// GET /api/admin/users/:id
router.get('/:id', (req: Request, res: Response): void => {
  const db = getDb()
  const userId = Number(req.params.id)

  const user = db.prepare(`
    SELECT id, nickname, created_at, updated_at FROM users WHERE id = ?
  `).get(userId) as any

  if (!user) {
    res.status(404).json({ success: false, error: '用户不存在' } as ApiResponse)
    return
  }

  const boards = db.prepare(`
    SELECT b.id, b.title, b.grid_size, b.theme, b.is_active, b.is_favorite, b.created_at, b.updated_at,
      COUNT(CASE WHEN c.completed = 1 THEN 1 END) as completedCount,
      COUNT(c.id) as totalCells
    FROM boards b
    LEFT JOIN cells c ON b.id = c.board_id
    WHERE b.user_id = ?
    GROUP BY b.id
    ORDER BY b.updated_at DESC
  `).all(userId)

  const templates = db.prepare(`
    SELECT id, title, grid_size, category, status, use_count, favorite_count, is_pinned, created_at
    FROM templates WHERE user_id = ? AND status != 'deleted'
    ORDER BY created_at DESC
  `).all(userId)

  const wordCount = (db.prepare('SELECT COUNT(*) as cnt FROM word_banks WHERE user_id = ?').get(userId) as { cnt: number }).cnt
  const illustrationCount = (db.prepare('SELECT COUNT(*) as cnt FROM illustrations WHERE user_id = ?').get(userId) as { cnt: number }).cnt

  res.json({
    success: true,
    data: { user, boards, templates, wordCount, illustrationCount },
  } as ApiResponse)
})

// DELETE /api/admin/users/:id
router.delete('/:id', (req: Request, res: Response): void => {
  const db = getDb()
  const userId = Number(req.params.id)

  const user = db.prepare('SELECT id, kind FROM users WHERE id = ?').get(userId) as
    | { id: number; kind: string }
    | undefined
  if (!user) {
    res.status(404).json({ success: false, error: '用户不存在' } as ApiResponse)
    return
  }
  if (user.kind === 'system') {
    res.status(403).json({ success: false, error: '系统账号不可删除' } as ApiResponse)
    return
  }

  const info = db.prepare('DELETE FROM users WHERE id = ?').run(userId)
  res.json({ success: true, data: { deleted: info.changes } } as ApiResponse)
})

export default router
