/**
 * TDD: content moderation route integration tests.
 * Verifies text moderation integration with template publishing,
 * nickname, board cell updates, and /api/moderation/check.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { createApp } from '../src/app'
import {
  createTestUser,
  authHeader,
  createBoundTestServer,
  type BoundTestServer,
} from './helpers'

// Mock the moderation service
vi.mock('../src/services/moderation', () => ({
  checkText: vi.fn(),
  checkImage: vi.fn(),
  getAccessToken: vi.fn(),
  resetTokenCache: vi.fn(),
}))

import { checkText, checkImage } from '../src/services/moderation'
const mockCheckText = vi.mocked(checkText)
const mockCheckImage = vi.mocked(checkImage)

const app = createApp()
let boundServer: BoundTestServer
const api = () => boundServer.request()

beforeAll(async () => {
  boundServer = await createBoundTestServer(app)
})

afterAll(async () => {
  await boundServer?.close()
})

beforeEach(() => {
  mockCheckText.mockReset()
  mockCheckImage.mockReset()
  // Default: everything passes
  mockCheckText.mockResolvedValue({ pass: true, suggest: 'pass' as const, label: 100 })
  mockCheckImage.mockResolvedValue({ submitted: true, traceId: 'trace-123' })
})

// ── Template publishing text moderation ──

describe('POST /api/templates — text moderation', () => {
  const validTemplate = {
    title: '城市漫步',
    description: '探索城市角落',
    gridSize: 3,
    cells: Array.from({ length: 9 }, (_, i) => ({ position: i, title: `项目${i}` })),
  }

  it('allows template creation when text passes', async () => {
    const { token } = createTestUser()
    const res = await api()
      .post('/api/templates')
      .set('Authorization', authHeader(token))
      .send(validTemplate)

    expect(res.status).toBe(201)
    expect(res.body.success).toBe(true)
    expect(mockCheckText).toHaveBeenCalled()
  })

  it('blocks template when title is risky', async () => {
    mockCheckText.mockResolvedValue({ pass: false, suggest: 'risky' as const, label: 20001 })
    const { token } = createTestUser()

    const res = await api()
      .post('/api/templates')
      .set('Authorization', authHeader(token))
      .send(validTemplate)

    expect(res.status).toBe(400)
    expect(res.body.error).toContain('内容')
  })

  it('returns 503 when moderation service is unavailable', async () => {
    mockCheckText.mockResolvedValue({
      pass: false,
      suggest: 'review' as const,
      error: 'WeChat API timeout',
    })
    const { token } = createTestUser()

    const res = await api()
      .post('/api/templates')
      .set('Authorization', authHeader(token))
      .send(validTemplate)

    expect(res.status).toBe(503)
    expect(res.body.error).toBe('内容审核服务暂不可用，请稍后重试')
  })

  it('passes openid and scene to checkText', async () => {
    const { token, openid } = createTestUser()

    await api()
      .post('/api/templates')
      .set('Authorization', authHeader(token))
      .send(validTemplate)

    expect(mockCheckText).toHaveBeenCalledWith(
      openid,
      expect.any(String),
      expect.any(Number),
    )
  })
})

// ── Nickname moderation ──

describe('PUT /api/auth/profile — text moderation', () => {
  it('allows nickname when text passes', async () => {
    const { token } = createTestUser()
    const res = await api()
      .put('/api/auth/profile')
      .set('Authorization', authHeader(token))
      .send({ nickname: '快乐行者' })

    expect(res.status).toBe(200)
    expect(mockCheckText).toHaveBeenCalled()
  })

  it('blocks nickname when text is risky', async () => {
    mockCheckText.mockResolvedValue({ pass: false, suggest: 'risky' as const, label: 20006 })
    const { token } = createTestUser()

    const res = await api()
      .put('/api/auth/profile')
      .set('Authorization', authHeader(token))
      .send({ nickname: '违规昵称' })

    expect(res.status).toBe(400)
    expect(res.body.error).toContain('内容')
  })

  it('returns 503 on profile update when moderation service is unavailable', async () => {
    mockCheckText.mockResolvedValue({
      pass: false,
      suggest: 'review' as const,
      error: 'network timeout',
    })
    const { token } = createTestUser()

    const res = await api()
      .put('/api/auth/profile')
      .set('Authorization', authHeader(token))
      .send({ nickname: '快乐行者' })

    expect(res.status).toBe(503)
    expect(res.body.error).toBe('内容审核服务暂不可用，请稍后重试')
  })
})

// ── Board cell text moderation ──

describe('PUT /api/boards/:id/cells — text moderation', () => {
  function createBoardForUser(token: string) {
    return api()
      .post('/api/boards')
      .set('Authorization', authHeader(token))
      .send({ title: '测试卡', gridSize: 3 })
  }

  it('allows cell update when text passes', async () => {
    const { token } = createTestUser()
    const boardRes = await createBoardForUser(token)
    const boardId = boardRes.body.data.id

    const cells = Array.from({ length: 9 }, (_, i) => ({
      position: i,
      title: `格子${i}`,
    }))

    const res = await api()
      .put(`/api/boards/${boardId}/cells`)
      .set('Authorization', authHeader(token))
      .send({ cells })

    expect(res.status).toBe(200)
    expect(mockCheckText).toHaveBeenCalled()
  })

  it('blocks cell update when text is risky', async () => {
    const { token } = createTestUser()
    const boardRes = await createBoardForUser(token)
    const boardId = boardRes.body.data.id

    mockCheckText.mockResolvedValue({ pass: false, suggest: 'risky' as const, label: 20002 })

    const cells = [{ position: 0, title: '违规内容' }]
    const res = await api()
      .put(`/api/boards/${boardId}/cells`)
      .set('Authorization', authHeader(token))
      .send({ cells })

    expect(res.status).toBe(400)
    expect(res.body.error).toContain('内容')
  })

  it('returns 503 on cell update when moderation service is unavailable', async () => {
    const { token } = createTestUser()
    const boardRes = await createBoardForUser(token)
    const boardId = boardRes.body.data.id

    mockCheckText.mockResolvedValue({
      pass: false,
      suggest: 'review' as const,
      error: 'network timeout',
    })

    const cells = [{ position: 0, title: '咖啡店' }]
    const res = await api()
      .put(`/api/boards/${boardId}/cells`)
      .set('Authorization', authHeader(token))
      .send({ cells })

    expect(res.status).toBe(503)
    expect(res.body.error).toBe('内容审核服务暂不可用，请稍后重试')
  })
})

describe('POST /api/feedback — text moderation', () => {
  const validFeedback = {
    type: 'bug',
    title: '页面偶发白屏',
    content: '切换页面时偶尔白屏',
  }

  it('returns 400 when feedback text is blocked by moderation', async () => {
    mockCheckText.mockResolvedValue({ pass: false, suggest: 'risky' as const, label: 20001 })
    const { token } = createTestUser()

    const res = await api()
      .post('/api/feedback')
      .set('Authorization', authHeader(token))
      .send(validFeedback)

    expect(res.status).toBe(400)
    expect(res.body.error).toContain('违规')
  })

  it('returns 503 when moderation service is unavailable on feedback submission', async () => {
    mockCheckText.mockResolvedValue({
      pass: false,
      suggest: 'review' as const,
      error: 'network timeout',
    })
    const { token } = createTestUser()

    const res = await api()
      .post('/api/feedback')
      .set('Authorization', authHeader(token))
      .send(validFeedback)

    expect(res.status).toBe(503)
    expect(res.body.error).toBe('内容审核服务暂不可用，请稍后重试')
  })
})

// ── /api/moderation/check input validation ──

describe('POST /api/moderation/check — input validation', () => {
  it('rejects non-string text with 400', async () => {
    const { token } = createTestUser()
    const res = await api()
      .post('/api/moderation/check')
      .set('Authorization', authHeader(token))
      .send({ text: 123 })
    expect(res.status).toBe(400)
    expect(res.body.success).toBe(false)
  })

  it('rejects text exceeding 2500 chars with 400', async () => {
    const { token } = createTestUser()
    const res = await api()
      .post('/api/moderation/check')
      .set('Authorization', authHeader(token))
      .send({ text: 'a'.repeat(2501) })
    expect(res.status).toBe(400)
    expect(res.body.success).toBe(false)
    expect(mockCheckText).not.toHaveBeenCalled()
  })

  it('passes through valid text', async () => {
    const { token } = createTestUser()
    const res = await api()
      .post('/api/moderation/check')
      .set('Authorization', authHeader(token))
      .send({ text: 'hello world' })
    expect(res.status).toBe(200)
    expect(res.body.data.pass).toBe(true)
  })

  it('returns pass=true for empty text without calling moderation', async () => {
    const { token } = createTestUser()
    const res = await api()
      .post('/api/moderation/check')
      .set('Authorization', authHeader(token))
      .send({ text: '   ' })
    expect(res.status).toBe(200)
    expect(res.body.data.pass).toBe(true)
    expect(mockCheckText).not.toHaveBeenCalled()
  })

  it('returns 503 when moderation service is unavailable', async () => {
    mockCheckText.mockResolvedValue({
      pass: false,
      suggest: 'review' as const,
      error: 'network timeout',
    })
    const { token } = createTestUser()
    const res = await api()
      .post('/api/moderation/check')
      .set('Authorization', authHeader(token))
      .send({ text: 'hello world' })
    expect(res.status).toBe(503)
    expect(res.body.success).toBe(false)
    expect(res.body.error).toBe('内容审核服务暂不可用，请稍后重试')
  })
})
