import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { createApp } from '../src/app'
import {
  createTestUser,
  authHeader,
  createBoundTestServer,
  type BoundTestServer,
} from './helpers'
import { ensureSystemAdminUser, getDb } from '../src/db/database'
import { config } from '../src/config'

vi.mock('../src/services/moderation', () => ({
  checkText: vi.fn().mockResolvedValue({ pass: true, suggest: 'pass', label: 100 }),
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

/** Helper: create a 3×3 template */
function make3x3(overrides: Record<string, any> = {}) {
  return {
    title: '测试模板',
    gridSize: 3,
    cells: Array.from({ length: 9 }, (_, j) => ({ position: j, title: `格子${j}` })),
    ...overrides,
  }
}

describe('Templates API', () => {
  // ── GET /api/templates (public) ──
  describe('GET /api/templates', () => {
    it('returns empty list when no templates exist', async () => {
      const res = await api().get('/api/templates')

      expect(res.status).toBe(200)
      expect(res.body.success).toBe(true)
      expect(res.body.data.templates).toEqual([])
      expect(res.body.data.total).toBe(0)
    })

    it('returns paginated list of templates', async () => {
      const { token } = createTestUser()

      // Create 3 templates
      for (let i = 1; i <= 3; i++) {
        await api()
          .post('/api/templates')
          .set('Authorization', authHeader(token))
          .send(make3x3({ title: `模板${i}`, category: 'creative' }))
      }

      const res = await api().get('/api/templates?limit=2&page=1')

      expect(res.status).toBe(200)
      expect(res.body.data.templates).toHaveLength(2)
      expect(res.body.data.total).toBe(3)
    })

    it('filters by category', async () => {
      const { token } = createTestUser()

      await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '城市探索', category: 'creative' }))

      await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '运动打卡', category: 'nicetry' }))

      const res = await api().get('/api/templates?category=creative')

      expect(res.status).toBe(200)
      expect(res.body.data.templates).toHaveLength(1)
      expect(res.body.data.templates[0].category).toBe('creative')
    })

    it('recommend sort: pinned templates come first', async () => {
      const { token } = createTestUser()
      const db = getDb()

      const a = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '普通模板' }))

      const b = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '置顶模板' }))

      db.prepare('UPDATE templates SET is_pinned = 1 WHERE id = ?').run(b.body.data.id)

      const res = await api().get('/api/templates?sort=recommend')

      expect(res.status).toBe(200)
      expect(res.body.data.templates[0].title).toBe('置顶模板')
    })

    it('recommend sort: higher favorite_count ranks higher', async () => {
      const { token } = createTestUser()
      const { token: t2 } = createTestUser('faver2')

      const a = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '普通模板' }))

      const b = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '热门模板' }))

      // Favorite b
      await api()
        .post(`/api/templates/${b.body.data.id}/favorite`)
        .set('Authorization', authHeader(t2))

      const res = await api().get('/api/templates?sort=recommend')

      expect(res.body.data.templates[0].title).toBe('热门模板')
    })

    it('recommend sort: pinned first, then by favorite count', async () => {
      const { token } = createTestUser()
      const { token: t2 } = createTestUser('faver3')
      const db = getDb()

      // Template A: favorited, not pinned
      const a = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '热门模板' }))
      await api()
        .post(`/api/templates/${a.body.data.id}/favorite`)
        .set('Authorization', authHeader(t2))

      // Template B: pinned, not favorited
      const b = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '置顶模板' }))
      db.prepare('UPDATE templates SET is_pinned = 1 WHERE id = ?').run(b.body.data.id)

      const res = await api().get('/api/templates?sort=recommend')

      expect(res.body.data.templates[0].title).toBe('置顶模板') // pinned first
      expect(res.body.data.templates[1].title).toBe('热门模板')
    })

    it('searches by keyword', async () => {
      const { token } = createTestUser()

      await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '北京城市探索' }))

      await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '运动健身挑战' }))

      const res = await api().get('/api/templates?keyword=城市')

      expect(res.status).toBe(200)
      expect(res.body.data.templates).toHaveLength(1)
      expect(res.body.data.templates[0].title).toBe('北京城市探索')
    })

    it('returns authorName and isFavorite for authenticated users', async () => {
      const { token, userId } = createTestUser()
      const db = getDb()
      db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run('测试作者', userId)

      const createRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '作者测试' }))

      // Favorite it
      await api()
        .post(`/api/templates/${createRes.body.data.id}/favorite`)
        .set('Authorization', authHeader(token))

      const res = await api()
        .get('/api/templates')
        .set('Authorization', authHeader(token))

      const tpl = res.body.data.templates[0]
      expect(tpl.authorName).toBe('测试作者')
      expect(tpl.isFavorite).toBe(true)
      expect(tpl.favoriteCount).toBe(1)
    })

    it('sorts by newest by default', async () => {
      const { token } = createTestUser()

      const res1 = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '旧模板' }))

      const res2 = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '新模板' }))

      const res = await api().get('/api/templates?sort=newest')

      expect(res.status).toBe(200)
      expect(res.body.data.templates[0].id).toBe(res2.body.data.id)
      expect(res.body.data.templates[1].id).toBe(res1.body.data.id)
    })

    it('sorts by popular (is_pinned DESC, use_count DESC, created_at DESC)', async () => {
      const { token } = createTestUser('pop-creator')
      const { token: u1 } = createTestUser('pop-u1')
      const { token: u2 } = createTestUser('pop-u2')
      const db = getDb()

      const tLow = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '低使用模板' }))

      const tHigh = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '高使用模板' }))

      const tPinned = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '置顶零使用模板' }))

      await api().post(`/api/templates/${tHigh.body.data.id}/use`).set('Authorization', authHeader(u1))
      await api().post(`/api/templates/${tHigh.body.data.id}/use`).set('Authorization', authHeader(u2))
      await api().post(`/api/templates/${tLow.body.data.id}/use`).set('Authorization', authHeader(u1))
      db.prepare('UPDATE templates SET is_pinned = 1 WHERE id = ?').run(tPinned.body.data.id)

      const res = await api().get('/api/templates?sort=popular')
      expect(res.status).toBe(200)
      expect(res.body.data.templates.map((t: any) => t.title)).toEqual([
        '置顶零使用模板',
        '高使用模板',
        '低使用模板',
      ])
    })

    it('GET /api/templates/mine computes real isFavorite', async () => {
      const { token } = createTestUser('mine-fav-user')
      const t1 = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '已收藏的自建模板' }))
      const t2 = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '未收藏的自建模板' }))

      await api()
        .post(`/api/templates/${t1.body.data.id}/favorite`)
        .set('Authorization', authHeader(token))

      const res = await api()
        .get('/api/templates/mine')
        .set('Authorization', authHeader(token))

      expect(res.status).toBe(200)
      const byId = new Map<number, any>(res.body.data.templates.map((t: any) => [t.id, t]))
      expect(byId.get(t1.body.data.id).isFavorite).toBe(true)
      expect(byId.get(t2.body.data.id).isFavorite).toBe(false)
    })

    it('GET /api/templates/mine returns only current user templates', async () => {
      const userA = createTestUser('openid-A')
      const userB = createTestUser('openid-B')

      await api().post('/api/templates').set('Authorization', authHeader(userA.token))
        .send(make3x3({ title: 'A 的模板' }))
      await api().post('/api/templates').set('Authorization', authHeader(userB.token))
        .send(make3x3({ title: 'B 的模板' }))

      const res = await api().get('/api/templates/mine')
        .set('Authorization', authHeader(userA.token))

      expect(res.status).toBe(200)
      expect(res.body.data.templates).toHaveLength(1)
      expect(res.body.data.templates[0].title).toBe('A 的模板')
    })

    it('GET /api/templates/mine requires authentication', async () => {
      const res = await api().get('/api/templates/mine')
      expect(res.status).toBe(401)
    })

    it('uses official author name for system templates', async () => {
      const db = getDb()
      const systemUserId = ensureSystemAdminUser(db)
      const result = db.prepare(`
        INSERT INTO templates (user_id, title, description, grid_size, category, status)
        VALUES (?, '系统模板', '', 3, 'creative', 'active')
      `).run(systemUserId)
      const templateId = result.lastInsertRowid as number
      const insertCell = db.prepare('INSERT INTO template_cells (template_id, position, title) VALUES (?, ?, ?)')
      for (let i = 0; i < 9; i++) insertCell.run(templateId, i, `格子${i}`)

      const res = await api().get('/api/templates')

      expect(res.status).toBe(200)
      expect(res.body.data.templates[0].authorName).toBe('Binwak')
    })
  })

  // ── GET /api/templates/:id ──
  describe('GET /api/templates/:id', () => {
    it('returns template details with new fields', async () => {
      const { token } = createTestUser()

      const createRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '详情测试', description: '这是一个测试模板', category: 'creative' }))

      const res = await api().get(`/api/templates/${createRes.body.data.id}`)

      expect(res.status).toBe(200)
      expect(res.body.data.title).toBe('详情测试')
      expect(res.body.data.description).toBe('这是一个测试模板')
      expect(res.body.data.cells).toHaveLength(9)
      expect(res.body.data.category).toBe('creative')
      expect(res.body.data.isPinned).toBe(false)
      expect(res.body.data.favoriteCount).toBe(0)
      expect(res.body.data.isFavorite).toBe(false)
      expect(res.body.data.authorName).toBeDefined()
    })

    it('returns 404 for non-existent template', async () => {
      const res = await api().get('/api/templates/99999')

      expect(res.status).toBe(404)
      expect(res.body.success).toBe(false)
    })
  })

  // ── POST /api/templates (create) ──
  describe('POST /api/templates', () => {
    it('requires authentication', async () => {
      const res = await api()
        .post('/api/templates')
        .send(make3x3({ title: '无授权模板' }))

      expect(res.status).toBe(401)
    })

    it('creates a template successfully and returns real authorName', async () => {
      const { token, userId } = createTestUser()
      getDb().prepare('UPDATE users SET nickname = ? WHERE id = ?').run('漫步达人', userId)

      const res = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '我的模板', description: '适合周末探索', category: 'creative' }))

      expect(res.status).toBe(201)
      expect(res.body.success).toBe(true)
      expect(res.body.data.title).toBe('我的模板')
      expect(res.body.data.authorName).toBe('漫步达人')
      expect(res.body.data.visibility).toBe('public')
      expect(res.body.data.isPinned).toBe(false)
      expect(res.body.data.favoriteCount).toBe(0)
      expect(res.body.data.useCount).toBe(0)
    })

    it('supports unlisted visibility: hidden from Plaza list, requires shareToken for non-owner read/use, usable with sourceTemplateId', async () => {
      const { token: creatorToken } = createTestUser('unlisted-creator')
      const { token: friendToken } = createTestUser('unlisted-friend')

      const createRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(creatorToken))
        .send(make3x3({ title: '好友私密分享卡', visibility: 'unlisted' }))

      expect(createRes.status).toBe(201)
      expect(createRes.body.data.visibility).toBe('unlisted')
      expect(typeof createRes.body.data.shareToken).toBe('string')
      expect(createRes.body.data.shareToken.length).toBeGreaterThanOrEqual(16)
      const templateId = createRes.body.data.id
      const shareToken = createRes.body.data.shareToken as string

      // Excluded from public Plaza list
      const listRes = await api().get('/api/templates')
      expect(listRes.status).toBe(200)
      expect(listRes.body.data.templates.some((t: any) => t.id === templateId)).toBe(false)

      // Blocked without shareToken for anonymous/non-owner callers (prevents ID enumeration)
      const noTokenDetailRes = await api().get(`/api/templates/${templateId}`)
      expect(noTokenDetailRes.status).toBe(404)

      const badTokenUseRes = await api()
        .post(`/api/templates/${templateId}/use`)
        .set('Authorization', authHeader(friendToken))
        .send({ token: 'wrong-token' })
      expect(badTokenUseRes.status).toBe(404)

      // Owner can read directly without passing shareToken
      const ownerDetailRes = await api()
        .get(`/api/templates/${templateId}`)
        .set('Authorization', authHeader(creatorToken))
      expect(ownerDetailRes.status).toBe(200)
      expect(ownerDetailRes.body.data.shareToken).toBe(shareToken)

      // Readable directly via GET /api/templates/:id?token=...
      const detailRes = await api().get(`/api/templates/${templateId}?token=${encodeURIComponent(shareToken)}`)
      expect(detailRes.status).toBe(200)
      expect(detailRes.body.data.title).toBe('好友私密分享卡')
      expect(detailRes.body.data.visibility).toBe('unlisted')

      // Usable via POST /api/templates/:id/use with shareToken and persists sourceTemplateId + consistent Board fields
      const useRes = await api()
        .post(`/api/templates/${templateId}/use`)
        .set('Authorization', authHeader(friendToken))
        .send({ token: shareToken })
      expect(useRes.status).toBe(201)
      expect(useRes.body.data.sourceTemplateId).toBe(templateId)
      expect(useRes.body.data.isFavorite).toBe(false)
      expect(useRes.body.data.publishedTemplateId).toBeNull()
      expect(useRes.body.data.cells[0].completedAt).toBeUndefined()

      // Rejects invalid visibility values
      const badVis = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(creatorToken))
        .send(make3x3({ title: '非法可见性', visibility: 'secret' }))
      expect(badVis.status).toBe(400)
    })

    it('gates public Plaza endpoints with 403 when ENABLE_PLAZA is disabled while preserving unlisted P2P share', async () => {
      const { token: creatorToken } = createTestUser('plaza-gate-creator')
      const { token: friendToken } = createTestUser('plaza-gate-friend')
      const prevEnablePlaza = config.features.enablePlaza
      ;(config.features as { enablePlaza: boolean }).enablePlaza = false

      try {
        const listRes = await api().get('/api/templates')
        expect(listRes.status).toBe(403)

        const mineRes = await api()
          .get('/api/templates/mine')
          .set('Authorization', authHeader(creatorToken))
        expect(mineRes.status).toBe(403)

        const pubRes = await api()
          .post('/api/templates')
          .set('Authorization', authHeader(creatorToken))
          .send(make3x3({ title: '尝试发广场', visibility: 'public' }))
        expect(pubRes.status).toBe(403)

        // Unlisted P2P snapshot remains fully operational
        const unlistedRes = await api()
          .post('/api/templates')
          .set('Authorization', authHeader(creatorToken))
          .send(make3x3({ title: '好友分享卡', visibility: 'unlisted' }))
        expect(unlistedRes.status).toBe(201)
        const { id, shareToken } = unlistedRes.body.data

        const detailRes = await api().get(`/api/templates/${id}?token=${encodeURIComponent(shareToken)}`)
        expect(detailRes.status).toBe(200)

        const useRes = await api()
          .post(`/api/templates/${id}/use`)
          .set('Authorization', authHeader(friendToken))
          .send({ token: shareToken })
        expect(useRes.status).toBe(201)
      } finally {
        ;(config.features as { enablePlaza: boolean }).enablePlaza = prevEnablePlaza
      }
    })

    it('snapshots UGC cells[].illustrationPath directly without legacy illustrations table and rejects unsafe keys', async () => {
      const { token: creatorToken } = createTestUser('ugc-creator')
      const { token: userToken } = createTestUser('ugc-user')

      const cells = Array.from({ length: 9 }, (_, j) => ({
        position: j,
        title: `格${j}`,
        ...(j === 0 ? { illustrationPath: 'illustrations/u1/ugc-art.png' } : {}),
        ...(j === 1 ? { illustrationPath: 'templates/t9/snap.jpg' } : {}),
      }))

      const createRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(creatorToken))
        .send({ title: 'UGC配图模板', gridSize: 3, visibility: 'unlisted', cells })

      expect(createRes.status).toBe(201)
      expect(createRes.body.data.cells[0].illustrationPath).toBe('illustrations/u1/ugc-art.png')
      expect(createRes.body.data.cells[0].imageUrl).toContain('illustrations/u1/ugc-art.png')
      expect(createRes.body.data.cells[1].illustrationPath).toBe('templates/t9/snap.jpg')

      const useRes = await api()
        .post(`/api/templates/${createRes.body.data.id}/use`)
        .set('Authorization', authHeader(userToken))
        .send({ token: createRes.body.data.shareToken })
      expect(useRes.status).toBe(201)
      expect(useRes.body.data.cells[0].illustrationPath).toBe('illustrations/u1/ugc-art.png')
      expect(useRes.body.data.cells[1].illustrationPath).toBe('templates/t9/snap.jpg')

      // Reject private photos/ key
      const badPrivate = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(creatorToken))
        .send({
          title: '非法私图',
          gridSize: 3,
          cells: Array.from({ length: 9 }, (_, j) => ({
            position: j,
            title: `格${j}`,
            ...(j === 0 ? { illustrationPath: 'photos/u99/secret.jpg' } : {}),
          })),
        })
      expect(badPrivate.status).toBe(400)

      // Reject path-traversal key
      const badTraversal = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(creatorToken))
        .send({
          title: '路径穿越',
          gridSize: 3,
          cells: Array.from({ length: 9 }, (_, j) => ({
            position: j,
            title: `格${j}`,
            ...(j === 0 ? { illustrationPath: 'illustrations/../../etc/passwd' } : {}),
          })),
        })
      expect(badTraversal.status).toBe(400)
    })

    it('validates required fields', async () => {
      const { token } = createTestUser()

      const res = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send({ description: '没有标题' })

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
    })

    it('validates gridSize matches cells count', async () => {
      const { token } = createTestUser()

      const res = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send({
          title: '错误格子数',
          gridSize: 3,
          cells: [{ position: 0, title: '只有一个' }],
        })

      expect(res.status).toBe(400)
      expect(res.body.error).toContain('cells')
    })

    it('validates gridSize range (3-7)', async () => {
      const { token } = createTestUser()

      const res = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send({
          title: '太大了',
          gridSize: 10,
          cells: Array.from({ length: 100 }, (_, j) => ({ position: j, title: `格子${j}` })),
        })

      expect(res.status).toBe(400)
      expect(res.body.error).toContain('gridSize')
    })

    it('validates title max length', async () => {
      const { token } = createTestUser()

      const res = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '这是一个超级长的标题用来测试标题长度校验的啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊' }))

      expect(res.status).toBe(400)
      expect(res.body.error).toContain('标题')
    })

    it('validates description max length', async () => {
      const { token } = createTestUser()

      const res = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ description: 'x'.repeat(101) }))

      expect(res.status).toBe(400)
      expect(res.body.error).toContain('描述')
    })
  })

  // ── POST /api/templates/:id/favorite ──
  describe('POST /api/templates/:id/favorite', () => {
    it('requires authentication', async () => {
      const res = await api().post('/api/templates/1/favorite')
      expect(res.status).toBe(401)
    })

    it('favorites a template (toggle on)', async () => {
      const { token } = createTestUser()
      const { token: t2 } = createTestUser('faver4')

      const createRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '可赞模板' }))

      const res = await api()
        .post(`/api/templates/${createRes.body.data.id}/favorite`)
        .set('Authorization', authHeader(t2))

      expect(res.status).toBe(200)
      expect(res.body.data.favorite).toBe(true)
      expect(res.body.data.favoriteCount).toBe(1)
    })

    it('unfavorites a template (toggle off)', async () => {
      const { token } = createTestUser()
      const { token: t2 } = createTestUser('faver5')

      const createRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '取赞模板' }))

      // Favorite
      await api()
        .post(`/api/templates/${createRes.body.data.id}/favorite`)
        .set('Authorization', authHeader(t2))

      // Unfavorite
      const res = await api()
        .post(`/api/templates/${createRes.body.data.id}/favorite`)
        .set('Authorization', authHeader(t2))

      expect(res.body.data.favorite).toBe(false)
      expect(res.body.data.favoriteCount).toBe(0)
    })

    it('multiple users can favorite the same template', async () => {
      const { token } = createTestUser()
      const { token: t2 } = createTestUser('faverA')
      const { token: t3 } = createTestUser('faverB')

      const createRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '多赞模板' }))

      await api()
        .post(`/api/templates/${createRes.body.data.id}/favorite`)
        .set('Authorization', authHeader(t2))

      const res = await api()
        .post(`/api/templates/${createRes.body.data.id}/favorite`)
        .set('Authorization', authHeader(t3))

      expect(res.body.data.favoriteCount).toBe(2)
    })

    it('returns 404 for non-existent template', async () => {
      const { token } = createTestUser()

      const res = await api()
        .post('/api/templates/99999/favorite')
        .set('Authorization', authHeader(token))

      expect(res.status).toBe(404)
    })
  })

  // ── POST /api/templates/:id/use ──
  describe('POST /api/templates/:id/use', () => {
    it('requires authentication', async () => {
      const res = await api().post('/api/templates/1/use')

      expect(res.status).toBe(401)
    })

    it('creates a new board from template', async () => {
      const { token: creatorToken } = createTestUser('creator')
      const { token: userToken } = createTestUser('user')

      const templateRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(creatorToken))
        .send(make3x3({ title: '可用模板' }))

      const useRes = await api()
        .post(`/api/templates/${templateRes.body.data.id}/use`)
        .set('Authorization', authHeader(userToken))

      expect(useRes.status).toBe(201)
      expect(useRes.body.data.title).toBe('可用模板')
      expect(useRes.body.data.cells).toHaveLength(9)
      expect(useRes.body.data.cells[0].title).toBe('格子0')
    })

    it('increments useCount on template', async () => {
      const { token: creatorToken } = createTestUser('creator2')
      const { token: userToken } = createTestUser('user2')

      const templateRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(creatorToken))
        .send(make3x3({ title: '计数模板' }))

      await api()
        .post(`/api/templates/${templateRes.body.data.id}/use`)
        .set('Authorization', authHeader(userToken))

      const detailRes = await api().get(`/api/templates/${templateRes.body.data.id}`)

      expect(detailRes.body.data.useCount).toBe(1)
    })

    it('returns 404 for non-existent template', async () => {
      const { token } = createTestUser()

      const res = await api()
        .post('/api/templates/99999/use')
        .set('Authorization', authHeader(token))

      expect(res.status).toBe(404)
    })

    it('does not increment useCount when same user uses template again', async () => {
      const { token: creatorToken } = createTestUser('dedup-creator')
      const { token: userToken } = createTestUser('dedup-user')

      const templateRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(creatorToken))
        .send(make3x3({ title: '去重模板' }))

      const templateId = templateRes.body.data.id

      // First use — should increment
      await api()
        .post(`/api/templates/${templateId}/use`)
        .set('Authorization', authHeader(userToken))

      // Second use by same user — should NOT increment
      await api()
        .post(`/api/templates/${templateId}/use`)
        .set('Authorization', authHeader(userToken))

      const detailRes = await api().get(`/api/templates/${templateId}`)
      expect(detailRes.body.data.useCount).toBe(1)
    })

    it('increments useCount for different users', async () => {
      const { token: creatorToken } = createTestUser('multi-creator')
      const { token: user1Token } = createTestUser('multi-user1')
      const { token: user2Token } = createTestUser('multi-user2')

      const templateRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(creatorToken))
        .send(make3x3({ title: '多用户模板' }))

      const templateId = templateRes.body.data.id

      await api()
        .post(`/api/templates/${templateId}/use`)
        .set('Authorization', authHeader(user1Token))

      await api()
        .post(`/api/templates/${templateId}/use`)
        .set('Authorization', authHeader(user2Token))

      const detailRes = await api().get(`/api/templates/${templateId}`)
      expect(detailRes.body.data.useCount).toBe(2)
    })
  })

  // ── DELETE /api/templates/:id ──
  describe('DELETE /api/templates/:id', () => {
    it('requires authentication', async () => {
      const res = await api().delete('/api/templates/1')

      expect(res.status).toBe(401)
    })

    it('deletes own template', async () => {
      const { token } = createTestUser()

      const createRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token))
        .send(make3x3({ title: '待删除' }))

      const deleteRes = await api()
        .delete(`/api/templates/${createRes.body.data.id}`)
        .set('Authorization', authHeader(token))

      expect(deleteRes.status).toBe(200)

      const detailRes = await api().get(`/api/templates/${createRes.body.data.id}`)
      expect(detailRes.status).toBe(404)
    })

    it('cannot delete other users template', async () => {
      const { token: token1 } = createTestUser('user1')
      const { token: token2 } = createTestUser('user2')

      const createRes = await api()
        .post('/api/templates')
        .set('Authorization', authHeader(token1))
        .send(make3x3({ title: '他人的模板' }))

      const deleteRes = await api()
        .delete(`/api/templates/${createRes.body.data.id}`)
        .set('Authorization', authHeader(token2))

      expect(deleteRes.status).toBe(403)
    })
  })
})
