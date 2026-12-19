import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { createApp } from '../src/app'
import { ensureSystemAdminUser, getDb } from '../src/db/database'
import { code2Session } from '../src/services/wechat'
import {
  createTestUser,
  createExpiredToken,
  authHeader,
  createBoundTestServer,
  type BoundTestServer,
} from './helpers'

vi.mock('../src/services/wechat', () => ({
  code2Session: vi.fn().mockRejectedValue(new Error('invalid appid')),
}))

const mockCode2Session = vi.mocked(code2Session)
const app = createApp()
let boundServer: BoundTestServer

beforeAll(async () => {
  boundServer = await createBoundTestServer(app)
})

afterAll(async () => {
  await boundServer?.close()
})

describe('Health Check', () => {
  it('GET /api/health returns ok', async () => {
    const res = await boundServer.request().get('/api/health')
    const bodySnippet = (
      typeof res.text === 'string' && res.text.length > 0
        ? res.text
        : JSON.stringify(res.body) ?? ''
    ).slice(0, 300)
    const diag = `status=${res.status} headers=${JSON.stringify(res.headers)} body=${bodySnippet}`

    expect(res.status, diag).toBe(200)
    expect(res.headers['x-trace-id'], diag).toBeTruthy()
    expect(res.body.success, diag).toBe(true)
    expect(res.body.data?.status, diag).toBe('ok')
  })
})

describe('Auth Middleware', () => {
  it('rejects requests without Authorization header', async () => {
    const res = await boundServer.request().get('/api/boards')
    expect(res.status).toBe(401)
    expect(res.body.success).toBe(false)
    expect(res.body.error).toContain('token')
  })

  it('rejects requests with invalid token', async () => {
    const res = await boundServer.request()
      .get('/api/boards')
      .set('Authorization', 'Bearer invalid-token')
    expect(res.status).toBe(401)
    expect(res.body.success).toBe(false)
  })

  it('rejects requests with expired token', async () => {
    const expiredToken = createExpiredToken()
    const res = await boundServer.request()
      .get('/api/boards')
      .set('Authorization', authHeader(expiredToken))
    expect(res.status).toBe(401)
  })

  it('accepts requests with valid token', async () => {
    const { token } = createTestUser()
    const res = await boundServer.request()
      .get('/api/boards')
      .set('Authorization', authHeader(token))
    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
  })
})

describe('POST /api/auth/login', () => {
  it('returns 400 when code is missing', async () => {
    const res = await boundServer.request()
      .post('/api/auth/login')
      .send({})
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('code')
  })

  it('returns 500 when WeChat rejects the login credentials', async () => {
    const res = await boundServer.request()
      .post('/api/auth/login')
      .send({ code: 'test-code' })
    expect(res.status).toBe(500)
    expect(res.body.success).toBe(false)
  })

  it('prefers system starter template over regular user template named "Nice Try I"', async () => {
    const db = getDb()
    const { userId: attackerId } = createTestUser('starter-hijacker')
    const systemUserId = ensureSystemAdminUser(db)

    // Attacker creates a public template named "Nice Try I" with lower ID and pinned=1
    const hijackedId = Number(
      db.prepare(`
        INSERT INTO templates (user_id, title, grid_size, visibility, is_pinned, status)
        VALUES (?, 'Nice Try I', 3, 'public', 1, 'active')
      `).run(attackerId).lastInsertRowid,
    )
    for (let pos = 0; pos < 9; pos++) {
      db.prepare('INSERT INTO template_cells (template_id, position, title) VALUES (?, ?, ?)').run(
        hijackedId,
        pos,
        `恶作剧${pos}`,
      )
    }

    // System user owns an official starter template (even if created later / different title)
    const systemTemplateId = Number(
      db.prepare(`
        INSERT INTO templates (user_id, title, grid_size, visibility, is_pinned, status)
        VALUES (?, '官方新手卡', 3, 'public', 0, 'active')
      `).run(systemUserId).lastInsertRowid,
    )
    for (let pos = 0; pos < 9; pos++) {
      db.prepare('INSERT INTO template_cells (template_id, position, title) VALUES (?, ?, ?)').run(
        systemTemplateId,
        pos,
        `官方${pos}`,
      )
    }

    vi.mocked(code2Session).mockResolvedValueOnce({ openid: 'brand-new-starter-user', session_key: 'sk' })

    const loginRes = await boundServer.request()
      .post('/api/auth/login')
      .send({ code: 'valid-new-user-code' })

    expect(loginRes.status).toBe(200)
    expect(loginRes.body.data.isNewUser).toBe(true)

    const boardsRes = await boundServer.request()
      .get('/api/boards')
      .set('Authorization', authHeader(loginRes.body.data.token))

    expect(boardsRes.status).toBe(200)
    expect(boardsRes.body.data).toHaveLength(1)
    expect(boardsRes.body.data[0].sourceTemplateId).toBe(systemTemplateId)
    expect(boardsRes.body.data[0].title).toBe('官方新手卡')
  })
})

