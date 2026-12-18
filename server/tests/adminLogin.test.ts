import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import request from 'supertest'
import bcrypt from 'bcrypt'
import type { Request, Response } from 'express'
import { createApp } from '../src/app'
import { config, parsePort, resolveJwtSecret } from '../src/config'
import {
  requireLoopbackInProduction,
  safeCompareSecret,
  verifyAdminCredentials,
} from '../src/middleware/adminAuth'

const app = createApp()

const ORIGINAL = {
  user: process.env.ADMIN_USERNAME,
  pwd: process.env.ADMIN_PASSWORD,
  hash: process.env.ADMIN_PASSWORD_HASH,
}

function restore() {
  process.env.ADMIN_USERNAME = ORIGINAL.user || ''
  process.env.ADMIN_PASSWORD = ORIGINAL.pwd || ''
  process.env.ADMIN_PASSWORD_HASH = ORIGINAL.hash || ''
  if (!ORIGINAL.user) delete process.env.ADMIN_USERNAME
  if (!ORIGINAL.pwd) delete process.env.ADMIN_PASSWORD
  if (!ORIGINAL.hash) delete process.env.ADMIN_PASSWORD_HASH
}

describe('Admin login', () => {
  beforeEach(() => {
    delete process.env.ADMIN_USERNAME
    delete process.env.ADMIN_PASSWORD
    delete process.env.ADMIN_PASSWORD_HASH
  })
  afterEach(() => restore())

  it('returns 503 when no credentials configured', async () => {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: 'x' })
    expect(res.status).toBe(503)
  })

  it('rejects the placeholder default password from .env.example', async () => {
    process.env.ADMIN_USERNAME = 'admin'
    process.env.ADMIN_PASSWORD = 'change-me-to-a-strong-password'
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: 'change-me-to-a-strong-password' })
    expect(res.status).toBe(503)
  })

  it('accepts plaintext ADMIN_PASSWORD when configured', async () => {
    process.env.ADMIN_USERNAME = 'admin'
    process.env.ADMIN_PASSWORD = 'real-secret-pwd'
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: 'real-secret-pwd' })
    expect(res.status).toBe(200)
    expect(res.body.data.token).toBeDefined()
  })

  it('rejects wrong plaintext password', async () => {
    process.env.ADMIN_USERNAME = 'admin'
    process.env.ADMIN_PASSWORD = 'real-secret-pwd'
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: 'wrong' })
    expect(res.status).toBe(401)
  })

  it('accepts ADMIN_PASSWORD_HASH (bcrypt) when configured', async () => {
    process.env.ADMIN_USERNAME = 'opsuser'
    process.env.ADMIN_PASSWORD_HASH = await bcrypt.hash('hashed-secret', 4)
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'opsuser', password: 'hashed-secret' })
    expect(res.status).toBe(200)
    expect(res.body.data.token).toBeDefined()
  })

  it('rejects wrong password against bcrypt hash', async () => {
    process.env.ADMIN_USERNAME = 'opsuser'
    process.env.ADMIN_PASSWORD_HASH = await bcrypt.hash('hashed-secret', 4)
    const res = await request(app)
      .post('/api/admin/login')
      .send({ username: 'opsuser', password: 'wrong' })
    expect(res.status).toBe(401)
  })

  it('prefers ADMIN_PASSWORD_HASH over ADMIN_PASSWORD when both set', async () => {
    process.env.ADMIN_USERNAME = 'admin'
    process.env.ADMIN_PASSWORD = 'plaintext-only'
    process.env.ADMIN_PASSWORD_HASH = await bcrypt.hash('hash-wins', 4)
    const ok = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: 'hash-wins' })
    expect(ok.status).toBe(200)
    const fail = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: 'plaintext-only' })
    expect(fail.status).toBe(401)
  })

  it('rejects trailing space and >128 char suffix mismatch on plaintext password', async () => {
    const longPrefix = 'a'.repeat(130)
    process.env.ADMIN_USERNAME = 'admin'
    process.env.ADMIN_PASSWORD = `${longPrefix}X`

    const mismatch = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: `${longPrefix}Y` })
    expect(mismatch.status).toBe(401)

    const match = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: `${longPrefix}X` })
    expect(match.status).toBe(200)

    process.env.ADMIN_PASSWORD = 'exact-secret'
    const trailingSpace = await request(app)
      .post('/api/admin/login')
      .send({ username: 'admin', password: 'exact-secret ' })
    expect(trailingSpace.status).toBe(401)
  })
})

describe('safeCompareSecret & verifyAdminCredentials', () => {
  it('handles exact matches, trailing spaces, >128-char secrets, and UTF-8 accurately', () => {
    expect(safeCompareSecret('secret', 'secret')).toBe(true)
    expect(safeCompareSecret('secret', 'secret ')).toBe(false)
    expect(safeCompareSecret('secret ', 'secret')).toBe(false)

    const prefix = 'k'.repeat(140)
    expect(safeCompareSecret(`${prefix}1`, `${prefix}1`)).toBe(true)
    expect(safeCompareSecret(`${prefix}1`, `${prefix}2`)).toBe(false)

    expect(safeCompareSecret('密码🔐城市漫步', '密码🔐城市漫步')).toBe(true)
    expect(safeCompareSecret('密码🔐城市漫步', '密码🔐城市漫步 ')).toBe(false)
    expect(safeCompareSecret('密码🔐城市漫步', '密码🔑城市漫步')).toBe(false)
  })

  it('verifies username and password together via verifyAdminCredentials', async () => {
    const creds = {
      username: '管理员-ops',
      passwordHash: null,
      passwordPlain: `${'p'.repeat(135)}-tail`,
    }
    expect(await verifyAdminCredentials('管理员-ops', `${'p'.repeat(135)}-tail`, creds)).toBe(true)
    expect(await verifyAdminCredentials('管理员-ops ', `${'p'.repeat(135)}-tail`, creds)).toBe(false)
    expect(await verifyAdminCredentials('管理员-ops', `${'p'.repeat(135)}-diff`, creds)).toBe(false)
  })
})

