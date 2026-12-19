import { Router, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { config } from '../config'
import { getDb } from '../db/database'
import { code2Session } from '../services/wechat'
import { checkText } from '../services/moderation'
import { createBoardWithCells } from '../services/boardService'
import { authMiddleware, AuthRequest } from '../middleware/auth'
import { asyncRoute } from '../middleware/asyncRoute'
import type { LoginRequest, LoginResponse, ProfileResponse, UpdateProfileRequest, ApiResponse } from '../../../shared/types'

const router = Router()

const PREFERRED_STARTER_TEMPLATE_TITLE = 'Nice Try I'

/**
 * Resolve the starter template deterministically without relying on a hardcoded
 * auto-increment primary key: prefer the canonical starter title ("Nice Try I")
 * owned by a system user, then any other system public template, and only fall
 * back to user-published public templates if no system template exists.
 */
function findStarterTemplate(
  db: ReturnType<typeof getDb>,
): { id: number; title: string; grid_size: number } | undefined {
  return db
    .prepare(`
      SELECT t.id, t.title, t.grid_size
      FROM templates t
      JOIN users u ON u.id = t.user_id
      WHERE t.status = 'active'
        AND t.visibility = 'public'
        AND EXISTS (SELECT 1 FROM template_cells tc WHERE tc.template_id = t.id)
      ORDER BY
        CASE
          WHEN u.kind = 'system' AND t.title = ? THEN 0
          WHEN u.kind = 'system' THEN 1
          ELSE 2
        END,
        t.is_pinned DESC,
        t.id ASC
      LIMIT 1
    `)
    .get(PREFERRED_STARTER_TEMPLATE_TITLE) as { id: number; title: string; grid_size: number } | undefined
}

/**
 * Create an initial active board for a brand-new user, sourced from the
 * resolved starter template. Best-effort: callers should swallow errors so
 * login still succeeds even if seeding fails.
 */
function seedStarterBoard(db: ReturnType<typeof getDb>, userId: number): void {
  const template = findStarterTemplate(db)
  if (!template) return

  const cells = db
    .prepare('SELECT position, title, image_path FROM template_cells WHERE template_id = ? ORDER BY position')
    .all(template.id) as { position: number; title: string; image_path: string }[]
  if (!cells.length) return

  createBoardWithCells(
    {
      userId,
      title: template.title,
      gridSize: template.grid_size,
      theme: 'mono',
      isActive: true,
      deactivateExisting: false,
      sourceTemplateId: template.id,
      cells: cells.map((cell) => ({
        position: cell.position,
        title: cell.title,
        illustrationPath: cell.image_path || '',
        completed: false,
      })),
    },
    db,
  )
}

/** Generate access token + refresh token pair */
function generateTokens(userId: number, openid: string) {
  const accessToken = jwt.sign(
    { userId, openid },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn, issuer: 'binwak', audience: 'binwak-client' } as jwt.SignOptions,
  )
  const refreshToken = jwt.sign(
    { userId, openid, type: 'refresh' },
    config.jwt.refreshSecret,
    { expiresIn: config.jwt.refreshExpiresIn, issuer: 'binwak', audience: 'binwak-client' } as jwt.SignOptions,
  )
  return { accessToken, refreshToken }
}

/**
 * POST /api/auth/login
 * Exchange wx.login() code for JWT token
 */
