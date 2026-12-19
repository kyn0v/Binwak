import crypto from 'crypto'
import { Router, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { config } from '../config'
import { getDb } from '../db/database'
import { code2Session } from '../services/wechat'
import { checkText } from '../services/moderation'
import { createBoardWithCells } from '../services/boardService'
import { authMiddleware, optionalAuth, AuthRequest, JwtPayload } from '../middleware/auth'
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

interface RefreshTokenPayload extends JwtPayload {
  type?: unknown
  jti?: unknown
  fid?: unknown
}

function hashRefreshToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function isRefreshTokenPayload(payload: unknown): payload is RefreshTokenPayload & { type: 'refresh' } {
  if (typeof payload !== 'object' || payload === null) return false
  const candidate = payload as Record<string, unknown>
  return (
    candidate.type === 'refresh' &&
    typeof candidate.userId === 'number' &&
    Number.isSafeInteger(candidate.userId) &&
    candidate.userId > 0 &&
    typeof candidate.openid === 'string'
  )
}

function signTokenPair(
  userId: number,
  openid: string,
  familyId: string = crypto.randomUUID(),
) {
  const accessToken = jwt.sign(
    { userId, openid },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn, issuer: 'binwak', audience: 'binwak-client' } as jwt.SignOptions,
  )
  const refreshToken = jwt.sign(
    { userId, openid, type: 'refresh', jti: crypto.randomUUID(), fid: familyId },
    config.jwt.refreshSecret,
    { expiresIn: config.jwt.refreshExpiresIn, issuer: 'binwak', audience: 'binwak-client' } as jwt.SignOptions,
  )

  const decoded = jwt.decode(refreshToken) as { exp?: number } | null
  const expiresAt = decoded?.exp
    ? new Date(decoded.exp * 1000).toISOString()
    : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
  const tokenHash = hashRefreshToken(refreshToken)

  return { accessToken, refreshToken, tokenHash, familyId, expiresAt }
}

function persistRefreshToken(
  db: ReturnType<typeof getDb>,
  userId: number,
  familyId: string,
  tokenHash: string,
  expiresAt: string,
): void {
  db.prepare(
    'INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at) VALUES (?, ?, ?, ?)',
  ).run(userId, familyId, tokenHash, expiresAt)

  // Opportunistically clean up expired rows for this user
  db.prepare(
    'DELETE FROM refresh_tokens WHERE user_id = ? AND expires_at < ?',
  ).run(userId, new Date().toISOString())
}

