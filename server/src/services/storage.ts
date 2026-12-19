/**
 * Storage abstraction layer
 *
 * Supports local filesystem and OSS (Alibaba Cloud).
 * Set STORAGE_DRIVER=oss in env to enable OSS.
 *
 * Note: OSS driver requires `ali-oss` package:
 *   npm install ali-oss @types/ali-oss
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { config } from '../config'

export interface StorageResult {
  /** Storage key (filename for local, object key for OSS). Build display URLs
   *  via getImageUrl(key) — never store a plain URL (private bucket needs signing). */
  key: string
}

export interface StorageDriver {
  save(filePath: string, fileName: string): Promise<StorageResult>
  /** Save with an explicit object key (no prefix prepending) */
  saveAs(filePath: string, objectKey: string): Promise<StorageResult>
  /** Copy an object to a new key */
  copy(srcKey: string, destKey: string): Promise<void>
  delete(key: string): Promise<void>
  /**
   * URL the client can use to display a stored image. The driver decides
   * whether signing is needed (OSS always signs since photos are private;
   * local returns a plain path), so callers never deal with bucket visibility.
   * This is the ONLY public way to obtain a URL — drivers keep their plain /
   * signed URL builders private so callers can't accidentally leak an
   * unsigned URL for a private object.
   */
  getImageUrl(key: string): string
}

/**
 * Reject keys that would escape the storage namespace.
 * Used by all drivers (especially LocalDriver where keys map to fs paths).
 * Throws on null bytes, absolute paths, or `..` segments.
 */
export function validateStorageKey(key: string): void {
  if (typeof key !== 'string' || key.length === 0) {
    throw new Error('Invalid storage key: must be non-empty string')
  }
  if (key.includes('\0')) {
    throw new Error('Invalid storage key: null byte')
  }
  if (path.isAbsolute(key)) {
    throw new Error('Invalid storage key: absolute path')
  }
  // Reject any `..` segment in either POSIX or Windows form.
  const segments = key.split(/[/\\]+/)
  if (segments.some((s) => s === '..')) {
    throw new Error('Invalid storage key: path traversal')
  }
}

/**
 * Assert that resolving `key` under `rootDir` stays strictly inside `rootDir`.
 * Defense-in-depth alongside `validateStorageKey`.
 */
export function assertPathContained(rootDir: string, key: string): string {
  const root = path.resolve(rootDir)
  const resolved = path.resolve(root, key)
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep
  if (!resolved.startsWith(rootPrefix)) {
    throw new Error('Invalid storage path')
  }
  return resolved
}

const LOCAL_SIGNED_URL_TTL_SECONDS = 3600
const LOCAL_FILE_HMAC_DOMAIN = 'local-file-v1'

/**
 * Public asset prefixes that may be served directly under `/uploads/<prefix>`.
 * Private check-in photos (`photos/`) are intentionally excluded so they require
 * a time-limited HMAC signature when running on the local storage driver.
 */
export function isPublicStorageKey(key: string): boolean {
  return key.startsWith('illustrations/') || key.startsWith('templates/')
}

export function signLocalFileUrl(key: string, ttlSeconds = LOCAL_SIGNED_URL_TTL_SECONDS): string {
  validateStorageKey(key)
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds
  const sig = crypto
    .createHmac('sha256', config.jwt.secret)
    .update(`${LOCAL_FILE_HMAC_DOMAIN}:${key}:${exp}`)
    .digest('hex')
  const encodedKey = key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `/api/upload/file/${encodedKey}?exp=${exp}&sig=${sig}`
}

export function verifyLocalFileSignature(
  key: string,
  expRaw: string,
  sigRaw: string,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  try {
    validateStorageKey(key)
  } catch {
    return false
  }
  if (!/^\d+$/.test(expRaw) || !/^[0-9a-f]{64}$/i.test(sigRaw)) {
    return false
  }
  const exp = Number(expRaw)
  if (!Number.isSafeInteger(exp) || exp < nowSec) {
    return false
  }
  const expected = crypto
    .createHmac('sha256', config.jwt.secret)
    .update(`${LOCAL_FILE_HMAC_DOMAIN}:${key}:${exp}`)
    .digest('hex')
  const expectedBuf = Buffer.from(expected, 'hex')
  const actualBuf = Buffer.from(sigRaw, 'hex')
  if (expectedBuf.length !== actualBuf.length) {
    return false
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf)
}

// ── Local storage driver ──
export class LocalDriver implements StorageDriver {
  private resolveTargetPath(key: string): string {
    validateStorageKey(key)
    return assertPathContained(config.storage.localDir, key)
  }

  async save(filePath: string, fileName: string): Promise<StorageResult> {
    const targetPath = this.resolveTargetPath(fileName)
    if (path.resolve(filePath) !== targetPath) {
      await fs.promises.mkdir(path.dirname(targetPath), { recursive: true })
      await fs.promises.rename(filePath, targetPath)
    }
    return {
      key: fileName,
    }
  }

