import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createApp } from '../src/app'
import { config } from '../src/config'
import { getDb } from '../src/db/database'
import { getStorage } from '../src/services/storage'
import {
  LEGACY_URL_REFERENCES_SQL,
  collectOrphanedShareableMedia,
  deleteUnreferencedMedia,
  isMediaKeyReferenced,
} from '../src/services/mediaReferences'
import { checkText } from '../src/services/moderation'
import {
  authHeader,
  createBoundTestServer,
  createTestUser,
  type BoundTestServer,
} from './helpers'

vi.mock('../src/services/moderation', () => ({
  checkText: vi.fn(async () => ({ pass: true })),
  checkImageSync: vi.fn(async () => ({ pass: true })),
  checkImage: vi.fn(async () => ({ submitted: true })),
}))

let boundServer: BoundTestServer
const api = () => boundServer.request()
const originalUploadDir = config.uploadDir
const originalLocalDir = config.storage.localDir
let mediaDir: string

function templateBody(illustrationPath?: string) {
  return {
    title: 'Snapshot',
    gridSize: 3,
    cells: Array.from({ length: 9 }, (_, position) => ({
      position,
      title: `word${position}`,
      ...(position === 0 && illustrationPath ? { illustrationPath } : {}),
    })),
  }
}

async function writeMedia(key: string, content: string) {
  const file = path.join(mediaDir, key)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
}

beforeEach(async () => {
  vi.mocked(checkText).mockClear()
  mediaDir = await fs.mkdtemp(path.join(os.tmpdir(), 'binwak-server-data-'))
  config.uploadDir = mediaDir
  config.storage.localDir = mediaDir
  const app = createApp()
  boundServer = await createBoundTestServer(app)
})

afterEach(async () => {
  await boundServer?.close()
  config.uploadDir = originalUploadDir
  config.storage.localDir = originalLocalDir
  await fs.rm(mediaDir, { recursive: true, force: true })
})