router.post('/login', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  try {
    const { code } = req.body as LoginRequest

    if (!code) {
      res.status(400).json({ success: false, error: '缺少 code 参数' } as ApiResponse)
      return
    }

    // 1. Exchange code for openid
    const wxResult = await code2Session(code)
    const { openid } = wxResult

    // 2. Find or create user
    const db = getDb()
    let user = db.prepare('SELECT id, openid, nickname FROM users WHERE openid = ?').get(openid) as
      | { id: number; openid: string; nickname: string | null }
      | undefined

    let isNewUser = false
    if (!user) {
      // Generate unique default nickname; leave NULL on collision so SQLite UNIQUE never conflicts
      let defaultNickname: string | null = null
      for (let i = 0; i < 10; i++) {
        const suffix = Math.random().toString(36).slice(2, 6)
        const candidate = `Binwak玩家_${suffix}`
        const exists = db.prepare('SELECT 1 FROM users WHERE nickname = ?').get(candidate)
        if (!exists) {
          defaultNickname = candidate
          break
        }
      }
      const result = db.prepare('INSERT INTO users (openid, nickname) VALUES (?, ?)').run(openid, defaultNickname)
      user = { id: Number(result.lastInsertRowid), openid, nickname: defaultNickname }
      isNewUser = true

      // Seed a starter board from the default template (Nice Try I) so first launch isn't empty
      try {
        seedStarterBoard(db, user.id)
      } catch (err) {
        console.warn('[Auth] Seed starter board failed:', err)
      }
    }

    // 3. Issue access token + refresh token
    const { accessToken, refreshToken } = generateTokens(user.id, user.openid)

    const response: ApiResponse<LoginResponse> = {
      success: true,
      data: { token: accessToken, refreshToken, isNewUser, nickname: user.nickname || '' },
    }
    res.json(response)
  } catch (err) {
    console.error('[Auth] Login error:', err)
    res.status(500).json({
      success: false,
      error: '登录失败，请稍后再试',
    } as ApiResponse)
  }
}))

/**
 * POST /api/auth/refresh
 * Exchange refresh token for new token pair
 */
router.post('/refresh', (req: Request, res: Response): void => {
  try {
    const { refreshToken } = req.body as { refreshToken?: string }

    if (!refreshToken) {
      res.status(400).json({ success: false, error: '缺少 refreshToken 参数' } as ApiResponse)
      return
    }

    let payload: any
    try {
      payload = jwt.verify(refreshToken, config.jwt.refreshSecret, {
        issuer: 'binwak',
        audience: 'binwak-client',
      })
    } catch {
      res.status(401).json({ success: false, error: 'refresh token 无效或已过期，请重新登录' } as ApiResponse)
      return
    }

    if (payload.type !== 'refresh') {
      res.status(401).json({ success: false, error: '无效的 token 类型' } as ApiResponse)
      return
    }

    // Verify user still exists
    const db = getDb()
    const user = db.prepare('SELECT id, openid FROM users WHERE id = ?').get(payload.userId) as
      | { id: number; openid: string }
      | undefined

    if (!user) {
      res.status(401).json({ success: false, error: '用户不存在，请重新登录' } as ApiResponse)
      return
    }

    // Issue new token pair (refresh token rotation)
    const tokens = generateTokens(user.id, user.openid)

    res.json({
      success: true,
      data: { token: tokens.accessToken, refreshToken: tokens.refreshToken },
    } as ApiResponse)
  } catch (err) {
    console.error('[Auth] Refresh error:', err)
    res.status(500).json({
      success: false,
      error: '刷新 token 失败',
    } as ApiResponse)
  }
})

/**
 * GET /api/auth/profile
 */
router.get('/profile', authMiddleware, (req: AuthRequest, res: Response): void => {
  try {
    const db = getDb()
    const user = db.prepare('SELECT id, nickname, image_storage FROM users WHERE id = ?').get(req.user!.userId) as
      | { id: number; nickname: string | null; image_storage: string }
      | undefined

    if (!user) {
      res.status(401).json({ success: false, error: '用户不存在，请重新登录' } as ApiResponse)
      return
    }

    const response: ApiResponse<ProfileResponse> = {
      success: true,
      data: {
        userId: user.id,
        nickname: user.nickname || '',
        imageStorage: (user.image_storage as 'local' | 'cloud') || 'local',
      },
    }
    res.json(response)
  } catch (err) {
    console.error('[Auth] Get profile error:', err)
    res.status(500).json({
      success: false,
      error: '获取用户信息失败',
    } as ApiResponse)
  }
})

