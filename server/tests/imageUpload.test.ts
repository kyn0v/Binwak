import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { config } from '../src/config'
import { getDb } from '../src/db/database'
import {
  ImageUploadError,
  imageMulter,
  processAndStoreImage,
  upsertIllustration,
} from '../src/services/imageUpload'
import { LocalDriver, assertPathContained } from '../src/services/storage'

describe('upsertIllustration', () => {
  function seedUser(): number {
    const db = getDb()
    const r = db.prepare('INSERT INTO users (openid, nickname) VALUES (?, ?)').run('illu-openid', 'u')
    return r.lastInsertRowid as number
  }

  it('inserts a new illustration and reports no previous key', () => {
    const db = getDb()
    const userId = seedUser()

    const { previousKey } = upsertIllustration(db, '花束', userId, 'illustrations/u1/a.jpg')

    expect(previousKey).toBeNull()
    const row = db.prepare('SELECT image_path FROM illustrations WHERE word = ? AND user_id = ?')
      .get('花束', userId) as { image_path: string }
    expect(row.image_path).toBe('illustrations/u1/a.jpg')
  })

  it('replaces an existing illustration and returns the previous key for cleanup', () => {
    const db = getDb()
    const userId = seedUser()

    upsertIllustration(db, '花束', userId, 'illustrations/u1/a.jpg')
    const { previousKey } = upsertIllustration(db, '花束', userId, 'illustrations/u1/b.jpg')

    expect(previousKey).toBe('illustrations/u1/a.jpg')
    const row = db.prepare('SELECT image_path FROM illustrations WHERE word = ? AND user_id = ?')
      .get('花束', userId) as { image_path: string }
    expect(row.image_path).toBe('illustrations/u1/b.jpg')
    // Upsert must not create a duplicate row for the same (word, user).
    const count = db.prepare('SELECT COUNT(*) as c FROM illustrations WHERE word = ? AND user_id = ?')
      .get('花束', userId) as { c: number }
    expect(count.c).toBe(1)
  })
})

describe('imageMulter fileFilter', () => {
  it('attaches statusCode 400 when rejecting an unsupported MIME type', async () => {
    const upload = imageMulter({ maxBytes: 1024 * 1024 })
    const fileFilter = (upload as unknown as {
      fileFilter: (
        req: unknown,
        file: { mimetype: string },
        cb: (err: (Error & { statusCode?: number }) | null, accept?: boolean) => void,
      ) => void
    }).fileFilter

    const rejectedErr = await new Promise<(Error & { statusCode?: number }) | null>((resolve) => {
      fileFilter({}, { mimetype: 'application/pdf' }, (err) => resolve(err))
    })

    expect(rejectedErr).toBeInstanceOf(Error)
    expect(rejectedErr?.statusCode).toBe(400)
  })
})

describe('LocalDriver path containment', () => {
  it('assertPathContained allows nested keys and rejects root, traversal, sibling prefix, and absolute paths', () => {
    const root = '/tmp/binwak-uploads'
    expect(assertPathContained(root, 'photos/u1/a.jpg')).toBe(path.resolve(root, 'photos/u1/a.jpg'))
    expect(() => assertPathContained(root, '.')).toThrow('Invalid storage path')
    expect(() => assertPathContained(root, './')).toThrow('Invalid storage path')
    expect(() => assertPathContained(root, '../secret.jpg')).toThrow('Invalid storage path')
    expect(() => assertPathContained(root, '../binwak-uploads-evil/a.jpg')).toThrow('Invalid storage path')
    expect(() => assertPathContained(root, '/etc/passwd')).toThrow('Invalid storage path')
  })

  it('LocalDriver rejects keys that resolve to the root directory or escape localDir', async () => {
    const driver = new LocalDriver()
    const tempFile = path.join(config.uploadDir, `containment-src-${Date.now()}.txt`)
    await fs.writeFile(tempFile, 'data')
    try {
      await expect(driver.saveAs(tempFile, '.')).rejects.toThrow('Invalid storage path')
      await expect(driver.save(tempFile, './')).rejects.toThrow('Invalid storage path')
      await expect(driver.saveAs(tempFile, '../escape.jpg')).rejects.toThrow()
      await expect(driver.copy('.', 'photos/u1/out.jpg')).rejects.toThrow('Invalid storage path')
    } finally {
      await fs.unlink(tempFile).catch(() => {})
    }
  })
})

describe('processAndStoreImage', () => {
  it('throws 400 ImageUploadError and cleans up temp file when image bytes do not match declared MIME', async () => {
    const tempFile = path.join(config.uploadDir, `spoofed-${Date.now()}.jpg`)
    await fs.writeFile(tempFile, Buffer.from('not-a-real-jpeg'))

    const fakeFile = {
      path: tempFile,
      filename: path.basename(tempFile),
      mimetype: 'image/jpeg',
    } as Express.Multer.File

    await expect(
      processAndStoreImage({
        file: fakeFile,
        storageKey: 'photos/u1/spoofed.jpg',
        onUnsupportedFormat: '无效图片格式',
      }),
    ).rejects.toMatchObject({
      name: 'ImageUploadError',
      code: 'INVALID_FORMAT',
      statusCode: 400,
      message: '无效图片格式',
    } satisfies Partial<ImageUploadError>)

    await expect(fs.access(tempFile)).rejects.toThrow()
  })
})
