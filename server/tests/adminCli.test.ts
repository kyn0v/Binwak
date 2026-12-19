import fs from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { config, parsePort, resolveJwtSecret } from '../src/config'
import { ensureSystemAdminUser, getDb } from '../src/db/database'
import { getStorage } from '../src/services/storage'
import { deleteUserCascade, getSystemStats, listUsers } from '../src/services/userService'
import { runAdminCommand } from '../src/cli/admin'
import {
  createBoundTestServer,
  createTestUser,
  type BoundTestServer,
} from './helpers'

const app = createApp()
let boundServer: BoundTestServer
const api = () => boundServer.request()

beforeAll(async () => {
  boundServer = await createBoundTestServer(app)
})

afterAll(async () => {
  await boundServer?.close()
})

async function writeUploadFile(key: string, content: string): Promise<string> {
  const fullPath = path.join(config.storage.localDir, key)
  await fs.mkdir(path.dirname(fullPath), { recursive: true })
  await fs.writeFile(fullPath, content)
  return fullPath
}

describe('userService.deleteUserCascade', () => {
  it('returns deleted=false when user does not exist', async () => {
    const result = await deleteUserCascade(getDb(), getStorage(), 999999)
    expect(result).toEqual({
      deleted: false,
      removedBoards: 0,
      removedTemplates: 0,
      removedFiles: 0,
    })
  })

  it('refuses to delete the system admin account', async () => {
    const db = getDb()
    const systemId = ensureSystemAdminUser(db)

    await expect(deleteUserCascade(db, getStorage(), systemId)).rejects.toThrow(/系统账号不可删除/)
    expect(db.prepare('SELECT id FROM users WHERE id = ?').get(systemId)).toBeTruthy()
  })

  it('cascades DB rows, deletes unreferenced private photos, and preserves shared photos & illustrations', async () => {
    const db = getDb()
    const storage = getStorage()

    const alice = createTestUser('cascade-alice')
    const bob = createTestUser('cascade-bob')

    // Alice owns 2 boards and 1 template
    const aliceBoard1 = Number(
      db.prepare("INSERT INTO boards (user_id, title, grid_size) VALUES (?, 'Alice B1', 3)").run(alice.userId).lastInsertRowid,
    )
    const aliceBoard2 = Number(
      db.prepare("INSERT INTO boards (user_id, title, grid_size) VALUES (?, 'Alice B2', 3)").run(alice.userId).lastInsertRowid,
    )
    const bobBoard = Number(
      db.prepare("INSERT INTO boards (user_id, title, grid_size) VALUES (?, 'Bob B1', 3)").run(bob.userId).lastInsertRowid,
    )

    const aliceOnlyPhoto = `photos/u${alice.userId}/private-only.jpg`
    const sharedPhoto = `photos/u${alice.userId}/shared-photo.jpg`
    const sharedIllustration = `illustrations/u${alice.userId}/shared-art.jpg`
    const templateAsset = `templates/t1/c0.jpg`

    const aliceOnlyFile = await writeUploadFile(aliceOnlyPhoto, 'alice private photo')
    const sharedPhotoFile = await writeUploadFile(sharedPhoto, 'still referenced by bob')
    const sharedIlluFile = await writeUploadFile(sharedIllustration, 'shared illustration')
    const templateAssetFile = await writeUploadFile(templateAsset, 'shared template art')

    db.prepare('INSERT INTO cells (board_id, position, title, image_name, illustration_path, completed) VALUES (?, 0, ?, ?, ?, 1)')
      .run(aliceBoard1, '咖啡店', aliceOnlyPhoto, sharedIllustration)
    db.prepare('INSERT INTO cells (board_id, position, title, image_name, illustration_path, completed) VALUES (?, 1, ?, ?, ?, 1)')
      .run(aliceBoard1, '书店', sharedPhoto, templateAsset)
    db.prepare('INSERT INTO cells (board_id, position, title) VALUES (?, 0, ?)')
      .run(aliceBoard2, '公园')

    // Bob still references sharedPhoto on his board
    db.prepare('INSERT INTO cells (board_id, position, title, image_name, completed) VALUES (?, 0, ?, ?, 1)')
      .run(bobBoard, '书店', sharedPhoto)

    const aliceTpl = Number(
      db.prepare("INSERT INTO templates (user_id, title, grid_size, visibility) VALUES (?, 'Alice Tpl', 3, 'public')").run(alice.userId).lastInsertRowid,
    )
    db.prepare('INSERT INTO template_cells (template_id, position, title, image_path) VALUES (?, 0, ?, ?)')
      .run(aliceTpl, '咖啡店', sharedIllustration)

    const bobTpl = Number(
      db.prepare("INSERT INTO templates (user_id, title, grid_size, visibility) VALUES (?, 'Bob Tpl', 3, 'public')").run(bob.userId).lastInsertRowid,
    )
    db.prepare('INSERT INTO template_favorites (user_id, template_id) VALUES (?, ?)').run(alice.userId, bobTpl)
    db.prepare('INSERT INTO template_uses (user_id, template_id) VALUES (?, ?)').run(alice.userId, bobTpl)

    const result = await deleteUserCascade(db, storage, alice.userId)
    expect(result).toEqual({
      deleted: true,
      removedBoards: 2,
      removedTemplates: 1,
      removedFiles: 1,
    })

    // Alice's DB rows are completely cascaded
    expect(db.prepare('SELECT id FROM users WHERE id = ?').get(alice.userId)).toBeUndefined()
    expect(db.prepare('SELECT id FROM boards WHERE user_id = ?').all(alice.userId)).toEqual([])
    expect(db.prepare('SELECT id FROM cells WHERE board_id IN (?, ?)').all(aliceBoard1, aliceBoard2)).toEqual([])
    expect(db.prepare('SELECT id FROM templates WHERE user_id = ?').all(alice.userId)).toEqual([])
    expect(db.prepare('SELECT id FROM template_cells WHERE template_id = ?').all(aliceTpl)).toEqual([])
    expect(db.prepare('SELECT id FROM template_favorites WHERE user_id = ?').all(alice.userId)).toEqual([])
    expect(db.prepare('SELECT id FROM template_uses WHERE user_id = ?').all(alice.userId)).toEqual([])

    // Bob's rows remain intact
    expect(db.prepare('SELECT id FROM users WHERE id = ?').get(bob.userId)).toBeTruthy()
    expect(db.prepare('SELECT id FROM boards WHERE id = ?').get(bobBoard)).toBeTruthy()

    // Unreferenced private photo removed; shared photo and shareable illustrations preserved
    await expect(fs.access(aliceOnlyFile)).rejects.toThrow()
    expect(await fs.readFile(sharedPhotoFile, 'utf8')).toBe('still referenced by bob')
    expect(await fs.readFile(sharedIlluFile, 'utf8')).toBe('shared illustration')
    expect(await fs.readFile(templateAssetFile, 'utf8')).toBe('shared template art')
  })
})

