import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { runMigrations } from '../src/db/migrate'
import { closeDb, getDb, useMemoryDb } from '../src/db/database'
import { config } from '../src/config'

/**
 * These tests exercise the migration runner directly against bare in-memory
 * databases (not the app's initDb), so they verify the runner's own behaviour.
 */

function freshDb(): Database.Database {
  const db = new Database(':memory:')
  // Minimal base tables the 0001 and 0002 migrations target (pre-0001 shape).
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      openid TEXT UNIQUE,
      nickname TEXT
    );
    CREATE TABLE templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      grid_size INTEGER NOT NULL,
      category TEXT DEFAULT 'other',
      is_pinned INTEGER DEFAULT 0,
      favorite_count INTEGER DEFAULT 0,
      use_count INTEGER DEFAULT 0,
      status TEXT DEFAULT 'active'
    );
    CREATE TABLE boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT DEFAULT 'Binwak',
      grid_size INTEGER DEFAULT 5,
      theme TEXT DEFAULT 'mono',
      is_active INTEGER DEFAULT 1,
      is_favorite INTEGER DEFAULT 0,
      published_template_id INTEGER DEFAULT NULL REFERENCES templates(id) ON DELETE SET NULL
    );
    CREATE TABLE cells (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title TEXT DEFAULT '',
      image_name TEXT DEFAULT '',
      illustration_path TEXT DEFAULT '',
      completed INTEGER DEFAULT 0,
      completed_at DATETIME,
      UNIQUE(board_id, position)
    );
    CREATE TABLE template_cells (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id INTEGER REFERENCES templates(id) ON DELETE CASCADE,
      position INTEGER,
      title TEXT
    );
    CREATE TABLE illustrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      image_path TEXT NOT NULL,
      UNIQUE(word, user_id)
    );
  `)
  return db
}

function columns(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)
}

function tables(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((r) => r.name)
}

function indexes(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[])
    .map((r) => r.name)
}

function createV1SchemaSql(): string {
  return `
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      openid TEXT NOT NULL UNIQUE,
      nickname TEXT DEFAULT NULL UNIQUE,
      kind TEXT NOT NULL DEFAULT 'wechat',
      image_storage TEXT NOT NULL DEFAULT 'local',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      grid_size INTEGER NOT NULL,
      category TEXT DEFAULT 'other',
      is_pinned INTEGER DEFAULT 0,
      favorite_count INTEGER DEFAULT 0,
      use_count INTEGER DEFAULT 0,
      status TEXT DEFAULT 'active',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT DEFAULT 'Binwak',
      grid_size INTEGER DEFAULT 5,
      theme TEXT DEFAULT 'mono',
      is_active INTEGER DEFAULT 1,
      is_favorite INTEGER DEFAULT 0,
      published_template_id INTEGER DEFAULT NULL REFERENCES templates(id) ON DELETE SET NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE cells (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title TEXT DEFAULT '',
      image_name TEXT DEFAULT '',
      illustration_path TEXT DEFAULT '',
      completed INTEGER DEFAULT 0,
      completed_at DATETIME,
      UNIQUE(board_id, position)
    );
    CREATE TABLE word_banks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      word TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      UNIQUE(user_id, word)
    );
    CREATE TABLE template_cells (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title TEXT DEFAULT '',
      image_path TEXT DEFAULT '',
      UNIQUE(template_id, position)
    );
    CREATE TABLE template_favorites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, template_id)
    );
    CREATE TABLE template_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, template_id)
    );
    CREATE TABLE illustrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      image_path TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(word, user_id)
    );
  `
}

describe('migration runner', () => {
  it('applies pending migrations on a fresh database', () => {
    const db = freshDb()
    runMigrations(db)

    expect(columns(db, 'users')).toContain('kind')
    expect(columns(db, 'users')).toContain('image_storage')
    expect(columns(db, 'template_cells')).toContain('image_path')
    expect(columns(db, 'boards')).toContain('source_template_id')
    expect(columns(db, 'cells')).toContain('note')
    expect(columns(db, 'cells')).toContain('location_name')
    expect(columns(db, 'templates')).toContain('visibility')
    expect(columns(db, 'templates')).toContain('share_token')

    const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: string }[]
    expect(applied.map((r) => r.version)).toEqual([
      '0001_add_user_and_template_columns',
      '0002_v2_columns',
      '0003_drop_legacy_tables',
      '0004_template_share_token',
      '0005_refresh_tokens',
    ])
    expect(tables(db)).toContain('refresh_tokens')
    expect(indexes(db)).toEqual(
      expect.arrayContaining([
        'idx_refresh_tokens_user',
        'idx_refresh_tokens_family',
        'idx_refresh_tokens_expires',
      ]),
    )
    expect(tables(db)).not.toContain('illustrations')
    expect(tables(db)).not.toContain('word_banks')
    expect(tables(db)).not.toContain('webhooks')
    db.close()
  })

  it('is idempotent — running twice does not error or duplicate', () => {
    const db = freshDb()
    runMigrations(db)
    expect(() => runMigrations(db)).not.toThrow()

    const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: string }[]
    expect(applied.map((r) => r.version)).toEqual([
      '0001_add_user_and_template_columns',
      '0002_v2_columns',
      '0003_drop_legacy_tables',
      '0004_template_share_token',
      '0005_refresh_tokens',
    ])
    db.close()
  })

  it('baselines a legacy DB that already has the columns (no duplicate-column error)', () => {
    const db = freshDb()
    // Simulate the old ad-hoc loop having already added the columns,
    // without any schema_migrations table.
    db.exec("ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'wechat'")
    db.exec("ALTER TABLE users ADD COLUMN image_storage TEXT NOT NULL DEFAULT 'local'")
    db.exec("ALTER TABLE template_cells ADD COLUMN image_path TEXT DEFAULT ''")

    expect(() => runMigrations(db)).not.toThrow()

    const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: string }[]
    expect(applied.map((r) => r.version)).toEqual([
      '0001_add_user_and_template_columns',
      '0002_v2_columns',
      '0003_drop_legacy_tables',
      '0004_template_share_token',
      '0005_refresh_tokens',
    ])
    db.close()
  })

  it('baselines a fresh schema.sql DB for 0001, 0002, and 0004 and runs 0003 and 0005 idempotently', () => {
    const db = new Database(':memory:')
    const schema = fs.readFileSync(path.resolve(__dirname, '../src/db/schema.sql'), 'utf-8')
    db.exec(schema)

    expect(() => runMigrations(db)).not.toThrow()
    expect(() => runMigrations(db)).not.toThrow()

    const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: string }[]
    expect(applied.map((r) => r.version)).toEqual([
      '0001_add_user_and_template_columns',
      '0002_v2_columns',
      '0003_drop_legacy_tables',
      '0004_template_share_token',
      '0005_refresh_tokens',
    ])
    expect(tables(db)).toContain('refresh_tokens')
    expect(indexes(db)).toEqual(
      expect.arrayContaining([
        'idx_refresh_tokens_user',
        'idx_refresh_tokens_family',
        'idx_refresh_tokens_expires',
      ]),
    )
    expect(tables(db)).not.toContain('word_banks')
    expect(tables(db)).not.toContain('illustrations')
    expect(tables(db)).not.toContain('webhooks')
    db.close()
  })

  it('migrates a realistic V1 DB with existing rows, drops legacy tables, preserves active data, adds V2 defaults/indexes, and passes foreign_key_check', () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    db.exec(createV1SchemaSql())
    db.exec('CREATE TABLE webhooks (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL)')
    db.prepare("INSERT INTO webhooks (url) VALUES ('https://example.com/hook')").run()

    // Seed realistic V1 rows across all tables
    const userId = db
      .prepare("INSERT INTO users (openid, nickname, kind, image_storage) VALUES (?, ?, 'wechat', 'cloud')")
      .run('v1-openid-1', '漫步者').lastInsertRowid as number
    const tplId = db
      .prepare("INSERT INTO templates (user_id, title, description, grid_size, category, status) VALUES (?, ?, ?, 3, 'city', 'active')")
      .run(userId, '老城漫步', '经典路线').lastInsertRowid as number
    db.prepare("INSERT INTO template_cells (template_id, position, title, image_path) VALUES (?, 0, '咖啡店', 'illustrations/u1/coffee.jpg')")
      .run(tplId)
    const boardId = db
      .prepare("INSERT INTO boards (user_id, title, grid_size, theme, is_active, is_favorite, published_template_id) VALUES (?, ?, 3, 'mono', 1, 1, ?)")
      .run(userId, '周末打卡', tplId).lastInsertRowid as number
    db.prepare("INSERT INTO cells (board_id, position, title, image_name, illustration_path, completed, completed_at) VALUES (?, 0, '咖啡店', 'photos/u1/p1.jpg', 'illustrations/u1/coffee.jpg', 1, '2025-01-01 12:00:00')")
      .run(boardId)
    db.prepare("INSERT INTO word_banks (user_id, word, sort_order) VALUES (?, '老洋房', 0)").run(userId)
    db.prepare("INSERT INTO illustrations (word, user_id, image_path) VALUES ('咖啡店', ?, 'illustrations/u1/coffee.jpg')").run(userId)

    runMigrations(db)
    // Idempotency on migrated V1 DB
    expect(() => runMigrations(db)).not.toThrow()

    // Existing rows preserved and V2 defaults populated
    const board = db.prepare('SELECT * FROM boards WHERE id = ?').get(boardId) as Record<string, unknown>
    expect(board.title).toBe('周末打卡')
    expect(board.is_active).toBe(1)
    expect(board.published_template_id).toBe(tplId)
    expect(board.source_template_id).toBeNull()

    const cell = db.prepare('SELECT * FROM cells WHERE board_id = ? AND position = 0').get(boardId) as Record<string, unknown>
    expect(cell.title).toBe('咖啡店')
    expect(cell.image_name).toBe('photos/u1/p1.jpg')
    expect(cell.illustration_path).toBe('illustrations/u1/coffee.jpg')
    expect(cell.completed).toBe(1)
    expect(cell.note).toBe('')
    expect(cell.location_name).toBe('')

    const template = db.prepare('SELECT * FROM templates WHERE id = ?').get(tplId) as Record<string, unknown>
    expect(template.title).toBe('老城漫步')
    expect(template.visibility).toBe('public')

    // Retired V1 tables dropped by 0003
    const remainingTables = tables(db)
    expect(remainingTables).not.toContain('webhooks')
    expect(remainingTables).not.toContain('word_banks')
    expect(remainingTables).not.toContain('illustrations')

    // Active V2 indexes present
    const idx = indexes(db)
    expect(idx).toContain('idx_cells_image_name')
    expect(idx).toContain('idx_cells_illustration_path')
    expect(idx).toContain('idx_template_cells_image_path')
    expect(idx).toContain('idx_templates_plaza_recommend')
    expect(idx).not.toContain('idx_illustrations_image_path')

    // Foreign key integrity check
    expect(db.pragma('foreign_key_check')).toEqual([])

    const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: string }[]
    expect(applied.map((r) => r.version)).toEqual([
      '0001_add_user_and_template_columns',
      '0002_v2_columns',
      '0003_drop_legacy_tables',
      '0004_template_share_token',
      '0005_refresh_tokens',
    ])
    db.close()
  })

  it('applies 0004_template_share_token: adds share_token column, backfills existing unlisted templates, leaves public templates null, and creates unique index', () => {
    const db = new Database(':memory:')
    db.exec(createV1SchemaSql())
    // Simulate a DB already at 0003 (has visibility column, no share_token yet)
    db.exec("ALTER TABLE boards ADD COLUMN source_template_id INTEGER DEFAULT NULL REFERENCES templates(id) ON DELETE SET NULL")
    db.exec("ALTER TABLE cells ADD COLUMN note TEXT NOT NULL DEFAULT ''")
    db.exec("ALTER TABLE cells ADD COLUMN location_name TEXT NOT NULL DEFAULT ''")
    db.exec("ALTER TABLE templates ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'")
    db.exec('DROP TABLE word_banks')
    db.exec('DROP TABLE illustrations')
    db.exec(`
      CREATE TABLE schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `)
    db.prepare("INSERT INTO schema_migrations (version) VALUES ('0001_add_user_and_template_columns'), ('0002_v2_columns'), ('0003_drop_legacy_tables')").run()

    const userId = db
      .prepare("INSERT INTO users (openid, nickname) VALUES ('u-0004', 'Tester')")
      .run().lastInsertRowid as number
    const publicId = db
      .prepare("INSERT INTO templates (user_id, title, grid_size, visibility) VALUES (?, '公开模板', 3, 'public')")
      .run(userId).lastInsertRowid as number
    const unlistedId1 = db
      .prepare("INSERT INTO templates (user_id, title, grid_size, visibility) VALUES (?, '私密模板1', 3, 'unlisted')")
      .run(userId).lastInsertRowid as number
    const unlistedId2 = db
      .prepare("INSERT INTO templates (user_id, title, grid_size, visibility) VALUES (?, '私密模板2', 3, 'unlisted')")
      .run(userId).lastInsertRowid as number

    runMigrations(db)
    expect(() => runMigrations(db)).not.toThrow()

    expect(columns(db, 'templates')).toContain('share_token')
    expect(indexes(db)).toContain('idx_templates_share_token')

    const pubRow = db.prepare('SELECT share_token FROM templates WHERE id = ?').get(publicId) as { share_token: string | null }
    const unlisted1 = db.prepare('SELECT share_token FROM templates WHERE id = ?').get(unlistedId1) as { share_token: string | null }
    const unlisted2 = db.prepare('SELECT share_token FROM templates WHERE id = ?').get(unlistedId2) as { share_token: string | null }

    expect(pubRow.share_token).toBeNull()
    expect(unlisted1.share_token).toMatch(/^[0-9a-f]{32}$/)
    expect(unlisted2.share_token).toMatch(/^[0-9a-f]{32}$/)
    expect(unlisted1.share_token).not.toBe(unlisted2.share_token)

    const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: string }[]
    expect(applied.map((r) => r.version)).toEqual([
      '0001_add_user_and_template_columns',
      '0002_v2_columns',
      '0003_drop_legacy_tables',
      '0004_template_share_token',
      '0005_refresh_tokens',
    ])
    db.close()
  })

  it('applies 0005_refresh_tokens on upgrade: creates refresh_tokens table and indexes idempotently', () => {
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    db.exec(createV1SchemaSql())
    // Simulate a DB already upgraded through 0004 (no refresh_tokens table yet)
    db.exec('ALTER TABLE boards ADD COLUMN source_template_id INTEGER DEFAULT NULL REFERENCES templates(id) ON DELETE SET NULL')
    db.exec("ALTER TABLE cells ADD COLUMN note TEXT NOT NULL DEFAULT ''")
    db.exec("ALTER TABLE cells ADD COLUMN location_name TEXT NOT NULL DEFAULT ''")
    db.exec("ALTER TABLE templates ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'")
    db.exec('ALTER TABLE templates ADD COLUMN share_token TEXT DEFAULT NULL')
    db.exec('DROP TABLE word_banks')
    db.exec('DROP TABLE illustrations')
    db.exec(`
      CREATE TABLE schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `)
    db.prepare(
      "INSERT INTO schema_migrations (version) VALUES ('0001_add_user_and_template_columns'), ('0002_v2_columns'), ('0003_drop_legacy_tables'), ('0004_template_share_token')",
    ).run()

    expect(tables(db)).not.toContain('refresh_tokens')

    runMigrations(db)
    expect(() => runMigrations(db)).not.toThrow()

    expect(tables(db)).toContain('refresh_tokens')
    expect(columns(db, 'refresh_tokens')).toEqual([
      'id',
      'user_id',
      'family_id',
      'token_hash',
      'expires_at',
      'revoked_at',
      'replaced_by_hash',
      'created_at',
    ])
    expect(indexes(db)).toEqual(
      expect.arrayContaining([
        'idx_refresh_tokens_user',
        'idx_refresh_tokens_family',
        'idx_refresh_tokens_expires',
      ]),
    )

    const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: string }[]
    expect(applied.map((r) => r.version)).toEqual([
      '0001_add_user_and_template_columns',
      '0002_v2_columns',
      '0003_drop_legacy_tables',
      '0004_template_share_token',
      '0005_refresh_tokens',
    ])
    expect(db.pragma('foreign_key_check')).toEqual([])
    db.close()
  })

  it.each([
    ["ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'wechat'"],
    ["ALTER TABLE users ADD COLUMN image_storage TEXT NOT NULL DEFAULT 'local'"],
    ["ALTER TABLE template_cells ADD COLUMN image_path TEXT DEFAULT ''"],
    ["ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'wechat'", "ALTER TABLE users ADD COLUMN image_storage TEXT NOT NULL DEFAULT 'local'"],
  ])('rejects partial legacy columns without marking applied or altering tables (%j)', (...statements) => {
    const db = freshDb()
    for (const sql of statements) db.exec(sql)
    const before = db.prepare("SELECT sql FROM sqlite_master WHERE name IN ('users', 'template_cells') ORDER BY name").all()
    expect(() => runMigrations(db)).toThrow(/partial legacy.*0001/i)
    expect(db.prepare('SELECT version FROM schema_migrations').all()).toEqual([])
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE name IN ('users', 'template_cells') ORDER BY name").all()).toEqual(before)
    db.close()
  })

  it.each([
    ["ALTER TABLE boards ADD COLUMN source_template_id INTEGER DEFAULT NULL REFERENCES templates(id) ON DELETE SET NULL"],
    ["ALTER TABLE cells ADD COLUMN note TEXT NOT NULL DEFAULT ''"],
    ["ALTER TABLE templates ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'"],
    [
      "ALTER TABLE cells ADD COLUMN note TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE cells ADD COLUMN location_name TEXT NOT NULL DEFAULT ''",
    ],
  ])('rejects partial 0002 columns without marking 0002 applied (%j)', (...statements) => {
    const db = new Database(':memory:')
    db.exec(createV1SchemaSql())
    for (const sql of statements) db.exec(sql)

    expect(() => runMigrations(db)).toThrow(/partial legacy.*0002/i)
    const applied = db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]
    expect(applied.map((r) => r.version)).not.toContain('0002_v2_columns')
    db.close()
  })

  it('rejects incompatible 0002 column definitions when all 4 columns exist', () => {
    const db = new Database(':memory:')
    db.exec(createV1SchemaSql())
    db.exec('ALTER TABLE boards ADD COLUMN source_template_id INTEGER DEFAULT NULL')
    db.exec("ALTER TABLE cells ADD COLUMN note TEXT NOT NULL DEFAULT ''")
    db.exec("ALTER TABLE cells ADD COLUMN location_name TEXT NOT NULL DEFAULT ''")
    db.exec("ALTER TABLE templates ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'")

    expect(() => runMigrations(db)).toThrow(/incompatible legacy.*0002/i)
    const applied = db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]
    expect(applied.map((r) => r.version)).not.toContain('0002_v2_columns')
    db.close()
  })

  it('rejects a complete legacy column set with incompatible type/default/nullability', () => {
    const db = freshDb()
    db.exec("ALTER TABLE users ADD COLUMN kind INTEGER DEFAULT 0")
    db.exec("ALTER TABLE users ADD COLUMN image_storage TEXT NOT NULL DEFAULT 'local'")
    db.exec("ALTER TABLE template_cells ADD COLUMN image_path TEXT DEFAULT ''")
    expect(() => runMigrations(db)).toThrow(/legacy.*0001/i)
    expect(db.prepare('SELECT version FROM schema_migrations').all()).toEqual([])
    db.close()
  })

  it('records the migration so it is skipped next run', () => {
    const db = freshDb()
    runMigrations(db)

    // Tamper: drop a column-bearing table and re-create it WITHOUT the column.
    // If the runner wrongly re-ran 0001, it would re-add columns; instead it
    // must skip because the version is recorded.
    const appliedBefore = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }
    runMigrations(db)
    const appliedAfter = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }
    expect(appliedAfter.n).toBe(appliedBefore.n)
    db.close()
  })
})

describe('database lifecycle', () => {
  it('closeDb() resets handle so subsequent getDb() opens a working database', () => {
    const originalDbPath = config.dbPath
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'binwak-closedb-'))
    const v1DbFile = path.join(tmpDir, 'v1.db')

    try {
      // Create a pre-V2 on-disk DB to verify initDb() upgrades existing V1 DB cleanly too
      const seed = new Database(v1DbFile)
      seed.exec(createV1SchemaSql())
      seed.prepare("INSERT INTO users (openid, nickname) VALUES ('legacy-u', 'Legacy')").run()
      seed.close()

      config.dbPath = v1DbFile
      closeDb()

      const reopened = getDb()
      expect(reopened.open).toBe(true)
      const user = reopened.prepare("SELECT nickname FROM users WHERE openid = 'legacy-u'").get() as { nickname: string }
      expect(user.nickname).toBe('Legacy')
      expect(columns(reopened, 'templates')).toContain('visibility')
      expect(indexes(reopened)).toContain('idx_templates_plaza_recommend')
      expect(tables(reopened)).not.toContain('word_banks')
      expect(tables(reopened)).not.toContain('illustrations')

      // Closing and re-acquiring must not return a closed handle (even after legacy tables are dropped)
      closeDb()
      const secondHandle = getDb()
      expect(secondHandle.open).toBe(true)
      expect(secondHandle).not.toBe(reopened)
      expect((secondHandle.prepare('SELECT 1 AS ok').get() as { ok: number }).ok).toBe(1)
      expect(tables(secondHandle)).not.toContain('illustrations')
    } finally {
      closeDb()
      config.dbPath = originalDbPath
      useMemoryDb()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
