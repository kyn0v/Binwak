import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import multer from 'multer'
import { createApp } from '../src/app'
import { config } from '../src/config'
import { errorHandler } from '../src/middleware/errorHandler'
import { traceIdMiddleware } from '../src/middleware/traceId'
import { logger } from '../src/services/logger'
import { getAccessToken, resetTokenCache } from '../src/services/moderation'
import { code2Session } from '../src/services/wechat'
import {
  authHeader,
  createBoundTestServer,
  createTestUser,
  withBoundTestServer,
  type BoundTestServer,
} from './helpers'

// Regression test for outbound-failure handling. The POST /api/feedback handler
// performs an outbound GitHub `fetch` to create an issue. When that fetch
// rejects (network down, DNS failure, timeout), the request must NOT hang and
// must NOT leak a raw stack trace: the handler catches the rejection locally and
// returns a structured 502 (bad upstream gateway). Express 5 would also forward
// an uncaught async rejection to the global errorHandler as a 500, but the
// local catch gives a more accurate status and message for an upstream failure.

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const app = createApp()
let boundServer: BoundTestServer
const originalGitHubToken = config.github.token
const originalGitHubRepo = config.github.repo

beforeAll(async () => {
  boundServer = await createBoundTestServer(app)
})

afterAll(async () => {
  await boundServer?.close()
})

function mockModerationPass() {
  fetchMock
    .mockResolvedValueOnce({
      json: async () => ({ access_token: 'wx-token', expires_in: 7200 }),
    })
    .mockResolvedValueOnce({
      json: async () => ({ errcode: 0, result: { suggest: 'pass', label: 100 } }),
    })
}

describe('async error forwarding', () => {
  beforeEach(() => {
    resetTokenCache()
    fetchMock.mockReset()
    config.github.token = 'test-gh-token'
    config.github.repo = 'test-owner/test-repo'
  })

  afterEach(() => {
    config.github.token = originalGitHubToken
    config.github.repo = originalGitHubRepo
  })

  it('handles an outbound GitHub fetch rejection with a structured 502 (not a hang)', async () => {
    const { token } = createTestUser('async-err-openid')
    mockModerationPass()
    // The GitHub issue-creation fetch rejects: the handler catches it locally
    // and responds with a 502 instead of hanging or leaking a stack trace.
    fetchMock.mockRejectedValueOnce(new Error('network down'))

    const res = await boundServer.request()
      .post('/api/feedback')
      .set('Authorization', authHeader(token))
      .send({ type: 'bug', title: '标题', content: '内容内容' })

    expect(res.status).toBe(502)
    expect(res.body.success).toBe(false)
  })
})

