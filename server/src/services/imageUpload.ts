/**
 * Shared image-upload plumbing.
 *
 * Three routes (`upload`, `illustrations`, admin word-bank illustration) all
 * configured an identical multer disk storage + file filter and re-implemented
 * the same illustration upsert. This module is the single source of truth so a
 * fix (e.g. allowed types, key naming, upsert semantics) only has to be made
 * once. Size limits legitimately differ per route, so they are an explicit
 * parameter rather than a hard-coded constant.
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import multer from 'multer'
import type { Database } from 'better-sqlite3'
import { config } from '../config'
import { cleanupFiles, prepareImageForStorage } from './imageProcessing'
import { checkImage, checkImageSync } from './moderation'
import { getStorage } from './storage'

const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
}

const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

export type ImageUploadErrorCode =
  | 'INVALID_FORMAT'
  | 'PROCESSING_FAILED'
  | 'MODERATION_BLOCKED'
  | 'STORAGE_FAILED'

export class ImageUploadError extends Error {
  readonly statusCode: number
  readonly code: ImageUploadErrorCode

  constructor(code: ImageUploadErrorCode, message: string, statusCode: number) {
    super(message)
    this.name = 'ImageUploadError'
    this.code = code
    this.statusCode = statusCode
  }
}

export interface ProcessAndStoreImageOptions {
  file: Express.Multer.File
  /** Full storage key or builder receiving the normalized filename (e.g. `<hex>.jpg`). */
  storageKey: string | ((fileName: string) => string)
  /** Optional WeChat openid; when provided, submits non-blocking async image check after storage. */
  openid?: string
  /** Optional custom message when image format or magic-bytes validation fails. */
  onUnsupportedFormat?: string
}

export interface ProcessAndStoreImageResult {
  storageKey: string
  url: string
  contentType: string
}

export function resolveUploadedFilePath(file: Express.Multer.File): string {
  return file.path || path.join(config.uploadDir, file.filename)
}

export async function cleanupUploadedFile(file?: Express.Multer.File): Promise<void> {
  if (!file) return
  await cleanupFiles([resolveUploadedFilePath(file)])
}

/**
 * Build a multer instance that stores uploads to the local temp dir with a
 * random, MIME-derived filename (ignoring the client-supplied extension) and
 * rejects non-image types with a 400 statusCode error.
 */
export function imageMulter(options: { maxBytes: number }): multer.Multer {
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      if (!fs.existsSync(config.uploadDir)) {
        fs.mkdirSync(config.uploadDir, { recursive: true })
      }
      cb(null, config.uploadDir)
    },
    filename: (_req, file, cb) => {
      const ext = MIME_TO_EXT[file.mimetype] || '.jpg'
      cb(null, `${crypto.randomBytes(16).toString('hex')}${ext}`)
    },
  })

  return multer({
    storage,
    limits: { fileSize: options.maxBytes },
    fileFilter: (_req, file, cb) => {
      if (ACCEPTED_IMAGE_TYPES.includes(file.mimetype)) {
        cb(null, true)
      } else {
        const err = new Error('只支持 JPG/PNG/WebP/GIF 格式') as Error & { statusCode?: number }
        err.statusCode = 400
        cb(err)
      }
    },
  })
}

/**
 * Normalize, moderate, and store an uploaded image, always cleaning up Multer
 * and intermediate temp files in `finally`.
 */
export async function processAndStoreImage(
  options: ProcessAndStoreImageOptions,
): Promise<ProcessAndStoreImageResult> {
  const tempFilePath = resolveUploadedFilePath(options.file)
  let preparedImage: Awaited<ReturnType<typeof prepareImageForStorage>> | null = null
  let saved = false

  try {
    try {
      preparedImage = await prepareImageForStorage(tempFilePath, options.file.mimetype)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (
        message.includes('does not match declared type') ||
        message.includes('Unsupported image mime type')
      ) {
        throw new ImageUploadError(
          'INVALID_FORMAT',
          options.onUnsupportedFormat ?? '图片格式不支持或文件已损坏',
          400,
        )
      }
      console.error('[Upload] Image normalization error:', err)
      throw new ImageUploadError('PROCESSING_FAILED', '图片处理失败', 500)
    }

    const imageCheckResult = await checkImageSync(preparedImage.filePath)
    if (!imageCheckResult.pass) {
      console.warn('[Upload] Image rejected by moderation:', imageCheckResult)
      throw new ImageUploadError('MODERATION_BLOCKED', '图片内容不合规，请更换图片', 400)
    }

    const storageDriver = getStorage()
    const targetKey = typeof options.storageKey === 'function'
      ? options.storageKey(preparedImage.fileName)
      : options.storageKey

    let storageResult
    try {
      storageResult = await storageDriver.saveAs(preparedImage.filePath, targetKey)
      saved = true
    } catch (err) {
      console.error('[Upload] Storage save error:', err)
      throw new ImageUploadError('STORAGE_FAILED', '文件存储失败', 500)
    }

    const url = storageDriver.getImageUrl(storageResult.key)
    const ext = path.extname(preparedImage.fileName).toLowerCase()
    const contentType = EXT_TO_CONTENT_TYPE[ext] || 'image/jpeg'

    if (options.openid) {
      checkImage(options.openid, url, 4).catch((err) => {
        console.warn('[Upload] Image moderation submission failed:', err?.message)
      })
    }

    return {
      storageKey: storageResult.key,
      url,
      contentType,
    }
  } finally {
    if (saved) {
      const leftover = preparedImage ? [...preparedImage.cleanupPaths] : []
      if (preparedImage && path.resolve(tempFilePath) !== path.resolve(preparedImage.filePath)) {
        leftover.push(tempFilePath)
      }
      await cleanupFiles(leftover)
    } else {
      const toCleanup = [tempFilePath]
      if (preparedImage) {
        toCleanup.push(preparedImage.filePath, ...preparedImage.cleanupPaths)
      }
      await cleanupFiles(toCleanup)
    }
  }
}

/**
 * Upsert an illustration reference for (word, userId) and report its former key.
 * Keep old and failed-write objects. A later board write may still attach these
 * shareable keys, so a reference scan cannot make inline deletion safe.
 */
export function upsertIllustration(
  db: Database,
  word: string,
  userId: number,
  imageKey: string,
): { previousKey: string | null } {
  const existing = db
    .prepare('SELECT image_path FROM illustrations WHERE word = ? AND user_id = ?')
    .get(word, userId) as { image_path: string } | undefined

  db.prepare(`
    INSERT INTO illustrations (word, user_id, image_path)
    VALUES (?, ?, ?)
    ON CONFLICT(word, user_id) DO UPDATE SET
      image_path = excluded.image_path,
      created_at = CURRENT_TIMESTAMP
  `).run(word, userId, imageKey)

  return { previousKey: existing?.image_path || null }
}
