/**
 * Test helpers for generating JWT tokens, creating test users, and binding HTTP servers.
 */
import http from 'http'
import type { RequestListener } from 'http'
import jwt from 'jsonwebtoken'
import supertest from 'supertest'
import { config } from '../src/config'
import { getDb } from '../src/db/database'
import type { JwtPayload } from '../src/middleware/auth'

export interface BoundTestServer {
  server: http.Server
  request: () => ReturnType<typeof supertest>
  close: () => Promise<void>
}

/**
 * Bind an HTTP server explicitly to IPv4 loopback (127.0.0.1, ephemeral port)
 * to avoid supertest's `app.listen(0)` (`::`) vs `127.0.0.1:P` dual-stack port
 * collisions on macOS.
 */
export async function createBoundTestServer(app: RequestListener): Promise<BoundTestServer> {
  const server = http.createServer(app)
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })

  return {
    server,
    request: () => supertest(server),
    close: () =>
      new Promise<void>((resolve, reject) => {
        if (!server.listening) {
          resolve()
          return
        }
        server.close((err) => {
          if (err) reject(err)
          else resolve()
        })
      }),
  }
}

/**
 * Bind an ephemeral IPv4 test server for the duration of `fn`, always closing it afterwards.
 */
export async function withBoundTestServer<T>(
  app: RequestListener,
  fn: (request: ReturnType<typeof supertest>) => Promise<T>,
): Promise<T> {
  const bound = await createBoundTestServer(app)
  try {
    return await fn(bound.request())
  } finally {
    await bound.close()
  }
}

/** Create a test user in the database and return { userId, openid, token }. */
export function createTestUser(openid = 'test-openid-001') {
  const db = getDb()
  const nickname = `测试用户_${openid.slice(-6)}`
  const result = db.prepare('INSERT INTO users (openid, nickname) VALUES (?, ?)').run(openid, nickname)
  const userId = result.lastInsertRowid as number

  const payload: JwtPayload = { userId, openid }
  const token = jwt.sign(payload, config.jwt.secret, { expiresIn: '1h', issuer: 'binwak', audience: 'binwak-client' })

  return { userId, openid, token }
}

/** Generate an expired JWT token. */
export function createExpiredToken(userId = 1, openid = 'test-openid-001') {
  return jwt.sign({ userId, openid }, config.jwt.secret, { expiresIn: '-1s', issuer: 'binwak', audience: 'binwak-client' })
}

/** Authorization header value. */
export function authHeader(token: string) {
  return `Bearer ${token}`
}