  async saveAs(filePath: string, objectKey: string): Promise<StorageResult> {
    const targetPath = this.resolveTargetPath(objectKey)
    const targetDir = path.dirname(targetPath)
    await fs.promises.mkdir(targetDir, { recursive: true })
    if (path.resolve(filePath) !== targetPath) {
      await fs.promises.rename(filePath, targetPath)
    }
    return {
      key: objectKey,
    }
  }

  async delete(key: string): Promise<void> {
    let filePath: string
    try {
      filePath = this.resolveTargetPath(key)
    } catch {
      return // Silently drop malformed keys rather than touch the filesystem
    }
    await fs.promises.unlink(filePath).catch(() => {})
  }

  async copy(srcKey: string, destKey: string): Promise<void> {
    const srcPath = this.resolveTargetPath(srcKey)
    const destPath = this.resolveTargetPath(destKey)
    await fs.promises.mkdir(path.dirname(destPath), { recursive: true })
    await fs.promises.copyFile(srcPath, destPath)
  }

  private getUrl(key: string): string {
    return `/uploads/${key}`
  }

  // Public asset prefixes (`illustrations/`, `templates/`) are served directly
  // under `/uploads/`; private keys (`photos/`, etc.) receive a time-limited
  // HMAC-signed URL handled by GET /api/upload/file.
  getImageUrl(key: string): string {
    if (isPublicStorageKey(key)) {
      return this.getUrl(key)
    }
    return signLocalFileUrl(key)
  }
}

// ── OSS storage driver ──
class OSSDriver implements StorageDriver {
  private client: any = null

  private getClient() {
    if (!this.client) {
      // Lazy require to avoid mandatory dependency
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const OSS = require('ali-oss')
        this.client = new OSS({
          region: config.storage.oss.region,
          bucket: config.storage.oss.bucket,
          accessKeyId: config.storage.oss.accessKeyId,
          accessKeySecret: config.storage.oss.accessKeySecret,
        })
      } catch {
        throw new Error('ali-oss package not installed. Run: npm install ali-oss')
      }
    }
    return this.client
  }

  // Headers for long-term caching (uploaded images are immutable)
  private static UPLOAD_HEADERS = {
    'Cache-Control': 'public, max-age=31536000, immutable',
  }

  async save(filePath: string, fileName: string): Promise<StorageResult> {
    const client = this.getClient()
    const objectKey = `${config.storage.oss.prefix}${fileName}`
    await client.put(objectKey, filePath, { headers: OSSDriver.UPLOAD_HEADERS })

    // Delete local temp file after upload
    fs.unlink(filePath, () => {})

    return {
      key: objectKey,
    }
  }

  async saveAs(filePath: string, objectKey: string): Promise<StorageResult> {
    validateStorageKey(objectKey)
    const client = this.getClient()
    await client.put(objectKey, filePath, { headers: OSSDriver.UPLOAD_HEADERS })
    fs.unlink(filePath, () => {})
    return {
      key: objectKey,
    }
  }

  async delete(key: string): Promise<void> {
    try {
      validateStorageKey(key)
      const client = this.getClient()
      await client.delete(key)
    } catch {
      // Ignore delete errors (file may not exist)
    }
  }

  async copy(srcKey: string, destKey: string): Promise<void> {
    validateStorageKey(srcKey)
    validateStorageKey(destKey)
    const client = this.getClient()
    await client.copy(destKey, srcKey)
  }

  private getUrl(key: string): string {
    validateStorageKey(key)
    if (config.storage.oss.cdnDomain) {
      return `https://${config.storage.oss.cdnDomain}/${key}`
    }
    return `https://${config.storage.oss.bucket}.${config.storage.oss.region}.aliyuncs.com/${key}`
  }

  private getPresignedUrl(key: string, expiresSeconds = 3600): string {
    validateStorageKey(key)
    const client = this.getClient()
    // ali-oss signatureUrl ignores `secure` option in some versions, so we force https manually
    const url = client.signatureUrl(key, { expires: expiresSeconds })
    return url.replace(/^http:\/\//, 'https://')
  }

  // Uploaded photos are private user content, so view URLs are always
  // time-limited signed URLs.
  getImageUrl(key: string): string {
    return this.getPresignedUrl(key, 3600)
  }
}

// ── Export singleton based on config ──
let _storage: StorageDriver | null = null

export function getStorage(): StorageDriver {
  if (!_storage) {
    if (config.storage.driver === 'oss') {
      console.log('[Storage] Using OSS driver')
      _storage = new OSSDriver()
    } else {
      console.log('[Storage] Using local driver')
      _storage = new LocalDriver()
    }
  }
  return _storage
}
