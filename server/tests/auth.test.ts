import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { createApp } from '../src/app'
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
})
