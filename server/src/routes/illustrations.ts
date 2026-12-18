import { Router, Request, Response } from 'express'
import { getDb } from '../db/database'
import { authMiddleware } from '../middleware/auth'
import { asyncRoute } from '../middleware/asyncRoute'
import { getStorage } from '../services/storage'
import {
  ImageUploadError,
  cleanupUploadedFile,
  imageMulter,
  processAndStoreImage,
  upsertIllustration,
} from '../services/imageUpload'
import type { ApiResponse, Illustration } from '../../../shared/types'

const MAX_MATCH_WORDS = 100

const router = Router()
router.use(authMiddleware)

// 5MB for illustrations (smaller than user photos)
const upload = imageMulter({ maxBytes: 5 * 1024 * 1024 })

/**
 * GET /api/illustrations
 * List all illustrations for the current user.
 */
router.get('/', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const userId = req.user!.userId
  const db = getDb()
  const storageDriver = getStorage()

  const rows = db.prepare(`
    SELECT id, word, image_path, created_at
    FROM illustrations
    WHERE user_id = ?
    ORDER BY word ASC
  `).all(userId) as Array<{
    id: number; word: string; image_path: string; created_at: string
  }>

  const illustrations: Illustration[] = rows.map(r => ({
    id: r.id,
    word: r.word,
    imagePath: r.image_path,
    imageUrl: storageDriver.getImageUrl(r.image_path),
    createdAt: r.created_at,
  }))

  res.json({ success: true, data: { illustrations } } as ApiResponse)
}))

// ── Shared illustration match logic ──
async function matchWords(req: Request, res: Response, words: string[]): Promise<void> {
  if (words.length === 0) {
    res.json({ success: true, data: { matches: {} } } as ApiResponse)
    return
  }

  const userId = req.user!.userId
  const db = getDb()
  const storageDriver = getStorage()

  const placeholders = words.map(() => '?').join(',')
  const rows = db.prepare(`
    SELECT id, word, image_path
    FROM illustrations
    WHERE word IN (${placeholders}) AND user_id = ?
  `).all(...words, userId) as Array<{
    id: number; word: string; image_path: string
  }>

  const matches: Record<string, { illustrationPath: string; illustrationUrl: string }> = {}
  for (const r of rows) {
    if (matches[r.word]) continue
    matches[r.word] = {
      illustrationPath: r.image_path,
      illustrationUrl: storageDriver.getImageUrl(r.image_path),
    }
  }

  res.json({ success: true, data: { matches } } as ApiResponse)
}

/**
 * POST /api/illustrations/match
 * Given a list of words, return matching illustrations for the user.
 * Body: { words: string[] }
 */
router.post('/match', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const rawWords: unknown[] = Array.isArray(req.body?.words) ? req.body.words : []
  if (rawWords.length > MAX_MATCH_WORDS) {
    res.status(400).json({ success: false, error: `单次最多匹配 ${MAX_MATCH_WORDS} 个词语` } as ApiResponse)
    return
  }
  await matchWords(req, res, rawWords.map(w => String(w).trim()).filter(Boolean))
}))

/**
 * POST /api/illustrations
 * Upload illustration for a word.
 * Form data: image (file), word (string)
 */
router.post('/', upload.single('image'), asyncRoute(async (req: Request, res: Response): Promise<void> => {
  let fileConsumed = false
  try {
    const word = (req.body.word || '').trim()
    if (!word) {
      res.status(400).json({ success: false, error: '请提供词语' } as ApiResponse)
      return
    }
    if (!req.file) {
      res.status(400).json({ success: false, error: '请上传图片' } as ApiResponse)
      return
    }

    const userId = req.user!.userId
    fileConsumed = true
    const { storageKey, url } = await processAndStoreImage({
      file: req.file,
      storageKey: (fileName) => `illustrations/u${userId}/${fileName}`,
      openid: req.user!.openid,
    })

    const db = getDb()

    try {
      upsertIllustration(db, word, userId, storageKey)
    } catch (err) {
      console.error('[Illustration] DB save error:', err)
      res.status(500).json({ success: false, error: '保存插画记录失败' } as ApiResponse)
      return
    }

    const row = db.prepare(
      'SELECT id, word, image_path, created_at FROM illustrations WHERE word = ? AND user_id = ?'
    ).get(word, userId) as { id: number; word: string; image_path: string; created_at: string }

    const illustration: Illustration = {
      id: row.id,
      word: row.word,
      imagePath: row.image_path,
      imageUrl: url,
      createdAt: row.created_at,
    }

    res.status(201).json({ success: true, data: illustration } as ApiResponse)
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
 * DELETE /api/illustrations/:id
 * Delete user's own illustration.
 */
router.delete('/:id', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const id = parseInt(req.params.id as string)
  if (!Number.isFinite(id)) {
    res.status(400).json({ success: false, error: '无效的 ID' } as ApiResponse)
    return
  }

  const userId = req.user!.userId
  const db = getDb()

  const row = db.prepare(
    'SELECT id, image_path FROM illustrations WHERE id = ? AND user_id = ?'
  ).get(id, userId) as { id: number; image_path: string } | undefined

  if (!row) {
    res.status(404).json({ success: false, error: '插画不存在' } as ApiResponse)
    return
  }

  db.prepare('DELETE FROM illustrations WHERE id = ?').run(id)

  res.json({ success: true } as ApiResponse)
}))

export default router
