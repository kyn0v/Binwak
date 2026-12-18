import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app'
import { config } from '../src/config'
import { checkImage, checkImageSync } from '../src/services/moderation'
import { createTestUser, authHeader } from './helpers'

vi.mock('../src/services/moderation', () => ({
  checkImageSync: vi.fn().mockResolvedValue({ pass: true, suggest: 'pass', label: 100 }),
  checkImage: vi.fn().mockResolvedValue({ submitted: true, traceId: 'test-trace' }),
}))

const app = createApp()

function gate() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const files: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await listFilesRecursive(fullPath))
    } else {
      files.push(fullPath)
    }
  }
  return files.sort()
}

beforeEach(() => {
  vi.mocked(checkImageSync).mockReset().mockResolvedValue({ pass: true, suggest: 'pass', label: 100 })
  vi.mocked(checkImage).mockReset().mockResolvedValue({ submitted: true, traceId: 'test-trace' })
})

// Create a minimal test image (1x1 JPEG).
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof' +
  'Hh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwh' +
  'MjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAAR' +
  'CAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAA' +
  'AAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAFBv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhED' +
  'EQA/AKpgA//Z',
  'base64'
)

describe('Upload API', () => {

  it('rejects request without auth', async () => {
    const res = await request(app)
      .post('/api/upload')
      .attach('image', TINY_JPEG, 'test-image.jpg')

    expect(res.status).toBe(401)
  })

  it('uploads an image file', async () => {
    const { token } = createTestUser()
    const res = await request(app)
      .post('/api/upload')
      .set('Authorization', authHeader(token))
      .attach('image', TINY_JPEG, 'test-image.jpg')

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.data.fileName).toMatch(/^photos\/u\d+\/[0-9a-f]{32}\.jpg$/)
    expect(res.body.data.url).toMatch(/^\/uploads\//)
    expect(res.body.data.url).toBe(`/uploads/${res.body.data.fileName}`)

  })

  it('uploads image and auto-completes cell when boardId + position given', async () => {
    const { token } = createTestUser()

    // Create a board first
    const board = await request(app)
      .post('/api/boards')
      .set('Authorization', authHeader(token))
      .send({ gridSize: 3 })

    const boardId = board.body.data.id

    const res = await request(app)
      .post('/api/upload')
      .set('Authorization', authHeader(token))
      .field('boardId', String(boardId))
      .field('position', '0')
      .attach('image', TINY_JPEG, 'test-image.jpg')

    expect(res.status).toBe(200)

    // Verify cell is completed
    const detail = await request(app)
      .get(`/api/boards/${boardId}`)
      .set('Authorization', authHeader(token))

    const cell = detail.body.data.cells[0]
    expect(cell.completed).toBe(true)
    expect(cell.imageName).toBe(res.body.data.fileName)
    expect(cell.imageUrl).toBe(res.body.data.url)

  })

  it('returns 400 when no file is attached', async () => {
    const { token } = createTestUser()
    const res = await request(app)
      .post('/api/upload')
      .set('Authorization', authHeader(token))

    expect(res.status).toBe(400)
    expect(res.body.error).toContain('文件')
  })

  describe('POST /api/upload pre-validation & concurrency', () => {
    it('rejects unknown boardId before moderation and leaves no temp or stored files', async () => {
      const { token } = createTestUser()
      const beforeFiles = await listFilesRecursive(config.uploadDir)

      const res = await request(app)
        .post('/api/upload')
        .set('Authorization', authHeader(token))
        .field('boardId', '999999')
        .field('position', '0')
        .attach('image', TINY_JPEG, 'test-image.jpg')

      expect(res.status).toBe(404)
      expect(res.body.success).toBe(false)
      expect(checkImageSync).not.toHaveBeenCalled()
      expect(await listFilesRecursive(config.uploadDir)).toEqual(beforeFiles)
    })

    it('rejects out-of-range position before moderation and leaves no temp or stored files', async () => {
      const { token } = createTestUser()
      const board = await request(app)
        .post('/api/boards')
        .set('Authorization', authHeader(token))
        .send({ gridSize: 3 })
      const beforeFiles = await listFilesRecursive(config.uploadDir)

      const res = await request(app)
        .post('/api/upload')
        .set('Authorization', authHeader(token))
        .field('boardId', String(board.body.data.id))
        .field('position', '9')
        .attach('image', TINY_JPEG, 'test-image.jpg')

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
      expect(checkImageSync).not.toHaveBeenCalled()
      expect(await listFilesRecursive(config.uploadDir)).toEqual(beforeFiles)
    })

    it('rejects partial boardId/position pair and cleans up temp file', async () => {
      const { token } = createTestUser()
      const beforeFiles = await listFilesRecursive(config.uploadDir)

      const res = await request(app)
        .post('/api/upload')
        .set('Authorization', authHeader(token))
        .field('boardId', '1')
        .attach('image', TINY_JPEG, 'test-image.jpg')

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
      expect(checkImageSync).not.toHaveBeenCalled()
      expect(await listFilesRecursive(config.uploadDir)).toEqual(beforeFiles)
    })

    it.each(['shrink', 'delete'] as const)(
      'cleans up uploaded file and returns %s conflict/not-found when board changes concurrently',
      async (change) => {
        const { token } = createTestUser()
        const auth = authHeader(token)
        const created = await request(app)
          .post('/api/boards')
          .set('Authorization', auth)
          .send({ gridSize: 4 })
          .expect(201)
        const boardId = created.body.data.id
        const beforeFiles = await listFilesRecursive(config.uploadDir)

        const entered = gate()
        const release = gate()
        vi.mocked(checkImageSync).mockImplementationOnce(async () => {
          entered.resolve()
          await release.promise
          return { pass: true, suggest: 'pass', label: 100 }
        })

        const uploading = request(app)
          .post('/api/upload')
          .set('Authorization', auth)
          .field('boardId', String(boardId))
          .field('position', '15')
          .attach('image', TINY_JPEG, 'test-image.jpg')
          .then((r) => r)

        await entered.promise
        try {
          if (change === 'shrink') {
            await request(app)
              .put(`/api/boards/${boardId}`)
              .set('Authorization', auth)
              .send({ gridSize: 3 })
              .expect(200)
          } else {
            await request(app)
              .post('/api/boards')
              .set('Authorization', auth)
              .send({})
              .expect(201)
            await request(app)
              .delete(`/api/boards/${boardId}`)
              .set('Authorization', auth)
              .expect(200)
          }

          release.resolve()
          const res = await uploading
          expect(res.status).toBe(change === 'shrink' ? 409 : 404)
          expect(res.body.success).toBe(false)
          expect(checkImage).not.toHaveBeenCalled()
          expect(await listFilesRecursive(config.uploadDir)).toEqual(beforeFiles)
        } finally {
          release.resolve()
          await uploading
        }
      },
    )
  })

  describe('POST /api/upload/illustration', () => {
    it('uploads UGC cell artwork with moderation and returns illustrationPath + illustrationUrl', async () => {
      const { token, userId, openid } = createTestUser()

      const res = await request(app)
        .post('/api/upload/illustration')
        .set('Authorization', authHeader(token))
        .attach('image', TINY_JPEG, 'art.jpg')

      expect(res.status).toBe(200)
      expect(res.body.success).toBe(true)
      expect(res.body.data.illustrationPath).toMatch(
        new RegExp(`^illustrations/u${userId}/[0-9a-f-]{36}\\.jpg$`),
      )
      expect(res.body.data.illustrationUrl).toBe(`/uploads/${res.body.data.illustrationPath}`)
      expect(checkImageSync).toHaveBeenCalledTimes(1)
      expect(checkImage).toHaveBeenCalledWith(openid, res.body.data.illustrationUrl, 4)

      const served = await request(app).get(res.body.data.illustrationUrl)
      expect(served.status).toBe(200)
    })

    it('rejects upload when moderation blocks image and cleans up files', async () => {
      const { token } = createTestUser()
      const beforeFiles = await listFilesRecursive(config.uploadDir)
      vi.mocked(checkImageSync).mockResolvedValueOnce({ pass: false, suggest: 'risky', label: 87014 })

      const res = await request(app)
        .post('/api/upload/illustration')
        .set('Authorization', authHeader(token))
        .attach('image', TINY_JPEG, 'blocked.jpg')

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
      expect(res.body.error).toContain('不合规')
      expect(checkImage).not.toHaveBeenCalled()
      expect(await listFilesRecursive(config.uploadDir)).toEqual(beforeFiles)
    })

    it('returns 400 when no file is attached', async () => {
      const { token } = createTestUser()

      const res = await request(app)
        .post('/api/upload/illustration')
        .set('Authorization', authHeader(token))

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
      expect(res.body.error).toContain('文件')
    })
  })

  describe('Illustrations validation guards', () => {
    it('rejects POST /api/illustrations/match with more than 100 words', async () => {
      const { token } = createTestUser()
      const words = Array.from({ length: 101 }, (_, i) => `词${i}`)

      const res = await request(app)
        .post('/api/illustrations/match')
        .set('Authorization', authHeader(token))
        .send({ words })

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
    })

    it('allows POST /api/illustrations/match with exactly 100 words', async () => {
      const { token } = createTestUser()
      const words = Array.from({ length: 100 }, (_, i) => `词${i}`)

      const res = await request(app)
        .post('/api/illustrations/match')
        .set('Authorization', authHeader(token))
        .send({ words })

      expect(res.status).toBe(200)
      expect(res.body.success).toBe(true)
    })

    it('cleans up multer temp file when POST /api/illustrations fails missing word validation', async () => {
      const { token } = createTestUser()
      const beforeFiles = await listFilesRecursive(config.uploadDir)

      const res = await request(app)
        .post('/api/illustrations')
        .set('Authorization', authHeader(token))
        .attach('image', TINY_JPEG, 'no-word.jpg')

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
      expect(await listFilesRecursive(config.uploadDir)).toEqual(beforeFiles)
    })
  })

  describe('GET /api/upload/presigned', () => {
    it('rejects path traversal in key', async () => {
      const { token } = createTestUser()
      const res = await request(app)
        .get('/api/upload/presigned?key=../../etc/passwd')
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
    })

    it('rejects absolute path key', async () => {
      const { token } = createTestUser()
      const res = await request(app)
        .get('/api/upload/presigned?key=/etc/passwd')
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(400)
    })

    it('rejects access to another user namespace', async () => {
      const { token, userId } = createTestUser()
      const otherUserId = userId + 999
      const res = await request(app)
        .get(`/api/upload/presigned?key=photos/u${otherUserId}/abc.jpg`)
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(403)
    })

    it('allows access to own namespace', async () => {
      const { token, userId } = createTestUser()
      const res = await request(app)
        .get(`/api/upload/presigned?key=photos/u${userId}/abc.jpg`)
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(200)
      expect(res.body.success).toBe(true)
      expect(typeof res.body.data.url).toBe('string')
    })

    it('rejects missing key', async () => {
      const { token } = createTestUser()
      const res = await request(app)
        .get('/api/upload/presigned')
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(400)
    })
  })
})
