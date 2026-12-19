import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { createApp } from '../src/app'
import { config } from '../src/config'
import { checkImage, checkImageSync } from '../src/services/moderation'
import { signLocalFileUrl } from '../src/services/storage'
import {
  createTestUser,
  authHeader,
  createBoundTestServer,
  type BoundTestServer,
} from './helpers'

vi.mock('../src/services/moderation', () => ({
  checkImageSync: vi.fn().mockResolvedValue({ pass: true, suggest: 'pass', label: 100 }),
  checkImage: vi.fn().mockResolvedValue({ submitted: true, traceId: 'test-trace' }),
}))

const app = createApp()
let boundServer: BoundTestServer
const api = () => boundServer.request()

beforeAll(async () => {
  boundServer = await createBoundTestServer(app)
})

afterAll(async () => {
  await boundServer?.close()
})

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
    const res = await api()
      .post('/api/upload')
      .attach('image', TINY_JPEG, 'test-image.jpg')

    expect(res.status).toBe(401)
  })

  it('uploads an image file and protects private local photos behind signed URLs', async () => {
    const { token } = createTestUser()
    const res = await api()
      .post('/api/upload')
      .set('Authorization', authHeader(token))
      .attach('image', TINY_JPEG, 'test-image.jpg')

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    const fileName: string = res.body.data.fileName
    const signedUrl: string = res.body.data.url
    expect(fileName).toMatch(/^photos\/u\d+\/[0-9a-f]{32}\.jpg$/)
    expect(signedUrl).toContain(`/api/upload/file/${fileName}?exp=`)
    expect(checkImageSync).toHaveBeenCalledTimes(1)
    expect(checkImage).not.toHaveBeenCalled()

    // Direct static /uploads/photos/* access must be blocked
    const directRes = await api().get(`/uploads/${fileName}`)
    expect(directRes.status).toBe(404)

    // Unsigned, tampered, or expired signed-file requests must be rejected
    const unsignedRes = await api().get(`/api/upload/file/${fileName}`)
    expect(unsignedRes.status).toBe(403)
    const forgedRes = await api().get(`${signedUrl.slice(0, -4)}0000`)
    expect(forgedRes.status).toBe(403)
    const expiredUrl = signLocalFileUrl(fileName, -10)
    const expiredRes = await api().get(expiredUrl)
    expect(expiredRes.status).toBe(403)

    // Valid signed URL serves the uploaded photo
    const signedRes = await api().get(signedUrl)
    expect(signedRes.status).toBe(200)
  })

  it('uploads image and auto-completes cell when boardId + position given', async () => {
    const { token } = createTestUser()

    // Create a board first
    const board = await api()
      .post('/api/boards')
      .set('Authorization', authHeader(token))
      .send({ gridSize: 3 })

    const boardId = board.body.data.id

    const res = await api()
      .post('/api/upload')
      .set('Authorization', authHeader(token))
      .field('boardId', String(boardId))
      .field('position', '0')
      .attach('image', TINY_JPEG, 'test-image.jpg')

    expect(res.status).toBe(200)

    // Verify cell is completed
    const detail = await api()
      .get(`/api/boards/${boardId}`)
      .set('Authorization', authHeader(token))

    const cell = detail.body.data.cells[0]
    expect(cell.completed).toBe(true)
    expect(cell.imageName).toBe(res.body.data.fileName)
    expect(cell.imageUrl).toContain(`/api/upload/file/${res.body.data.fileName}?exp=`)
    expect((await api().get(cell.imageUrl)).status).toBe(200)
  })

  it('returns 400 when no file is attached', async () => {
    const { token } = createTestUser()
    const res = await api()
      .post('/api/upload')
      .set('Authorization', authHeader(token))

    expect(res.status).toBe(400)
    expect(res.body.error).toContain('文件')
  })

  describe('POST /api/upload pre-validation & concurrency', () => {
    it('rejects unknown boardId before moderation and leaves no temp or stored files', async () => {
      const { token } = createTestUser()
      const beforeFiles = await listFilesRecursive(config.uploadDir)

      const res = await api()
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
      const board = await api()
        .post('/api/boards')
        .set('Authorization', authHeader(token))
        .send({ gridSize: 3 })
      const beforeFiles = await listFilesRecursive(config.uploadDir)

      const res = await api()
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

      const res = await api()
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
        const created = await api()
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

        const uploading = api()
          .post('/api/upload')
          .set('Authorization', auth)
          .field('boardId', String(boardId))
          .field('position', '15')
          .attach('image', TINY_JPEG, 'test-image.jpg')
          .then((r) => r)

        await entered.promise
        try {
          if (change === 'shrink') {
            await api()
              .put(`/api/boards/${boardId}`)
              .set('Authorization', auth)
              .send({ gridSize: 3 })
              .expect(200)
          } else {
            await api()
              .post('/api/boards')
              .set('Authorization', auth)
              .send({})
              .expect(201)
            await api()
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
      const { token, userId } = createTestUser()

      const res = await api()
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
      expect(checkImage).not.toHaveBeenCalled()

      const served = await api().get(res.body.data.illustrationUrl)
      expect(served.status).toBe(200)
    })

    it('rejects upload when moderation blocks image and cleans up files', async () => {
      const { token } = createTestUser()
      const beforeFiles = await listFilesRecursive(config.uploadDir)
      vi.mocked(checkImageSync).mockResolvedValueOnce({ pass: false, suggest: 'risky', label: 87014 })

      const res = await api()
        .post('/api/upload/illustration')
        .set('Authorization', authHeader(token))
        .attach('image', TINY_JPEG, 'blocked.jpg')

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
      expect(res.body.error).toContain('不合规')
      expect(checkImageSync).toHaveBeenCalledTimes(1)
      expect(checkImage).not.toHaveBeenCalled()
      expect(await listFilesRecursive(config.uploadDir)).toEqual(beforeFiles)
    })

    it('returns 503 when moderation service is unavailable (fail-closed) and cleans up files', async () => {
      const { token } = createTestUser()
      const beforeFiles = await listFilesRecursive(config.uploadDir)
      vi.mocked(checkImageSync).mockResolvedValueOnce({
        pass: false,
        suggest: 'review',
        error: 'WeChat API timeout',
      })

      const res = await api()
        .post('/api/upload/illustration')
        .set('Authorization', authHeader(token))
        .attach('image', TINY_JPEG, 'unavailable.jpg')

      expect(res.status).toBe(503)
      expect(res.body.success).toBe(false)
      expect(res.body.error).toBe('内容审核服务暂不可用，请稍后重试')
      expect(checkImageSync).toHaveBeenCalledTimes(1)
      expect(checkImage).not.toHaveBeenCalled()
      expect(await listFilesRecursive(config.uploadDir)).toEqual(beforeFiles)
    })

    it('returns 400 when no file is attached', async () => {
      const { token } = createTestUser()

      const res = await api()
        .post('/api/upload/illustration')
        .set('Authorization', authHeader(token))

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
      expect(res.body.error).toContain('文件')
    })
  })

  describe('GET /api/upload/presigned', () => {
    it('rejects path traversal in key', async () => {
      const { token } = createTestUser()
      const res = await api()
        .get('/api/upload/presigned?key=../../etc/passwd')
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
    })

    it('rejects absolute path key', async () => {
      const { token } = createTestUser()
      const res = await api()
        .get('/api/upload/presigned?key=/etc/passwd')
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(400)
    })

    it('rejects access to another user namespace', async () => {
      const { token, userId } = createTestUser()
      const otherUserId = userId + 999
      const res = await api()
        .get(`/api/upload/presigned?key=photos/u${otherUserId}/abc.jpg`)
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(403)
    })

    it('allows access to own namespace', async () => {
      const { token, userId } = createTestUser()
      const res = await api()
        .get(`/api/upload/presigned?key=photos/u${userId}/abc.jpg`)
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(200)
      expect(res.body.success).toBe(true)
      expect(typeof res.body.data.url).toBe('string')
    })

    it('rejects missing key', async () => {
      const { token } = createTestUser()
      const res = await api()
        .get('/api/upload/presigned')
        .set('Authorization', authHeader(token))
      expect(res.status).toBe(400)
    })
  })
})