describe('errorHandler status classification', () => {
  const originalNodeEnv = process.env.NODE_ENV

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalNodeEnv
  })

  function buildErrorApp() {
    const testApp = express()
    testApp.use(traceIdMiddleware)
    testApp.use(express.json())
    testApp.post('/json', (req, res) => {
      res.json({ ok: true, body: req.body })
    })
    testApp.get('/multer-size', (_req, _res, next) => {
      next(new multer.MulterError('LIMIT_FILE_SIZE'))
    })
    testApp.get('/multer-other', (_req, _res, next) => {
      next(new multer.MulterError('LIMIT_UNEXPECTED_FILE'))
    })
    testApp.get('/filter-reject', (_req, _res, next) => {
      const err = Object.assign(new Error('只支持 JPG/PNG/WebP/GIF 格式'), { statusCode: 400 })
      next(err)
    })
    testApp.get('/client-415', (_req, _res, next) => {
      const err = Object.assign(new Error('不支持的媒体类型'), { status: 415 })
      next(err)
    })
    testApp.get('/boom', (_req, _res, next) => {
      next(new Error('sensitive internal db failure'))
    })
    testApp.use(errorHandler)
    return testApp
  }

  it('maps MulterError LIMIT_FILE_SIZE to 413 and other MulterError to 400', async () => {
    const testApp = buildErrorApp()

    await withBoundTestServer(testApp, async (req) => {
      const tooLarge = await req.get('/multer-size')
      expect(tooLarge.status).toBe(413)
      expect(tooLarge.body.success).toBe(false)
      expect(tooLarge.body.traceId).toBeTruthy()

      const unexpected = await req.get('/multer-other')
      expect(unexpected.status).toBe(400)
      expect(unexpected.body.success).toBe(false)
      expect(unexpected.body.traceId).toBeTruthy()
    })
  })

  it('returns 400 for malformed JSON request bodies', async () => {
    const testApp = buildErrorApp()
    await withBoundTestServer(testApp, async (req) => {
      const res = await req
        .post('/json')
        .set('Content-Type', 'application/json')
        .send('{"broken":')

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
      expect(res.body.traceId).toBeTruthy()
    })
  })

  it('returns explicit 4xx status and message for file-filter and client errors', async () => {
    const testApp = buildErrorApp()

    await withBoundTestServer(testApp, async (req) => {
      const filterRes = await req.get('/filter-reject')
      expect(filterRes.status).toBe(400)
      expect(filterRes.body).toMatchObject({
        success: false,
        error: '只支持 JPG/PNG/WebP/GIF 格式',
      })

      const mediaRes = await req.get('/client-415')
      expect(mediaRes.status).toBe(415)
      expect(mediaRes.body).toMatchObject({
        success: false,
        error: '不支持的媒体类型',
      })
    })
  })

  it('logs unexpected 5xx errors with traceId and hides internal message in production', async () => {
    const testApp = buildErrorApp()
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => {})

    process.env.NODE_ENV = 'production'
    await withBoundTestServer(testApp, async (req) => {
      const prodRes = await req.get('/boom')
      expect(prodRes.status).toBe(500)
      expect(prodRes.body.success).toBe(false)
      expect(prodRes.body.error).toBe('服务器内部错误')
      expect(prodRes.body.traceId).toBeTruthy()
      expect(errorSpy).toHaveBeenCalledWith(
        'sensitive internal db failure',
        expect.objectContaining({ traceId: prodRes.body.traceId, stack: undefined }),
      )
    })
  })
})

describe('WeChat fetch timeout & access_token deduplication', () => {
  beforeEach(() => {
    resetTokenCache()
    fetchMock.mockReset()
  })

  it('passes AbortSignal timeout on outbound WeChat fetches', async () => {
    fetchMock.mockResolvedValueOnce({
      json: async () => ({ openid: 'o1', session_key: 's1' }),
    })
    await code2Session('test-code')
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)

    fetchMock.mockResolvedValueOnce({
      json: async () => ({ access_token: 'tok-1', expires_in: 7200 }),
    })
    await getAccessToken()
    expect(fetchMock.mock.calls[1][1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('deduplicates concurrent getAccessToken() calls and recovers after failure', async () => {
    let resolveFetch!: (val: unknown) => void
    fetchMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveFetch = resolve }),
    )

    const p1 = getAccessToken()
    const p2 = getAccessToken()
    const p3 = getAccessToken()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    resolveFetch({ json: async () => ({ access_token: 'shared-tok', expires_in: 7200 }) })
    await expect(Promise.all([p1, p2, p3])).resolves.toEqual(['shared-tok', 'shared-tok', 'shared-tok'])

    // Verify failure clears in-flight promise so next call can retry
    resetTokenCache()
    fetchMock.mockRejectedValueOnce(new Error('temporary network error'))
    await expect(Promise.all([getAccessToken(), getAccessToken()])).rejects.toThrow('temporary network error')
    expect(fetchMock).toHaveBeenCalledTimes(2)

    fetchMock.mockResolvedValueOnce({
      json: async () => ({ access_token: 'recovered-tok', expires_in: 7200 }),
    })
    await expect(getAccessToken()).resolves.toBe('recovered-tok')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})