describe('Refresh token rotation, replay detection, and logout', () => {
  async function loginAs(openid: string) {
    mockCode2Session.mockResolvedValueOnce({ openid, session_key: 'sk-test' })
    const res = await boundServer.request()
      .post('/api/auth/login')
      .send({ code: `code-${openid}` })
    expect(res.status).toBe(200)
    return res.body.data as { token: string; refreshToken: string }
  }

  it('rotates refresh tokens and revokes the entire family on replay', async () => {
    const first = await loginAs(`openid-rotate-${Date.now()}`)

    // First refresh succeeds and returns a new refreshToken
    const secondRes = await boundServer.request()
      .post('/api/auth/refresh')
      .send({ refreshToken: first.refreshToken })
    expect(secondRes.status).toBe(200)
    expect(secondRes.body.data.token).toBeTruthy()
    expect(secondRes.body.data.refreshToken).toBeTruthy()
    expect(secondRes.body.data.refreshToken).not.toBe(first.refreshToken)

    // Replaying the already-rotated first refreshToken is rejected with 401
    const replayRes = await boundServer.request()
      .post('/api/auth/refresh')
      .send({ refreshToken: first.refreshToken })
    expect(replayRes.status).toBe(401)

    // Replay detection revoked the whole family, so the second refreshToken is now also invalid
    const revokedRes = await boundServer.request()
      .post('/api/auth/refresh')
      .send({ refreshToken: secondRes.body.data.refreshToken })
    expect(revokedRes.status).toBe(401)
  })

  it('revokes refresh token on POST /api/auth/logout', async () => {
    const session = await loginAs(`openid-logout-${Date.now()}`)

    const logoutRes = await boundServer.request()
      .post('/api/auth/logout')
      .set('Authorization', authHeader(session.token))
      .send({ refreshToken: session.refreshToken })
    expect(logoutRes.status).toBe(200)
    expect(logoutRes.body.data.revoked).toBeGreaterThanOrEqual(1)

    const refreshRes = await boundServer.request()
      .post('/api/auth/refresh')
      .send({ refreshToken: session.refreshToken })
    expect(refreshRes.status).toBe(401)
  })

  it('trims whitespace around refreshToken on POST /api/auth/logout', async () => {
    const session = await loginAs(`openid-logout-trim-${Date.now()}`)

    const logoutRes = await boundServer.request()
      .post('/api/auth/logout')
      .set('Authorization', authHeader(session.token))
      .send({ refreshToken: `  ${session.refreshToken}\n` })
    expect(logoutRes.status).toBe(200)
    expect(logoutRes.body.data.revoked).toBe(1)

    const refreshRes = await boundServer.request()
      .post('/api/auth/refresh')
      .send({ refreshToken: session.refreshToken })
    expect(refreshRes.status).toBe(401)
  })

  it('revokes the refresh token family on POST /api/auth/logout even when access token has expired', async () => {
    const openid = `openid-logout-expired-${Date.now()}`
    const first = await loginAs(openid)

    // Rotate once so the family has multiple tokens, keeping an active token in the family
    const rotated = await boundServer.request()
      .post('/api/auth/refresh')
      .send({ refreshToken: first.refreshToken })
    expect(rotated.status).toBe(200)
    const activeRefreshToken = rotated.body.data.refreshToken as string

    const expiredAccessToken = createExpiredToken(999, openid)
    const logoutRes = await boundServer.request()
      .post('/api/auth/logout')
      .set('Authorization', authHeader(expiredAccessToken))
      .send({ refreshToken: `  ${activeRefreshToken}  ` })
    expect(logoutRes.status).toBe(200)
    expect(logoutRes.body.data.revoked).toBe(1)

    // Refreshing with the revoked token must now fail with 401
    const refreshAfterLogout = await boundServer.request()
      .post('/api/auth/refresh')
      .send({ refreshToken: activeRefreshToken })
    expect(refreshAfterLogout.status).toBe(401)
  })

  it('revokes refresh token on POST /api/auth/logout when Authorization header is omitted', async () => {
    const session = await loginAs(`openid-logout-noauth-${Date.now()}`)

    const logoutRes = await boundServer.request()
      .post('/api/auth/logout')
      .send({ refreshToken: session.refreshToken })
    expect(logoutRes.status).toBe(200)
    expect(logoutRes.body.data.revoked).toBe(1)

    const refreshRes = await boundServer.request()
      .post('/api/auth/refresh')
      .send({ refreshToken: session.refreshToken })
    expect(refreshRes.status).toBe(401)
  })

  it('returns 401 on POST /api/auth/logout when neither valid access token nor valid refresh token is provided', async () => {
    const session = await loginAs(`openid-logout-unauth-${Date.now()}`)

    const noCredsRes = await boundServer.request()
      .post('/api/auth/logout')
      .send({})
    expect(noCredsRes.status).toBe(401)

    const expiredOnlyRes = await boundServer.request()
      .post('/api/auth/logout')
      .set('Authorization', authHeader(createExpiredToken()))
      .send({})
    expect(expiredOnlyRes.status).toBe(401)

    const invalidRefreshRes = await boundServer.request()
      .post('/api/auth/logout')
      .set('Authorization', authHeader(createExpiredToken()))
      .send({ refreshToken: 'not-a-valid-jwt' })
    expect(invalidRefreshRes.status).toBe(401)

    // Passing a valid access token as refreshToken without Authorization must also be rejected
    const wrongTypeRes = await boundServer.request()
      .post('/api/auth/logout')
      .send({ refreshToken: session.token })
    expect(wrongTypeRes.status).toBe(401)
  })
})