/**
 * PUT /api/auth/profile
 */
router.put('/profile', authMiddleware, asyncRoute(async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { nickname, imageStorage } = req.body as UpdateProfileRequest

    if (nickname === undefined && imageStorage === undefined) {
      res.status(400).json({ success: false, error: '请提供要更新的字段' } as ApiResponse)
      return
    }

    // 1. Validate all inputs before any DB writes
    if (imageStorage !== undefined && imageStorage !== 'local' && imageStorage !== 'cloud') {
      res.status(400).json({ success: false, error: '无效的图片存储模式' } as ApiResponse)
      return
    }

    let trimmedNickname: string | undefined
    if (nickname !== undefined && nickname !== null) {
      if (typeof nickname !== 'string') {
        res.status(400).json({ success: false, error: '昵称必须为字符串' } as ApiResponse)
        return
      }
      const trimmed = nickname.trim().slice(0, 20)
      if (!trimmed) {
        res.status(400).json({ success: false, error: '昵称不能为空' } as ApiResponse)
        return
      }

      const modResult = await checkText(req.user!.openid, trimmed, 1)
      if (!modResult.pass) {
        if (modResult.error) {
          res.status(503).json({ success: false, error: '内容审核服务暂不可用，请稍后重试' } as ApiResponse)
          return
        }
        res.status(400).json({ success: false, error: '内容含违规信息，请修改后重试' } as ApiResponse)
        return
      }
      trimmedNickname = trimmed
    }

    const db = getDb()
    const userId = req.user!.userId

    type UpdateOutcome =
      | { status: 401 }
      | { status: 409 }
      | { status: 200; user: { id: number; nickname: string | null; image_storage: string } }

    const applyUpdate = db.transaction((): UpdateOutcome => {
      const current = db.prepare('SELECT id FROM users WHERE id = ?').get(userId) as { id: number } | undefined
      if (!current) {
        return { status: 401 }
      }

      if (trimmedNickname !== undefined) {
        const existing = db
          .prepare('SELECT id FROM users WHERE nickname = ? AND id != ?')
          .get(trimmedNickname, userId) as { id: number } | undefined
        if (existing) {
          return { status: 409 }
        }
      }

      const sets: string[] = []
      const params: unknown[] = []
      if (imageStorage !== undefined) {
        sets.push('image_storage = ?')
        params.push(imageStorage)
      }
      if (trimmedNickname !== undefined) {
        sets.push('nickname = ?')
        params.push(trimmedNickname)
      }

      if (sets.length > 0) {
        sets.push('updated_at = CURRENT_TIMESTAMP')
        params.push(userId)
        db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params)
      }

      const updated = db
        .prepare('SELECT id, nickname, image_storage FROM users WHERE id = ?')
        .get(userId) as { id: number; nickname: string | null; image_storage: string } | undefined

      if (!updated) {
        return { status: 401 }
      }
      return { status: 200, user: updated }
    })

    let outcome: UpdateOutcome
    try {
      outcome = applyUpdate()
    } catch (err: any) {
      if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        res.status(409).json({ success: false, error: '该昵称已被使用，请换一个' } as ApiResponse)
        return
      }
      throw err
    }

    if (outcome.status === 401) {
      res.status(401).json({ success: false, error: '用户不存在，请重新登录' } as ApiResponse)
      return
    }
    if (outcome.status === 409) {
      res.status(409).json({ success: false, error: '该昵称已被使用，请换一个' } as ApiResponse)
      return
    }

    const response: ApiResponse<ProfileResponse> = {
      success: true,
      data: {
        userId: outcome.user.id,
        nickname: outcome.user.nickname || '',
        imageStorage: (outcome.user.image_storage as 'local' | 'cloud') || 'local',
      },
    }
    res.json(response)
  } catch (err) {
    console.error('[Auth] Update profile error:', err)
    res.status(500).json({
      success: false,
      error: '更新用户信息失败',
    } as ApiResponse)
  }
}))

export default router