describe('requireLoopbackInProduction', () => {
  const originalNodeEnv = process.env.NODE_ENV

  afterEach(() => {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalNodeEnv
  })

  function invoke(headers: Record<string, string | undefined>, remoteAddress?: string) {
    const req = {
      headers,
      socket: { remoteAddress },
    } as unknown as Request
    const json = vi.fn()
    const status = vi.fn(() => ({ json }))
    const res = { status } as unknown as Response
    const next = vi.fn()
    requireLoopbackInProduction(req, res, next)
    return { status, json, next }
  }

  it('calls next() in non-production even for non-loopback or forwarded requests', () => {
    process.env.NODE_ENV = 'test'
    const { status, next } = invoke({ 'x-forwarded-for': '203.0.113.10' }, '10.0.0.5')
    expect(next).toHaveBeenCalledTimes(1)
    expect(status).not.toHaveBeenCalled()
  })

  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])(
    'allows direct loopback %s in production when no proxy headers are present',
    (remoteAddress) => {
      process.env.NODE_ENV = 'production'
      const { status, next } = invoke({}, remoteAddress)
      expect(next).toHaveBeenCalledTimes(1)
      expect(status).not.toHaveBeenCalled()
    },
  )

  it('rejects requests with x-forwarded-for in production with 403', () => {
    process.env.NODE_ENV = 'production'
    const { status, json, next } = invoke({ 'x-forwarded-for': '203.0.113.10' }, '127.0.0.1')
    expect(next).not.toHaveBeenCalled()
    expect(status).toHaveBeenCalledWith(403)
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ success: false }))
  })

  it('rejects requests with x-real-ip in production with 403', () => {
    process.env.NODE_ENV = 'production'
    const { status, next } = invoke({ 'x-real-ip': '203.0.113.10' }, '::1')
    expect(next).not.toHaveBeenCalled()
    expect(status).toHaveBeenCalledWith(403)
  })

  it('rejects non-loopback remoteAddress in production with 403', () => {
    process.env.NODE_ENV = 'production'
    const { status, next } = invoke({}, '192.168.1.42')
    expect(next).not.toHaveBeenCalled()
    expect(status).toHaveBeenCalledWith(403)

    const missing = invoke({}, undefined)
    expect(missing.next).not.toHaveBeenCalled()
    expect(missing.status).toHaveBeenCalledWith(403)
  })
})

describe('config validation and storage path unification', () => {
  it('validates PORT strictly within 1..65535', () => {
    expect(parsePort(undefined)).toBe(3000)
    expect(parsePort('')).toBe(3000)
    expect(parsePort('1')).toBe(1)
    expect(parsePort('8080')).toBe(8080)
    expect(parsePort('65535')).toBe(65535)

    for (const bad of ['NaN', 'abc', '0', '-1', '65536', '3000abc', '3000.5']) {
      expect(() => parsePort(bad)).toThrow(/Invalid PORT/)
    }
  })

  it('rejects missing or placeholder JWT secrets in production', () => {
    expect(() => resolveJwtSecret('JWT_SECRET', undefined, 'production', 'dev-secret-change-me')).toThrow(/JWT_SECRET/)
    expect(() => resolveJwtSecret('JWT_SECRET', 'change-me-to-a-random-secret', 'production', 'dev-secret-change-me')).toThrow(/placeholder/i)
    expect(() => resolveJwtSecret('JWT_REFRESH_SECRET', 'change-me-to-another-random-secret', 'production', 'dev-refresh-secret-change-me')).toThrow(/placeholder/i)
    expect(resolveJwtSecret('JWT_SECRET', 'a-real-random-prod-secret-999', 'production', 'dev-secret-change-me')).toBe('a-real-random-prod-secret-999')
    expect(resolveJwtSecret('JWT_SECRET', undefined, 'development', 'dev-secret-change-me')).toBe('dev-secret-change-me')
  })

  it('keeps config.uploadDir and config.storage.localDir synchronized in both directions', () => {
    const original = config.storage.localDir
    try {
      config.uploadDir = '/tmp/binwak-via-upload-dir'
      expect(config.storage.localDir).toBe('/tmp/binwak-via-upload-dir')
      expect(config.uploadDir).toBe('/tmp/binwak-via-upload-dir')

      config.storage.localDir = '/tmp/binwak-via-local-dir'
      expect(config.uploadDir).toBe('/tmp/binwak-via-local-dir')
      expect(config.storage.localDir).toBe('/tmp/binwak-via-local-dir')
    } finally {
      config.storage.localDir = original
    }
  })
})
