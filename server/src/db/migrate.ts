import Database from 'better-sqlite3'
import fs from 'fs'
import path from 'path'

/**
 * Versioned SQL migration runner.
 *
 * Migrations live as `.sql` files in ./migrations, named `NNNN_description.sql`.
 * They run in ascending filename order, exactly once each, inside a transaction.
 * Applied versions are recorded in the `schema_migrations` table. Any failure
 * aborts startup loudly (no silent error swallowing), so a bad migration can
 * never leave the DB in a half-applied, inconsistent state.
 */

const MIGRATIONS_DIR = path.resolve(__dirname, 'migrations')

interface MigrationFile {
  version: string
  name: string
  fullPath: string
}

function ensureMigrationsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `)
}

function listMigrationFiles(): MigrationFile[] {
  if (!fs.existsSync(MIGRATIONS_DIR)) return []
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({
      version: f.replace(/\.sql$/, ''),
      name: f,
      fullPath: path.join(MIGRATIONS_DIR, f),
    }))
}

function appliedVersions(db: Database.Database): Set<string> {
  const rows = db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]
  return new Set(rows.map((r) => r.version))
}

interface LegacyColumn {
  name: string
  type: string
  notnull: number
  dflt_value: string | null
}

interface ExpectedBaselineColumn {
  table: string
  name: string
  type: string
  notnull: number
  defaultValues: ReadonlyArray<string | null>
}

function baselineExistingColumns(
  db: Database.Database,
  applied: Set<string>,
  version: string,
  label: string,
  expected: ReadonlyArray<ExpectedBaselineColumn>,
): void {
  if (applied.has(version)) return
  const columns = expected.map((column) => {
    const rows = db.prepare(`PRAGMA table_info(${column.table})`).all() as LegacyColumn[]
    return { expected: column, actual: rows.find((row) => row.name === column.name) }
  })
  if (columns.every((column) => column.actual === undefined)) return
  const missing = columns.filter((column) => column.actual === undefined)
  if (missing.length) {
    throw new Error(
      `Partial legacy schema for migration ${label}; missing ${missing
        .map((column) => `${column.expected.table}.${column.expected.name}`)
        .join(', ')}. Restore a complete backup before retrying.`,
    )
  }
  const incompatible = columns.filter(
    ({ expected: exp, actual }) =>
      actual?.type.toUpperCase() !== exp.type ||
      actual.notnull !== exp.notnull ||
      !exp.defaultValues.includes(actual.dflt_value),
  )
  if (incompatible.length) {
    throw new Error(
      `Incompatible legacy schema for migration ${label}: ${incompatible
        .map((column) => `${column.expected.table}.${column.expected.name}`)
        .join(', ')}. Restore a complete backup before retrying.`,
    )
  }
  db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(version)
  applied.add(version)
}

/**
 * Databases created before the migration system existed already had migration
 * 0001's columns applied by the old ad-hoc ALTER loop. Detect that case and
 * record 0001 as applied without re-running it (which would fail with a
 * duplicate-column error).
 */
function baselineLegacyDb(db: Database.Database, applied: Set<string>): void {
  baselineExistingColumns(db, applied, '0001_add_user_and_template_columns', '0001', [
    { table: 'users', name: 'kind', type: 'TEXT', notnull: 1, defaultValues: ["'wechat'"] },
    { table: 'users', name: 'image_storage', type: 'TEXT', notnull: 1, defaultValues: ["'local'"] },
    { table: 'template_cells', name: 'image_path', type: 'TEXT', notnull: 0, defaultValues: ["''"] },
  ])
}

/**
 * Fresh databases initialized directly from schema.sql already contain all 4
 * columns introduced in 0002_v2_columns.sql. Record 0002 as applied without
 * re-running duplicate ALTER TABLE statements, and fail loudly if only a subset
 * of those columns is present.
 */
function baselineV2Columns(db: Database.Database, applied: Set<string>): void {
  baselineExistingColumns(db, applied, '0002_v2_columns', '0002', [
    { table: 'boards', name: 'source_template_id', type: 'INTEGER', notnull: 0, defaultValues: ['NULL', null] },
    { table: 'cells', name: 'note', type: 'TEXT', notnull: 1, defaultValues: ["''"] },
    { table: 'cells', name: 'location_name', type: 'TEXT', notnull: 1, defaultValues: ["''"] },
    { table: 'templates', name: 'visibility', type: 'TEXT', notnull: 1, defaultValues: ["'public'"] },
  ])
}

function baselineTemplateShareToken(db: Database.Database, applied: Set<string>): void {
  baselineExistingColumns(db, applied, '0004_template_share_token', '0004', [
    { table: 'templates', name: 'share_token', type: 'TEXT', notnull: 0, defaultValues: ['NULL', null] },
  ])
}

/** Apply all pending migrations in order. Throws on the first failure. */
export function runMigrations(db: Database.Database): void {
  ensureMigrationsTable(db)
  const applied = appliedVersions(db)
  baselineLegacyDb(db, applied)
  baselineV2Columns(db, applied)
  baselineTemplateShareToken(db, applied)

  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)')

  for (const migration of listMigrationFiles()) {
    if (applied.has(migration.version)) continue

    const sql = fs.readFileSync(migration.fullPath, 'utf-8')
    const apply = db.transaction(() => {
      db.exec(sql)
      record.run(migration.version)
    })

    try {
      apply()
      console.log(`[DB] Applied migration: ${migration.name}`)
    } catch (err) {
      throw new Error(
        `Migration failed: ${migration.name}\n${(err as Error).message}`
      )
    }
  }
}
