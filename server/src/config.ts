import dotenv from 'dotenv'
import path from 'path'

dotenv.config()

const serverRoot = process.cwd()

const FORBIDDEN_JWT_SECRETS = new Set([
  'change-me-to-a-random-secret',
  'change-me-to-another-random-secret',
  'dev-secret-change-me',
  'dev-refresh-secret-change-me',
])

export function parsePort(raw: string | undefined): number {
  const normalized = raw === undefined || raw === '' ? '3000' : raw.trim()
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`FATAL: Invalid PORT "${raw}". Must be an integer between 1 and 65535.`)
  }
  const port = Number(normalized)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`FATAL: Invalid PORT "${raw}". Must be an integer between 1 and 65535.`)
  }
  return port
}

export function resolveJwtSecret(
  envName: 'JWT_SECRET' | 'JWT_REFRESH_SECRET',
  raw: string | undefined,
  nodeEnv: string,
  devFallback: string,
): string {
  const trimmed = raw?.trim()
  if (nodeEnv === 'production') {
    if (!trimmed) {
      throw new Error(`FATAL: ${envName} must be set in production`)
    }
    if (FORBIDDEN_JWT_SECRETS.has(trimmed)) {
      throw new Error(`FATAL: ${envName} must not use a placeholder value in production`)
    }
    return trimmed
  }
  return trimmed || devFallback
}

const nodeEnv = process.env.NODE_ENV || 'development'

const storageConfig = {
  // 'local' | 'oss'
  driver: (process.env.STORAGE_DRIVER || 'local') as 'local' | 'oss',

  localDir: path.resolve(serverRoot, 'uploads'),

  // OSS config (required when driver = 'oss')
  oss: {
    region: process.env.OSS_REGION || '',
    bucket: process.env.OSS_BUCKET || '',
    accessKeyId: process.env.OSS_ACCESS_KEY_ID || '',
    accessKeySecret: process.env.OSS_ACCESS_KEY_SECRET || '',
    cdnDomain: process.env.OSS_CDN_DOMAIN || '',
    prefix: process.env.OSS_PREFIX || 'uploads/',
  },
}

export const config = {
  port: parsePort(process.env.PORT),
  nodeEnv,

  jwt: {
    secret: resolveJwtSecret('JWT_SECRET', process.env.JWT_SECRET, nodeEnv, 'dev-secret-change-me'),
    expiresIn: process.env.JWT_EXPIRES_IN || '2h',
    refreshSecret: resolveJwtSecret(
      'JWT_REFRESH_SECRET',
      process.env.JWT_REFRESH_SECRET,
      nodeEnv,
      'dev-refresh-secret-change-me',
    ),
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',
  },

  wx: {
    appId: process.env.WX_APPID || '',
    secret: process.env.WX_SECRET || '',
  },

  // Storage configuration
  storage: storageConfig,

  github: {
    token: process.env.GH_ISSUES_TOKEN || '',
    repo: process.env.GH_ISSUES_REPO || '',
  },

  features: {
    // Public template plaza API gate. Defaults to false in dev/prod to stay
    // aligned with the client's ENABLE_PLAZA flag; defaults to true in test so
    // plaza unit tests run without extra env setup.
    enablePlaza:
      process.env.ENABLE_PLAZA !== undefined
        ? process.env.ENABLE_PLAZA.trim().toLowerCase() === 'true'
        : nodeEnv === 'test',
  },

  get uploadDir(): string {
    return storageConfig.localDir
  },
  set uploadDir(dir: string) {
    storageConfig.localDir = dir
  },

  // Database file. Honours DB_PATH so local testing can point at a throwaway
  // location — set DB_PATH=:memory: to get a fresh, empty database on every
  // server start (nothing is written to disk, nothing to clean up).
  dbPath: process.env.DB_PATH || path.resolve(serverRoot, 'data/bingo.db'),
}
