/**
 * Admin word bank & illustration routes:
 *  - GET    /api/admin/wordbank
 *  - POST   /api/admin/wordbank
 *  - POST   /api/admin/wordbank/batch
 *  - DELETE /api/admin/wordbank/:id
 *  - POST   /api/admin/wordbank/:id/illustration
 */
import { Router, Request, Response } from 'express'
import { ensureSystemAdminUser, getDb } from '../../db/database'
import { getStorage } from '../../services/storage'
import {
  ImageUploadError,
  cleanupUploadedFile,
  imageMulter,
  processAndStoreImage,
  upsertIllustration,
} from '../../services/imageUpload'
import { validateIdParam } from '../../middleware/validate'
import { asyncRoute } from '../../middleware/asyncRoute'
import { CELL_TITLE_MAX_LEN } from '../../../../shared/constants'
import type { ApiResponse } from '../../../../shared/types'

const router = Router()

router.param('id', (req, res, next) => validateIdParam(req, res, next))

const ADMIN_WORD_MAX_LEN = Math.max(CELL_TITLE_MAX_LEN, 80)
const illustUpload = imageMulter({ maxBytes: 5 * 1024 * 1024 })

function getAdminUserId(): number | null {
  try {
    return ensureSystemAdminUser(getDb())
  } catch {
    return null
  }
}

// GET /api/admin/wordbank
router.get('/', (_req: Request, res: Response): void => {
  const adminUserId = getAdminUserId()
  if (!adminUserId) {
    res.status(500).json({ success: false, error: '系统用户初始化失败' } as ApiResponse)
    return
  }

  const db = getDb()
  const rows = db
    .prepare('SELECT id, word, sort_order FROM word_banks WHERE user_id = ? ORDER BY sort_order')
    .all(adminUserId) as Array<{ id: number; word: string; sort_order: number }>

  const storageDriver = getStorage()
  const illustRows = db
    .prepare('SELECT word, image_path FROM illustrations WHERE user_id = ?')
    .all(adminUserId) as Array<{ word: string; image_path: string }>

  const illustMap: Record<string, string> = {}
  for (const r of illustRows) {
    if (!illustMap[r.word]) {
      illustMap[r.word] = storageDriver.getImageUrl(r.image_path)
    }
  }

  const words = rows.map((r) => ({
    id: r.id,
    word: r.word,
    sortOrder: r.sort_order,
    illustrationUrl: illustMap[r.word] || null,
  }))

  res.json({ success: true, data: { words, adminUserId } } as ApiResponse)
})

// POST /api/admin/wordbank
router.post('/', (req: Request, res: Response): void => {
  const adminUserId = getAdminUserId()
  if (!adminUserId) {
    res.status(500).json({ success: false, error: '系统用户初始化失败' } as ApiResponse)
    return
  }

  const db = getDb()
  const { word } = req.body as { word?: unknown }

  if (typeof word !== 'string' || !word.trim()) {
    res.status(400).json({ success: false, error: '词语不能为空' } as ApiResponse)
    return
  }

  const trimmed = word.trim()
  if (trimmed.length > ADMIN_WORD_MAX_LEN) {
    res.status(400).json({ success: false, error: `词语不能超过 ${ADMIN_WORD_MAX_LEN} 字符` } as ApiResponse)
    return
  }

  const maxRow = db
    .prepare('SELECT MAX(sort_order) as max_order FROM word_banks WHERE user_id = ?')
    .get(adminUserId) as { max_order: number | null }
  const nextOrder = (maxRow?.max_order ?? -1) + 1

  try {
    const result = db
      .prepare('INSERT INTO word_banks (user_id, word, sort_order) VALUES (?, ?, ?)')
      .run(adminUserId, trimmed, nextOrder)

    res.status(201).json({
      success: true,
      data: { id: result.lastInsertRowid, word: trimmed, sortOrder: nextOrder },
    } as ApiResponse)
  } catch (err: any) {
    if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      res.status(409).json({ success: false, error: '词语已存在' } as ApiResponse)
    } else {
      throw err
    }
  }
})