describe('Admin CLI runAdminCommand', () => {
  it('prints usage for help and fails cleanly on empty or unknown commands', async () => {
    const help = await runAdminCommand(['help'])
    expect(help.exitCode).toBe(0)
    expect(help.output).toContain('Binwak Admin CLI')
    expect(help.output).toContain('delete-user <id>')

    const missing = await runAdminCommand([])
    expect(missing.exitCode).toBe(1)
    expect(missing.output).toContain('Missing command')

    const unknown = await runAdminCommand(['nope'])
    expect(unknown.exitCode).toBe(1)
    expect(unknown.output).toContain('Unknown command')
  })

  it('stats returns accurate user, board, cell, completed cell, and template counts', async () => {
    const db = getDb()
    const u = createTestUser('stats-u1')
    const boardId = Number(
      db.prepare("INSERT INTO boards (user_id, title, grid_size) VALUES (?, 'B1', 3)").run(u.userId).lastInsertRowid,
    )
    db.prepare("INSERT INTO cells (board_id, position, title, completed) VALUES (?, 0, 'A', 1)").run(boardId)
    db.prepare("INSERT INTO cells (board_id, position, title, completed) VALUES (?, 1, 'B', 0)").run(boardId)
    db.prepare("INSERT INTO templates (user_id, title, grid_size, status, visibility) VALUES (?, 'T1', 3, 'active', 'public')").run(u.userId)
    db.prepare("INSERT INTO templates (user_id, title, grid_size, status, visibility) VALUES (?, 'T2', 3, 'hidden', 'public')").run(u.userId)
    db.prepare("INSERT INTO templates (user_id, title, grid_size, status, visibility) VALUES (?, 'T3', 3, 'deleted', 'unlisted')").run(u.userId)

    const res = await runAdminCommand(['stats'], { db, storage: getStorage() })
    expect(res.exitCode).toBe(0)
    const parsed = JSON.parse(res.output)
    expect(parsed).toEqual(getSystemStats(db))
    // System admin user + stats-u1 = 2 users
    expect(parsed.users).toBe(2)
    expect(parsed.boards).toBe(1)
    expect(parsed.cells).toBe(2)
    expect(parsed.completedCells).toBe(1)
    expect(parsed.templates).toEqual({ active: 1, hidden: 1, deleted: 1, total: 3 })
  })

  it('list-users supports pagination (--limit / --offset) and rejects invalid options', async () => {
    const db = getDb()
    createTestUser('list-u1')
    createTestUser('list-u2')
    createTestUser('list-u3')

    const all = listUsers(db, { limit: 20, offset: 0 })
    expect(all.total).toBe(4) // system + 3 test users

    const page = await runAdminCommand(['list-users', '--limit', '2', '--offset', '1'], { db })
    expect(page.exitCode).toBe(0)
    const body = JSON.parse(page.output)
    expect(body.total).toBe(4)
    expect(body.limit).toBe(2)
    expect(body.offset).toBe(1)
    expect(body.users).toHaveLength(2)

    const badLimit = await runAdminCommand(['list-users', '--limit', '0'], { db })
    expect(badLimit.exitCode).toBe(1)

    const badFlag = await runAdminCommand(['list-users', '--bogus'], { db })
    expect(badFlag.exitCode).toBe(1)
  })

  it('delete-user cascades deletion, handles missing user, protects system user, and validates id', async () => {
    const db = getDb()
    const storage = getStorage()
    const u = createTestUser('cli-del-u1')
    const boardId = Number(
      db.prepare("INSERT INTO boards (user_id, title, grid_size) VALUES (?, 'DelBoard', 3)").run(u.userId).lastInsertRowid,
    )
    const photoKey = `photos/u${u.userId}/cli-del.jpg`
    const filePath = await writeUploadFile(photoKey, 'bye')
    db.prepare("INSERT INTO cells (board_id, position, title, image_name, completed) VALUES (?, 0, 'X', ?, 1)").run(boardId, photoKey)

    const ok = await runAdminCommand(['delete-user', String(u.userId)], { db, storage })
    expect(ok.exitCode).toBe(0)
    expect(JSON.parse(ok.output)).toEqual({
      userId: u.userId,
      deleted: true,
      removedBoards: 1,
      removedTemplates: 0,
      removedFiles: 1,
    })
    await expect(fs.access(filePath)).rejects.toThrow()

    const missing = await runAdminCommand(['delete-user', '99999'], { db, storage })
    expect(missing.exitCode).toBe(1)
    expect(JSON.parse(missing.output).deleted).toBe(false)

    const systemId = ensureSystemAdminUser(db)
    const sys = await runAdminCommand(['delete-user', String(systemId)], { db, storage })
    expect(sys.exitCode).toBe(1)
    expect(sys.output).toContain('系统账号不可删除')

    const badId = await runAdminCommand(['delete-user', 'abc'], { db, storage })
    expect(badId.exitCode).toBe(1)
  })

  it('list-templates filters by --status and --visibility, and hide/show/pin/unpin update DB', async () => {
    const db = getDb()
    const u = createTestUser('cli-tpl-u1')
    const tPublic = Number(
      db.prepare("INSERT INTO templates (user_id, title, grid_size, status, visibility) VALUES (?, 'Public Active', 3, 'active', 'public')").run(u.userId).lastInsertRowid,
    )
    const tUnlisted = Number(
      db.prepare("INSERT INTO templates (user_id, title, grid_size, status, visibility) VALUES (?, 'Unlisted Active', 3, 'active', 'unlisted')").run(u.userId).lastInsertRowid,
    )
    const tHidden = Number(
      db.prepare("INSERT INTO templates (user_id, title, grid_size, status, visibility) VALUES (?, 'Public Hidden', 3, 'hidden', 'public')").run(u.userId).lastInsertRowid,
    )

    const allRes = await runAdminCommand(['list-templates'], { db })
    expect(allRes.exitCode).toBe(0)
    expect(JSON.parse(allRes.output).total).toBe(3)

    const unlistedRes = await runAdminCommand(['list-templates', '--visibility', 'unlisted'], { db })
    expect(unlistedRes.exitCode).toBe(0)
    expect(JSON.parse(unlistedRes.output).templates.map((t: { id: number }) => t.id)).toEqual([tUnlisted])

    const hiddenPublicRes = await runAdminCommand(['list-templates', '--status', 'hidden', '--visibility', 'public'], { db })
    expect(hiddenPublicRes.exitCode).toBe(0)
    expect(JSON.parse(hiddenPublicRes.output).templates.map((t: { id: number }) => t.id)).toEqual([tHidden])

    // hide-template & show-template
    const hideRes = await runAdminCommand(['hide-template', String(tPublic)], { db })
    expect(hideRes.exitCode).toBe(0)
    expect(JSON.parse(hideRes.output)).toEqual({ id: tPublic, status: 'hidden' })
    expect((db.prepare('SELECT status FROM templates WHERE id = ?').get(tPublic) as { status: string }).status).toBe('hidden')

    const showRes = await runAdminCommand(['show-template', String(tPublic)], { db })
    expect(showRes.exitCode).toBe(0)
    expect(JSON.parse(showRes.output)).toEqual({ id: tPublic, status: 'active' })
    expect((db.prepare('SELECT status FROM templates WHERE id = ?').get(tPublic) as { status: string }).status).toBe('active')

    // pin-template & unpin-template
    const pinRes = await runAdminCommand(['pin-template', String(tPublic)], { db })
    expect(pinRes.exitCode).toBe(0)
    expect(JSON.parse(pinRes.output)).toEqual({ id: tPublic, isPinned: true })
    expect((db.prepare('SELECT is_pinned FROM templates WHERE id = ?').get(tPublic) as { is_pinned: number }).is_pinned).toBe(1)

    const unpinRes = await runAdminCommand(['unpin-template', String(tPublic)], { db })
    expect(unpinRes.exitCode).toBe(0)
    expect(JSON.parse(unpinRes.output)).toEqual({ id: tPublic, isPinned: false })
    expect((db.prepare('SELECT is_pinned FROM templates WHERE id = ?').get(tPublic) as { is_pinned: number }).is_pinned).toBe(0)

    // Invalid template args / missing IDs
    expect((await runAdminCommand(['hide-template', '99999'], { db })).exitCode).toBe(1)
    expect((await runAdminCommand(['pin-template', '99999'], { db })).exitCode).toBe(1)
    expect((await runAdminCommand(['list-templates', '--status', 'invalid'], { db })).exitCode).toBe(1)
    expect((await runAdminCommand(['list-templates', '--visibility', 'private'], { db })).exitCode).toBe(1)
  })

  it('gc-media rejects non-local storage driver unless uploadDir is explicitly provided', async () => {
    const db = getDb()
    const originalDriver = config.storage.driver
    config.storage.driver = 'oss'
    try {
      const rejected = await runAdminCommand(['gc-media'], { db })
      expect(rejected.exitCode).toBe(1)
      expect(rejected.output).toContain('local storage driver')
      expect(rejected.output).toContain('oss')

      // Explicit uploadDir override still works
      const allowed = await runAdminCommand(['gc-media', '--dry-run'], { db, uploadDir: config.uploadDir })
      expect(allowed.exitCode).toBe(0)
      expect(JSON.parse(allowed.output).dryRun).toBe(true)
    } finally {
      config.storage.driver = originalDriver
    }
  })
})

