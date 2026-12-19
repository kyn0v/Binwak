import crypto from 'crypto'
import path from 'path'
import { Router, Request, Response } from 'express'
import { config } from '../config'
import { getDb } from '../db/database'
import { authMiddleware } from '../middleware/auth'
import { asyncRoute } from '../middleware/asyncRoute'
import {
  assertPathContained,
  getStorage,
  validateStorageKey,
  verifyLocalFileSignature,
} from '../services/storage'
import {
  ImageUploadError,
  cleanupUploadedFile,
  imageMulter,
  processAndStoreImage,
} from '../services/imageUpload'
import { deleteUnreferencedMedia } from '../services/mediaReferences'
import type { UploadResponse, ApiResponse } from '../../../shared/types'

const router = Router()

// GET /api/upload/file/<key>?exp=...&sig=...
// Serves private local-storage files (e.g. photos/) only when accompanied by a
// valid, non-expired HMAC signature issued by LocalDriver.getImageUrl().
// Mounted before authMiddleware so WeChat <image src> can load signed URLs
// without Authorization headers while unsigned/forged requests are rejected.
router.get('/file/*key', (req: Request, res: Response): void => {
  const rawKey = req.params.key
  const key = Array.isArray(rawKey) ? rawKey.join('/') : (typeof rawKey === 'string' ? rawKey : '')
  const exp = typeof req.query.exp === 'string' ? req.query.exp : ''
  const sig = typeof req.query.sig === 'string' ? req.query.sig : ''

  if (!key || !exp || !sig || !verifyLocalFileSignature(key, exp, sig)) {
    res.status(403).json({ success: false, error: '无效或已过期的访问凭证' } as ApiResponse)
    return
  }

  let filePath: string
  try {
    validateStorageKey(key)
    filePath = assertPathContained(config.uploadDir, key)
  } catch {
    res.status(400).json({ success: false, error: 'key 不合法' } as ApiResponse)
    return
  }

  res.setHeader('Cache-Control', 'private, max-age=300')
  res.sendFile(filePath, (err) => {
    if (err && !res.headersSent) {
      const status = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500
      res.status(status).json({
        success: false,
        error: status === 404 ? '文件不存在' : '读取文件失败',
      } as ApiResponse)
    }
  })
})

router.use(authMiddleware)

// GET /api/upload/presigned?key=photos/u{userId}/...
// Returns a time-limited signed URL for private OSS object access.
// Only allows access to keys within the caller's own user namespace,
// to prevent leaking other users' object existence.
router.get('/presigned', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const key = req.query.key as string
  if (!key) {
    res.status(400).json({ success: false, error: '缺少 key 参数' } as ApiResponse)
    return
  }

  try {
    validateStorageKey(key)
  } catch {
    res.status(400).json({ success: false, error: 'key 不合法' } as ApiResponse)
    return
  }

  // Enforce per-user namespace: photos/u{userId}/...
  const userId = req.user!.userId
  const allowedPrefix = `photos/u${userId}/`
  if (!key.startsWith(allowedPrefix)) {
    res.status(403).json({ success: false, error: '无权访问该资源' } as ApiResponse)
    return
  }

  const storageDriver = getStorage()
  const url = storageDriver.getImageUrl(key)
  res.json({ success: true, data: { url } } as ApiResponse<{ url: string }>)
}))

// Multer storage (always save locally first; OSS mode uploads then deletes local)
const upload = imageMulter({ maxBytes: 10 * 1024 * 1024 })