// POST /api/admin/wordbank/batch
router.post('/batch', (req: Request, res: Response): void => {
  const adminUserId = getAdminUserId()
  if (!adminUserId) {
    res.status(500).json({ success: false, error: '系统用户初始化失败' } as ApiResponse)
    return
  }

  const db = getDb()
  const { words } = req.body as { words?: unknown }

  if (!Array.isArray(words) || words.length === 0) {
    res.status(400).json({ success: false, error: 'words 必须是非空字符串数组' } as ApiResponse)
    return
  }

  const normalizedWords: string[] = []
  for (const w of words) {
    if (typeof w !== 'string') {
      res.status(400).json({ success: false, error: 'words 每一项必须为非空字符串' } as ApiResponse)
      return
    }
    const trimmed = w.trim()
    if (!trimmed) {
      res.status(400).json({ success: false, error: 'words 每一项必须为非空字符串' } as ApiResponse)
      return
    }
    if (trimmed.length > ADMIN_WORD_MAX_LEN) {
      res.status(400).json({ success: false, error: `词语不能超过 ${ADMIN_WORD_MAX_LEN} 字符` } as ApiResponse)
      return
    }
    normalizedWords.push(trimmed)
  }

  const maxRow = db
    .prepare('SELECT MAX(sort_order) as max_order FROM word_banks WHERE user_id = ?')
    .get(adminUserId) as { max_order: number | null }
  let nextOrder = (maxRow?.max_order ?? -1) + 1

  const insert = db.prepare('INSERT OR IGNORE INTO word_banks (user_id, word, sort_order) VALUES (?, ?, ?)')
  let added = 0

  const batchInsert = db.transaction(() => {
    for (const trimmed of normalizedWords) {
      const result = insert.run(adminUserId, trimmed, nextOrder)
      if (result.changes > 0) {
        added++
        nextOrder++
      }
    }
  })
  batchInsert()

  res.json({ success: true, data: { added, total: normalizedWords.length } } as ApiResponse)
})

// DELETE /api/admin/wordbank/:id
router.delete('/:id', (req: Request, res: Response): void => {
  const adminUserId = getAdminUserId()
  if (!adminUserId) {
    res.status(500).json({ success: false, error: '系统用户初始化失败' } as ApiResponse)
    return
  }

  const db = getDb()
  const wordId = Number(req.params.id)

  const result = db
    .prepare('DELETE FROM word_banks WHERE id = ? AND user_id = ?')
    .run(wordId, adminUserId)

  if (result.changes === 0) {
    res.status(404).json({ success: false, error: '词语不存在' } as ApiResponse)
    return
  }

  res.json({ success: true } as ApiResponse)
})

// POST /api/admin/wordbank/:id/illustration
router.post('/:id/illustration', illustUpload.single('image'), asyncRoute(async (req: Request, res: Response): Promise<void> => {
  let fileConsumed = false
  try {
    const adminUserId = getAdminUserId()
    if (!adminUserId) {
      res.status(500).json({ success: false, error: '系统用户初始化失败' } as ApiResponse)
      return
    }

    if (!req.file) {
      res.status(400).json({ success: false, error: '请上传图片' } as ApiResponse)
      return
    }

    const db = getDb()
    const wordId = Number(req.params.id)
    const wordRow = db
      .prepare('SELECT word FROM word_banks WHERE id = ? AND user_id = ?')
      .get(wordId, adminUserId) as { word: string } | undefined
    if (!wordRow) {
      res.status(404).json({ success: false, error: '词语不存在' } as ApiResponse)
      return
    }

    fileConsumed = true
    const { storageKey, url } = await processAndStoreImage({
      file: req.file,
      storageKey: (fileName) => `illustrations/u${adminUserId}/${fileName}`,
    })

    try {
      upsertIllustration(db, wordRow.word, adminUserId, storageKey)
    } catch (err) {
      console.error('[Admin] Illustration DB save error:', err)
      res.status(500).json({ success: false, error: '保存插画记录失败' } as ApiResponse)
      return
    }

    res.json({ success: true, data: { illustrationUrl: url } } as ApiResponse)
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

export default router