describe('retired HTTP routes return 404', () => {
  it('returns 404 for /api/admin, /api/wordbank, and /api/illustrations', async () => {
    expect((await api().get('/api/admin/stats')).status).toBe(404)
    expect((await api().post('/api/admin/login').send({ username: 'a', password: 'b' })).status).toBe(404)
    expect((await api().get('/api/wordbank')).status).toBe(404)
    expect((await api().get('/api/illustrations')).status).toBe(404)
  })
})

describe('config validation and storage path unification', () => {
  it('validates PORT strictly within 1..65535', () => {
    expect(parsePort(undefined)).toBe(3000)
    expect(parsePort('')).toBe(3000)
    expect(parsePort('1')).toBe(1)
    expect(parsePort('8080')).toBe(8080)
    expect(parsePort('65535')).toBe(65535)

    for (const bad of ['NaN', 'abc', '0', '-1', '65536', '3000abc', '3000.5']) {
      expect(() => parsePort(bad)).toThrow(/Invalid PORT/)
    }
  })

  it('rejects missing or placeholder JWT secrets in production', () => {
    expect(() => resolveJwtSecret('JWT_SECRET', undefined, 'production', 'dev-secret-change-me')).toThrow(/JWT_SECRET/)
    expect(() => resolveJwtSecret('JWT_SECRET', 'change-me-to-a-random-secret', 'production', 'dev-secret-change-me')).toThrow(/placeholder/i)
    expect(() => resolveJwtSecret('JWT_REFRESH_SECRET', 'change-me-to-another-random-secret', 'production', 'dev-refresh-secret-change-me')).toThrow(/placeholder/i)
    expect(resolveJwtSecret('JWT_SECRET', 'a-real-random-prod-secret-999', 'production', 'dev-secret-change-me')).toBe('a-real-random-prod-secret-999')
    expect(resolveJwtSecret('JWT_SECRET', undefined, 'development', 'dev-secret-change-me')).toBe('dev-secret-change-me')
  })

  it('keeps config.uploadDir and config.storage.localDir synchronized in both directions', () => {
    const original = config.storage.localDir
    try {
      config.uploadDir = '/tmp/binwak-via-upload-dir'
      expect(config.storage.localDir).toBe('/tmp/binwak-via-upload-dir')
      expect(config.uploadDir).toBe('/tmp/binwak-via-upload-dir')

      config.storage.localDir = '/tmp/binwak-via-local-dir'
      expect(config.uploadDir).toBe('/tmp/binwak-via-local-dir')
      expect(config.storage.localDir).toBe('/tmp/binwak-via-local-dir')
    } finally {
      config.storage.localDir = original
    }
  })
})
