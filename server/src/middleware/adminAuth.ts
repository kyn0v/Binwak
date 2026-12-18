/**
 * Admin authentication middleware
 *
 * Uses separate env-var based credentials (ADMIN_USERNAME / ADMIN_PASSWORD).
 * Issues JWT tokens with audience 'binwak-admin' to distinguish from
 * regular user tokens.
 *
 * Password may be supplied as either:
 *   - ADMIN_PASSWORD_HASH = a bcrypt hash (recommended for production), or
 *   - ADMIN_PASSWORD      = a plaintext password (dev / quick-start only)
 *
 * The well-known placeholder value `change-me-to-a-strong-password`
 * (shipped in .env.example) is rejected so deployments can't accidentally
 * boot with the default.
 */
import { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import bcrypt from 'bcrypt'
import crypto from 'crypto'
import { config } from '../config'

export interface AdminPayload {
  role: 'admin'
  username: string
}

declare global {
  namespace Express {
    interface Request {
      admin?: AdminPayload
    }
  }
}

const ADMIN_AUDIENCE = 'binwak-admin'
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const FORBIDDEN_DEFAULTS = new Set([
  'change-me-to-a-strong-password',
  'changeme',
  'admin',
  'password',
])

export interface AdminCredentials {
  username: string
  passwordHash: string | null
  passwordPlain: string | null
}

/**
 * Constant-time string comparison using fixed-length SHA-256 digests so
 * trailing spaces, secrets longer than 128 chars, and multi-byte UTF-8
 * characters are all compared accurately without leaking length or timing.
 */
export function safeCompareSecret(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest()
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest()
  return crypto.timingSafeEqual(digestA, digestB)
}

export function getAdminCredentials(): AdminCredentials {
  const username = process.env.ADMIN_USERNAME || ''
  const passwordHash = process.env.ADMIN_PASSWORD_HASH || ''
  const passwordPlain = process.env.ADMIN_PASSWORD || ''
  return {
    username,
    passwordHash: passwordHash || null,
    passwordPlain: passwordPlain && !FORBIDDEN_DEFAULTS.has(passwordPlain) ? passwordPlain : null,
  }
}

/** Returns true when the supplied password matches the configured admin secret. */
export async function verifyAdminPassword(input: string, creds: AdminCredentials): Promise<boolean> {
  if (creds.passwordHash) {
    try {
      return await bcrypt.compare(input, creds.passwordHash)
    } catch {
      return false
    }
  }
  if (creds.passwordPlain) {
    return safeCompareSecret(input, creds.passwordPlain)
  }
  return false
}

/** Returns true when both username and password match the configured admin credentials. */
export async function verifyAdminCredentials(
  username: string,
  password: string,
  creds: AdminCredentials,
): Promise<boolean> {
  if (!creds.username) return false
  const usernameMatch = safeCompareSecret(username, creds.username)
  const passwordMatch = await verifyAdminPassword(password, creds)
  return usernameMatch && passwordMatch
}

/**
 * Restricts `/api/admin` to direct loopback connections in production.
 * Rejects any request carrying proxy forwarding headers or originating from
 * a non-loopback socket address.
 */
export function requireLoopbackInProduction(req: Request, res: Response, next: NextFunction): void {
  if (process.env.NODE_ENV !== 'production') {
    next()
    return
  }

  const hasProxyHeaders =
    req.headers['x-forwarded-for'] !== undefined ||
    req.headers['x-real-ip'] !== undefined
  const remoteAddress = req.socket?.remoteAddress || ''

  if (hasProxyHeaders || !LOOPBACK_ADDRESSES.has(remoteAddress)) {
    res.status(403).json({ success: false, error: '管理接口仅允许本机回环访问' })
    return
  }

  next()
}

export function generateAdminToken(username: string): string {
  return jwt.sign(
    { role: 'admin', username } as AdminPayload,
    config.jwt.secret,
    { expiresIn: '8h', issuer: 'binwak', audience: ADMIN_AUDIENCE } as jwt.SignOptions,
  )
}

export function adminAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ success: false, error: '未提供管理员 token' })
    return
  }

  const token = authHeader.slice(7)

  try {
    const payload = jwt.verify(token, config.jwt.secret, {
      issuer: 'binwak',
      audience: ADMIN_AUDIENCE,
    }) as AdminPayload

    if (payload.role !== 'admin') {
      res.status(403).json({ success: false, error: '权限不足' })
      return
    }
    req.admin = payload
    next()
  } catch {
    res.status(401).json({ success: false, error: '管理员 token 无效或已过期' })
  }
}