describe('durable board media', () => {
  it('replaying an upload to the same object key never deletes the live photo', async () => {
    const user = createTestUser()
    const board = await api().post('/api/boards').set('Authorization', authHeader(user.token)).send({})
    const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
    const randomBytes = vi.spyOn(crypto, 'randomBytes').mockImplementation(size => Buffer.alloc(size, 7))
    try {
      const upload = () => api().post('/api/upload').set('Authorization', authHeader(user.token))
        .field('boardId', String(board.body.data.id)).field('position', '0')
        .attach('image', image, { filename: 'replay.gif', contentType: 'image/gif' })
      const first = await upload()
      expect(first.status).toBe(200)
      const second = await upload()
      expect(second.status).toBe(200)
      expect(second.body.data.fileName).toBe(first.body.data.fileName)
      const served = await api().get(second.body.data.url).expect(200)
      expect(served.body).toEqual(image)
      expect(await fs.readFile(path.join(mediaDir, second.body.data.fileName))).toEqual(image)
      const read = await api().get(`/api/boards/${board.body.data.id}`).set('Authorization', authHeader(user.token))
      expect(read.body.data.cells[0]).toMatchObject({ imageName: second.body.data.fileName, completed: true })
    } finally {
      randomBytes.mockRestore()
    }
  })

  it('failed upload replay retains a photo already referenced by a live cell', async () => {
    const user = createTestUser()
    const board = await api().post('/api/boards').set('Authorization', authHeader(user.token)).send({})
    const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
    const randomBytes = vi.spyOn(crypto, 'randomBytes').mockImplementation(size => Buffer.alloc(size, 9))
    try {
      const upload = (position: number) => api().post('/api/upload').set('Authorization', authHeader(user.token))
        .field('boardId', String(board.body.data.id)).field('position', String(position))
        .attach('image', image, { filename: 'replay.gif', contentType: 'image/gif' })
      const first = await upload(0)
      expect(first.status).toBe(200)
      expect((await upload(99)).status).toBe(400)
      const served = await api().get(first.body.data.url).expect(200)
      expect(served.body).toEqual(image)
    } finally {
      randomBytes.mockRestore()
    }
  })

  it.each(['reset', 'delete', 'resize'])('board %s retains a photo referenced by another board until the last reference is removed', async action => {
    const user = createTestUser()
    const first = await api().post('/api/boards').set('Authorization', authHeader(user.token)).send({ gridSize: 4 })
    const second = await api().post('/api/boards').set('Authorization', authHeader(user.token)).send({ gridSize: 3 })
    const key = 'photos/shared.jpg'
    await writeMedia(key, 'shared photo')
    getDb().prepare('UPDATE cells SET image_name = ? WHERE board_id = ? AND position = 15').run(key, first.body.data.id)
    getDb().prepare('UPDATE cells SET image_name = ? WHERE board_id = ? AND position = 0').run(key, second.body.data.id)
    const endpoint = `/api/boards/${first.body.data.id}`
    if (action === 'reset') await api().post(`${endpoint}/reset`).set('Authorization', authHeader(user.token)).expect(200)
    else if (action === 'delete') await api().delete(endpoint).set('Authorization', authHeader(user.token)).expect(200)
    else await api().put(endpoint).set('Authorization', authHeader(user.token)).send({ gridSize: 3 }).expect(200)
    expect(await fs.readFile(path.join(mediaDir, key), 'utf8')).toBe('shared photo')
    await api().post(`/api/boards/${second.body.data.id}/reset`).set('Authorization', authHeader(user.token)).expect(200)
    await expect(fs.access(path.join(mediaDir, key))).rejects.toThrow()
  })

  it('template use shares read-only illustration key without copying and retains image after template deletion', async () => {
    const author = createTestUser('tpl-author')
    const player = createTestUser('tpl-player')
    const key = `illustrations/u${author.userId}/shared-art.jpg`
    await writeMedia(key, 'original image')

    const created = await api()
      .post('/api/templates')
      .set('Authorization', authHeader(author.token))
      .send(templateBody(key))
      .expect(201)
    const id = created.body.data.id

    const used = await api()
      .post(`/api/templates/${id}/use`)
      .set('Authorization', authHeader(player.token))
      .expect(201)
    expect(used.body.data.cells[0].illustrationPath).toBe(key)

    await api().delete(`/api/templates/${id}`).set('Authorization', authHeader(author.token)).expect(200)
    expect(await fs.readFile(path.join(mediaDir, key), 'utf8')).toBe('original image')

    const board = await api().get(`/api/boards/${used.body.data.id}`).set('Authorization', authHeader(player.token))
    expect(board.body.data.cells[0].illustrationPath).toBe(key)
    const served = await api().get(board.body.data.cells[0].illustrationUrl).expect(200)
    expect(served.body.toString()).toBe('original image')
  })

  it.each(['board', 'local URL board', 'absolute local URL board', 'signed URL board', 'template'] as const)('deleteUnreferencedMedia retains private photo key referenced by another %s', async reference => {
    const db = getDb()
    const user = createTestUser()
    const key = `photos/u${user.userId}/referenced.jpg`
    await writeMedia(key, 'original photo')

    if (reference === 'board' || reference === 'local URL board' || reference === 'absolute local URL board' || reference === 'signed URL board') {
      const board = db.prepare('INSERT INTO boards (user_id) VALUES (?)').run(user.userId)
      const storedPath = reference === 'local URL board' ? `/uploads/${key}`
        : reference === 'absolute local URL board' ? `https://api.example/uploads/${key}`
        : reference === 'signed URL board' ? `https://bucket.example/${key}?signature=old` : key
      db.prepare('INSERT INTO cells (board_id, position, image_name) VALUES (?, 0, ?)').run(board.lastInsertRowid, storedPath)
    } else {
      const other = db.prepare('INSERT INTO templates (user_id, title, grid_size) VALUES (?, ?, 3)').run(user.userId, 'other')
      db.prepare('INSERT INTO template_cells (template_id, position, image_path) VALUES (?, 0, ?)').run(other.lastInsertRowid, key)
    }

    const removed = await deleteUnreferencedMedia(db, getStorage(), key)
    expect(removed).toBe(false)
    expect(await fs.readFile(path.join(mediaDir, key), 'utf8')).toBe('original photo')
  })

  it('retains shareable illustration and template keys even when unreferenced', async () => {
    const db = getDb()
    const storage = getStorage()
    const illuKey = 'illustrations/orphan.jpg'
    const tplKey = 'templates/t1/c0.jpg'
    await writeMedia(illuKey, 'unreferenced illustration')
    await writeMedia(tplKey, 'unreferenced template art')

    expect(await deleteUnreferencedMedia(db, storage, illuKey)).toBe(false)
    expect(await deleteUnreferencedMedia(db, storage, tplKey)).toBe(false)
    expect(await fs.readFile(path.join(mediaDir, illuKey), 'utf8')).toBe('unreferenced illustration')
    expect(await fs.readFile(path.join(mediaDir, tplKey), 'utf8')).toBe('unreferenced template art')

    const served = await api().get(`/uploads/${illuKey}`).expect(200)
    expect(served.body.toString()).toBe('unreferenced illustration')
  })

  it('collectOrphanedShareableMedia removes stale orphans while retaining recent and referenced files', async () => {
    const db = getDb()
    const user = createTestUser()
    const board = db.prepare('INSERT INTO boards (user_id) VALUES (?)').run(user.userId)

    const referencedKey = 'illustrations/referenced.jpg'
    const recentOrphanKey = 'illustrations/recent-orphan.jpg'
    const staleOrphanKey = 'templates/t9/stale-orphan.jpg'

    await writeMedia(referencedKey, 'ref')
    await writeMedia(recentOrphanKey, 'recent')
    await writeMedia(staleOrphanKey, 'stale')

    db.prepare('INSERT INTO cells (board_id, position, illustration_path) VALUES (?, 0, ?)').run(board.lastInsertRowid, referencedKey)

    const nowMs = Date.now()
    const oldTime = new Date(nowMs - 48 * 60 * 60 * 1000)
    await fs.utimes(path.join(mediaDir, referencedKey), oldTime, oldTime)
    await fs.utimes(path.join(mediaDir, staleOrphanKey), oldTime, oldTime)

    expect(isMediaKeyReferenced(db, referencedKey)).toBe(true)
    expect(isMediaKeyReferenced(db, staleOrphanKey)).toBe(false)

    // Dry run reports stale orphan without deleting it
    const dry = await collectOrphanedShareableMedia(db, mediaDir, { graceMs: 24 * 60 * 60 * 1000, dryRun: true, nowMs })
    expect(dry).toMatchObject({ scanned: 3, retainedReferenced: 1, retainedRecent: 1, deleted: 1, deletedKeys: [staleOrphanKey], dryRun: true })
    expect(await fs.readFile(path.join(mediaDir, staleOrphanKey), 'utf8')).toBe('stale')

    // Actual run deletes only stale orphan
    const actual = await collectOrphanedShareableMedia(db, mediaDir, { graceMs: 24 * 60 * 60 * 1000, dryRun: false, nowMs })
    expect(actual).toMatchObject({ scanned: 3, retainedReferenced: 1, retainedRecent: 1, deleted: 1, deletedKeys: [staleOrphanKey], dryRun: false })
    expect(await fs.readFile(path.join(mediaDir, referencedKey), 'utf8')).toBe('ref')
    expect(await fs.readFile(path.join(mediaDir, recentOrphanKey), 'utf8')).toBe('recent')
    await expect(fs.stat(path.join(mediaDir, staleOrphanKey))).rejects.toThrow()
  })

  it('isMediaKeyReferenced legacy URL fallback query uses covering B-tree indexes instead of full table scans', () => {
    const db = getDb()
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${LEGACY_URL_REFERENCES_SQL}`)
      .all() as Array<{ detail: string }>

    const details = plan.map((row) => row.detail)
    expect(details.some((d) => /\bSCAN\b/.test(d))).toBe(false)
    expect(details.some((d) => d.includes('SEARCH') && d.includes('USING COVERING INDEX idx_cells_image_name'))).toBe(true)
    expect(details.some((d) => d.includes('SEARCH') && d.includes('USING COVERING INDEX idx_cells_illustration_path'))).toBe(true)
    expect(details.some((d) => d.includes('SEARCH') && d.includes('USING COVERING INDEX idx_template_cells_image_path'))).toBe(true)
  })

  it('collectOrphanedShareableMedia ignores ENOENT from concurrent deletes during stat and unlink', async () => {
    const db = getDb()
    const statGoneKey = 'illustrations/gone-before-stat.jpg'
    const unlinkGoneKey = 'templates/t9/gone-before-unlink.jpg'
    const survivingOrphanKey = 'templates/t9/still-there.jpg'

    await writeMedia(statGoneKey, 'vanishes before stat')
    await writeMedia(unlinkGoneKey, 'vanishes before unlink')
    await writeMedia(survivingOrphanKey, 'still there')

    const nowMs = Date.now()
    const oldTime = new Date(nowMs - 48 * 60 * 60 * 1000)
    for (const key of [statGoneKey, unlinkGoneKey, survivingOrphanKey]) {
      await fs.utimes(path.join(mediaDir, key), oldTime, oldTime)
    }

    const enoent = Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
    const origStat = fs.stat.bind(fs)
    const origUnlink = fs.unlink.bind(fs)
    const statSpy = vi.spyOn(fs, 'stat').mockImplementation(async (target, ...args) => {
      if (String(target).endsWith(statGoneKey)) throw enoent
      return origStat(target, ...(args as []))
    })
    const unlinkSpy = vi.spyOn(fs, 'unlink').mockImplementation(async (target) => {
      if (String(target).endsWith(unlinkGoneKey)) throw enoent
      return origUnlink(target)
    })

    try {
      const result = await collectOrphanedShareableMedia(db, mediaDir, {
        graceMs: 24 * 60 * 60 * 1000,
        dryRun: false,
        nowMs,
      })
      expect(result).toEqual({
        scanned: 2,
        retainedReferenced: 0,
        retainedRecent: 0,
        deleted: 1,
        deletedKeys: [survivingOrphanKey],
        dryRun: false,
      })
    } finally {
      statSpy.mockRestore()
      unlinkSpy.mockRestore()
    }
  })

  it('clones illustrations and completion even without a server photo or when copying a photo fails', async () => {
    const user = createTestUser()
    const board = await api().post('/api/boards').set('Authorization', authHeader(user.token)).send({})
    getDb().prepare("UPDATE cells SET illustration_path = 'templates/t2/c0.jpg', completed = 1, completed_at = '2026-01-01' WHERE board_id = ? AND position = 0").run(board.body.data.id)
    getDb().prepare("UPDATE cells SET image_name = 'photos/missing.jpg', completed = 1, completed_at = '2026-01-02' WHERE board_id = ? AND position = 1").run(board.body.data.id)
    const clone = await api().post(`/api/boards/${board.body.data.id}/clone`).set('Authorization', authHeader(user.token)).send({})
    expect(clone.status).toBe(201)
    expect(clone.body.data.cells[0]).toMatchObject({ illustrationPath: 'templates/t2/c0.jpg', completed: true, completedAt: '2026-01-01' })
    expect(clone.body.data.cells[1]).toMatchObject({ imageName: '', completed: true, completedAt: '2026-01-02' })
  })
})

const invalidCells = [
  null, 'cell', { position: 0, title: 7 }, { position: 0, title: null },
  { position: 0, title: 'word', completed: 'false' }, { position: 0, title: 'word', illustrationPath: {} },
  { position: -1, title: 'word' }, { position: 9, title: 'word' }, { position: 0.5, title: 'word' },
]

describe('write payload validation before side effects', () => {
  it.each(invalidCells)('rejects malformed board cells %j without moderation or writes', async cell => {
    const user = createTestUser()
    const board = await api().post('/api/boards').set('Authorization', authHeader(user.token)).send({})
    const response = await api().put(`/api/boards/${board.body.data.id}/cells`).set('Authorization', authHeader(user.token)).send({ cells: [cell] })
    expect(response.status).toBe(400)
    expect(checkText).not.toHaveBeenCalled()
    const read = await api().get(`/api/boards/${board.body.data.id}`).set('Authorization', authHeader(user.token))
    expect(read.body.data.cells).toEqual(board.body.data.cells)
  })

  it('rejects duplicate board positions while retaining partial updates', async () => {
    const user = createTestUser()
    const board = await api().post('/api/boards').set('Authorization', authHeader(user.token)).send({})
    const endpoint = `/api/boards/${board.body.data.id}/cells`
    await api().put(endpoint).set('Authorization', authHeader(user.token))
      .send({ cells: [{ position: 0, title: 'a' }, { position: 0, title: 'b' }] }).expect(400)
    expect(checkText).not.toHaveBeenCalled()
    await api().put(endpoint).set('Authorization', authHeader(user.token)).send({ cells: [{ position: 0, title: '', completed: false }] }).expect(200)
  })

  const malformedTemplates = [
    [], { title: 1 }, { title: 'x'.repeat(31) }, { description: {} }, { category: [] },
    { gridSize: '3' }, { gridSize: 3.5 }, { cells: [null, ...templateBody().cells.slice(1)] },
    { cells: templateBody().cells.map(c => ({ ...c, position: c.position + 99 })) },
    { cells: templateBody().cells.map(c => ({ ...c, position: 0 })) },
    { cells: templateBody().cells.map(c => ({ ...c, title: 42 })) },
    { cells: templateBody().cells.map(c => ({ ...c, title: 'x'.repeat(51) })) },
  ]

  it.each(malformedTemplates)('/api/templates rejects malformed template fields %j before persistence and moderation', async invalid => {
    const user = createTestUser()
    const body = Array.isArray(invalid) ? invalid : { ...templateBody(), ...invalid }
    const response = await api().post('/api/templates').set('Authorization', authHeader(user.token)).send(body)
    expect(response.status, JSON.stringify(body)).toBe(400)
    expect(checkText).not.toHaveBeenCalled()
    expect(getDb().prepare('SELECT COUNT(*) AS n FROM templates').get()).toEqual({ n: 0 })
  })
})