function parseStrictIntField(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? value : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!/^-?\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function hasFieldValue(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') return value.trim().length > 0
  return true
}

/**
 * POST /api/upload
 *
 * Form data:
 * - image: image file
 * - boardId: optional board ID (must be paired with position)
 * - position: optional cell position (must be paired with boardId)
 */
router.post('/', upload.single('image'), asyncRoute(async (req: Request, res: Response): Promise<void> => {
  let fileConsumed = false
  try {
    if (!req.file) {
      res.status(400).json({ success: false, error: '没有上传文件' } as ApiResponse)
      return
    }

    const userId = req.user!.userId
    const hasBoardId = hasFieldValue(req.body?.boardId)
    const hasPosition = hasFieldValue(req.body?.position)

    let targetCell: { boardId: number; position: number } | null = null
    if (hasBoardId || hasPosition) {
      if (!hasBoardId || !hasPosition) {
        res.status(400).json({ success: false, error: 'boardId 和 position 必须同时提供' } as ApiResponse)
        return
      }

      const boardId = parseStrictIntField(req.body.boardId)
      const position = parseStrictIntField(req.body.position)

      if (boardId === null || boardId <= 0) {
        res.status(400).json({ success: false, error: '无效的 boardId' } as ApiResponse)
        return
      }
      if (position === null) {
        res.status(400).json({ success: false, error: '无效的 position' } as ApiResponse)
        return
      }

      // Pre-validate board ownership and position bounds before Sharp / moderation / storage write.
      const db = getDb()
      const board = db
        .prepare('SELECT id, grid_size FROM boards WHERE id = ? AND user_id = ?')
        .get(boardId, userId) as { id: number; grid_size: number } | undefined

      if (!board) {
        res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
        return
      }

      const maxPos = board.grid_size * board.grid_size
      if (position < 0 || position >= maxPos) {
        res.status(400).json({ success: false, error: `位置必须在 0~${maxPos - 1} 之间` } as ApiResponse)
        return
      }

      targetCell = { boardId, position }
    }

    const storageDriver = getStorage()
    fileConsumed = true
    const { storageKey: key, url } = await processAndStoreImage({
      file: req.file,
      storageKey: (fileName) => targetCell
        ? `photos/u${userId}/b${targetCell.boardId}/${fileName}`
        : `photos/u${userId}/${fileName}`,
    })

    const removeUploadedFile = async () => {
      await deleteUnreferencedMedia(getDb(), storageDriver, key)
    }

    if (targetCell) {
      const db = getDb()
      const { boardId, position } = targetCell
      type CommitResult =
        | { outcome: 'not_found' }
        | { outcome: 'conflict' }
        | { outcome: 'ok'; oldImageName: string | null }

      let commitResult: CommitResult
      try {
        const commitCellUpload = db.transaction((): CommitResult => {
          const board = db
            .prepare('SELECT id, grid_size FROM boards WHERE id = ? AND user_id = ?')
            .get(boardId, userId) as { id: number; grid_size: number } | undefined

          if (!board) {
            return { outcome: 'not_found' }
          }

          const maxPos = board.grid_size * board.grid_size
          if (position < 0 || position >= maxPos) {
            return { outcome: 'conflict' }
          }

          const oldCell = db
            .prepare('SELECT image_name FROM cells WHERE board_id = ? AND position = ?')
            .get(boardId, position) as { image_name: string } | undefined

          if (!oldCell) {
            return { outcome: 'conflict' }
          }

          const updated = db.prepare(
            'UPDATE cells SET completed = 1, image_name = ?, completed_at = CURRENT_TIMESTAMP WHERE board_id = ? AND position = ?'
          ).run(key, boardId, position)

          if (updated.changes === 0) {
            return { outcome: 'conflict' }
          }

          db.prepare('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(boardId)

          return { outcome: 'ok', oldImageName: oldCell.image_name || null }
        })

        commitResult = commitCellUpload()
      } catch (err) {
        await removeUploadedFile().catch(() => {})
        console.error('[Upload] Cell update error:', err)
        res.status(500).json({ success: false, error: '保存图片记录失败' } as ApiResponse)
        return
      }

      if (commitResult.outcome === 'not_found') {
        await removeUploadedFile()
        res.status(404).json({ success: false, error: 'Bingo卡不存在' } as ApiResponse)
        return
      }

      if (commitResult.outcome === 'conflict') {
        await removeUploadedFile()
        res.status(409).json({ success: false, error: 'Bingo卡尺寸已变更，该格子不再存在' } as ApiResponse)
        return
      }

      if (commitResult.oldImageName && commitResult.oldImageName !== key) {
        await deleteUnreferencedMedia(db, storageDriver, commitResult.oldImageName)
      }
    }

    const response: ApiResponse<UploadResponse> = {
      success: true,
      data: { fileName: key, url },
    }
    res.json(response)
  } catch (err) {
    if (err instanceof ImageUploadError) {
      res.status(err.statusCode).json({ success: false, error: err.message } as ApiResponse)
      return
    }
    throw err
  } finally {
    if (!fileConsumed) {
      await cleanupUploadedFile(req.file)
    }
  }
}))

/**
 * POST /api/upload/illustration
 *
 * V2 UGC cell artwork upload (independent of the legacy illustrations word dictionary).
 * Form data:
 * - image: image file
 */
router.post('/illustration', upload.single('image'), asyncRoute(async (req: Request, res: Response): Promise<void> => {
  if (!req.file) {
    res.status(400).json({ success: false, error: '没有上传文件' } as ApiResponse)
    return
  }

  const userId = req.user!.userId
  try {
    const { storageKey, url } = await processAndStoreImage({
      file: req.file,
      storageKey: (fileName) => `illustrations/u${userId}/${crypto.randomUUID()}${path.extname(fileName)}`,
    })

    res.json({
      success: true,
      data: { illustrationPath: storageKey, illustrationUrl: url },
    } as ApiResponse<{ illustrationPath: string; illustrationUrl: string }>)
  } catch (err) {
    if (err instanceof ImageUploadError) {
      res.status(err.statusCode).json({ success: false, error: err.message } as ApiResponse)
      return
    }
    throw err
  }
}))

export default router
