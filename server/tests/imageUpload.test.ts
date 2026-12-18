import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { config } from '../src/config'
import {
  ImageUploadError,
  imageMulter,
  processAndStoreImage,
} from '../src/services/imageUpload'
import { LocalDriver, assertPathContained } from '../src/services/storage'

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