/** Generate access token + persisted refresh token pair */
function generateTokens(
  db: ReturnType<typeof getDb>,
  userId: number,
  openid: string,
  familyId: string = crypto.randomUUID(),
) {
  const tokens = signTokenPair(userId, openid, familyId)
  persistRefreshToken(db, userId, tokens.familyId, tokens.tokenHash, tokens.expiresAt)
  return tokens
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
    const { accessToken, refreshToken } = generateTokens(db, user.id, user.openid)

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
 * Exchange refresh token for new token pair with stateful rotation & replay detection
 */
router.post('/refresh', (req: Request, res: Response): void => {
  try {
    const { refreshToken } = req.body as { refreshToken?: string }

    if (!refreshToken || typeof refreshToken !== 'string') {
      res.status(400).json({ success: false, error: '缺少 refreshToken 参数' } as ApiResponse)
      return
    }

    let rawPayload: unknown
    try {
      rawPayload = jwt.verify(refreshToken, config.jwt.refreshSecret, {
        issuer: 'binwak',
        audience: 'binwak-client',
      })
    } catch {
      res.status(401).json({ success: false, error: 'refresh token 无效或已过期，请重新登录' } as ApiResponse)
      return
    }

    if (!isRefreshTokenPayload(rawPayload)) {
      res.status(401).json({ success: false, error: '无效的 token 类型' } as ApiResponse)
      return
    }

    const payload = rawPayload
    const db = getDb()
    const tokenHash = hashRefreshToken(refreshToken)

    type RotateResult =
      | { outcome: 'ok'; accessToken: string; refreshToken: string }
      | { outcome: 'unauthorized'; error: string }

    const rotate = db.transaction((): RotateResult => {
      const stored = db
        .prepare('SELECT id, user_id, family_id, revoked_at FROM refresh_tokens WHERE token_hash = ?')
        .get(tokenHash) as
        | { id: number; user_id: number; family_id: string; revoked_at: string | null }
        | undefined

      if (!stored) {
        return { outcome: 'unauthorized', error: 'refresh token 无效或已失效，请重新登录' }
      }

      if (stored.revoked_at !== null) {
        // Replay detected: revoke the entire token family immediately
        db.prepare(
          'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE family_id = ? AND revoked_at IS NULL',
        ).run(stored.family_id)
        return { outcome: 'unauthorized', error: 'refresh token 已失效，请重新登录' }
      }

      if (stored.user_id !== payload.userId) {
        return { outcome: 'unauthorized', error: 'refresh token 与用户不匹配' }
      }

      const user = db.prepare('SELECT id, openid FROM users WHERE id = ?').get(payload.userId) as
        | { id: number; openid: string }
        | undefined
      if (!user) {
        return { outcome: 'unauthorized', error: '用户不存在，请重新登录' }
      }

      const nextTokens = signTokenPair(user.id, user.openid, stored.family_id)
      const updated = db
        .prepare(
          'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP, replaced_by_hash = ? WHERE id = ? AND revoked_at IS NULL',
        )
        .run(nextTokens.tokenHash, stored.id)

      if (updated.changes === 0) {
        return { outcome: 'unauthorized', error: 'refresh token 已失效，请重新登录' }
      }

      persistRefreshToken(db, user.id, nextTokens.familyId, nextTokens.tokenHash, nextTokens.expiresAt)

      return { outcome: 'ok', accessToken: nextTokens.accessToken, refreshToken: nextTokens.refreshToken }
    })

    const result = rotate.immediate()
    if (result.outcome !== 'ok') {
      res.status(401).json({ success: false, error: result.error } as ApiResponse)
      return
    }

    res.json({
      success: true,
      data: { token: result.accessToken, refreshToken: result.refreshToken },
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
 * POST /api/auth/logout
 * Revoke current refresh token family (or all user refresh tokens).
 * Accepts either a valid Bearer access token or a valid refreshToken in body
 * (so logout still revokes server-side sessions when the access token has expired).
 */
router.post('/logout', optionalAuth, (req: AuthRequest, res: Response): void => {
  try {
    const db = getDb()
    const { refreshToken, allDevices } = (req.body ?? {}) as {
      refreshToken?: unknown
      allDevices?: unknown
    }
    const trimmedRefreshToken = typeof refreshToken === 'string' ? refreshToken.trim() : ''

    let authenticatedByAccessToken = false
    let userId: number

    if (req.user) {
      authenticatedByAccessToken = true
      userId = req.user.userId
    } else {
      if (!trimmedRefreshToken) {
        res.status(401).json({ success: false, error: '未提供有效的认证凭据' } as ApiResponse)
        return
      }

      let verifiedRefresh: unknown
      try {
        verifiedRefresh = jwt.verify(trimmedRefreshToken, config.jwt.refreshSecret, {
          issuer: 'binwak',
          audience: 'binwak-client',
        })
      } catch {
        res.status(401).json({ success: false, error: '未提供有效的认证凭据' } as ApiResponse)
        return
      }

      if (!isRefreshTokenPayload(verifiedRefresh)) {
        res.status(401).json({ success: false, error: '未提供有效的认证凭据' } as ApiResponse)
        return
      }

      userId = verifiedRefresh.userId
    }

    type LogoutOutcome =
      | { outcome: 'ok'; revoked: number }
      | { outcome: 'unauthorized'; error: string }

    const revokeTx = db.transaction((): LogoutOutcome => {
      if (allDevices !== true && trimmedRefreshToken) {
        const tokenHash = hashRefreshToken(trimmedRefreshToken)
        const stored = db
          .prepare('SELECT family_id FROM refresh_tokens WHERE token_hash = ? AND user_id = ?')
          .get(tokenHash, userId) as { family_id: string } | undefined

        if (!stored) {
          return { outcome: 'ok', revoked: 0 }
        }

        const result = db
          .prepare(
            'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE family_id = ? AND user_id = ? AND revoked_at IS NULL',
          )
          .run(stored.family_id, userId)
        return { outcome: 'ok', revoked: result.changes }
      }

      if (!authenticatedByAccessToken) {
        const tokenHash = hashRefreshToken(trimmedRefreshToken)
        const stored = db
          .prepare('SELECT revoked_at FROM refresh_tokens WHERE token_hash = ? AND user_id = ?')
          .get(tokenHash, userId) as { revoked_at: string | null } | undefined

        if (!stored || stored.revoked_at !== null) {
          return { outcome: 'unauthorized', error: 'refresh token 已失效，请重新登录' }
        }
      }

      const result = db
        .prepare(
          'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revoked_at IS NULL',
        )
        .run(userId)
      return { outcome: 'ok', revoked: result.changes }
    })

    const outcome = revokeTx.immediate()
    if (outcome.outcome !== 'ok') {
      res.status(401).json({ success: false, error: outcome.error } as ApiResponse)
      return
    }

    res.json({ success: true, data: { revoked: outcome.revoked } } as ApiResponse<{ revoked: number }>)
  } catch (err) {
    console.error('[Auth] Logout error:', err)
    res.status(500).json({ success: false, error: '退出登录失败' } as ApiResponse)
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
