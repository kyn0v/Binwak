/**
 * Pure local Admin CLI for Binwak server operations.
 *
 * Replaces the retired HTTP `/api/admin` surface with direct SQLite + Storage
 * commands intended for local / SSH execution only.
 */
import type { Database } from 'better-sqlite3'
import { config } from '../config'
import { closeDb, getDb } from '../db/database'
import { collectOrphanedShareableMedia } from '../services/mediaReferences'
import { getStorage, type StorageDriver } from '../services/storage'
import { deleteUserCascade, getSystemStats, listUsers } from '../services/userService'

export interface AdminCommandDeps {
  db?: Database
  storage?: StorageDriver
  uploadDir?: string
}

export interface AdminCommandResult {
  exitCode: number
  output: string
}

type TemplateStatusFilter = 'active' | 'hidden' | 'deleted'
type TemplateVisibilityFilter = 'public' | 'unlisted'

const VALID_STATUSES = new Set<TemplateStatusFilter>(['active', 'hidden', 'deleted'])
const VALID_VISIBILITIES = new Set<TemplateVisibilityFilter>(['public', 'unlisted'])

const USAGE = [
  'Binwak Admin CLI',
  '',
  'Usage:',
  '  npm --prefix server run admin -- <command> [options]',
  '',
  'Commands:',
  '  stats                                                        Print system statistics JSON',
  '  list-users [--limit N] [--offset N]                          List users',
  '  delete-user <id>                                             Cascade-delete a user and unreferenced private photos',
  '  list-templates [--status active|hidden|deleted] [--visibility public|unlisted]',
  '                                                               List templates',
  '  hide-template <id>                                           Set template status to hidden',
  '  show-template <id>                                           Set template status to active',
  '  pin-template <id>                                            Pin template (is_pinned = 1)',
  '  unpin-template <id>                                          Unpin template (is_pinned = 0)',
  '  gc-media [--grace-hours N] [--dry-run]                       Delete unreferenced illustrations/ & templates/ older than grace period (default 24h)',
  '  help                                                         Show this help message',
].join('\n')

function parseNonNegativeInt(raw: string | undefined, label: string): { ok: true; value: number } | { ok: false; error: string } {
  if (!raw || !/^\d+$/.test(raw)) {
    return { ok: false, error: `Invalid ${label}: "${raw ?? ''}". Expected a non-negative integer.` }
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) {
    return { ok: false, error: `Invalid ${label}: "${raw}". Value out of range.` }
  }
  return { ok: true, value }
}

function parsePositiveInt(raw: string | undefined, label: string): { ok: true; value: number } | { ok: false; error: string } {
  const parsed = parseNonNegativeInt(raw, label)
  if (!parsed.ok) return parsed
  if (parsed.value < 1) {
    return { ok: false, error: `Invalid ${label}: "${raw}". Expected a positive integer.` }
  }
  return parsed
}

function isTemplateStatus(value: string): value is TemplateStatusFilter {
  return VALID_STATUSES.has(value as TemplateStatusFilter)
}

function isTemplateVisibility(value: string): value is TemplateVisibilityFilter {
  return VALID_VISIBILITIES.has(value as TemplateVisibilityFilter)
}

function resolveDb(deps?: AdminCommandDeps): Database {
  return deps?.db ?? getDb()
}

function resolveStorage(deps?: AdminCommandDeps): StorageDriver {
  return deps?.storage ?? getStorage()
}

function updateTemplateStatus(db: Database, id: number, status: 'active' | 'hidden'): AdminCommandResult {
  const existing = db.prepare('SELECT id FROM templates WHERE id = ?').get(id) as { id: number } | undefined
  if (!existing) {
    return { exitCode: 1, output: `Error: Template ${id} not found` }
  }
  db.prepare('UPDATE templates SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, id)
  return { exitCode: 0, output: JSON.stringify({ id, status }, null, 2) }
}

function updateTemplatePinned(db: Database, id: number, isPinned: boolean): AdminCommandResult {
  const existing = db.prepare('SELECT id FROM templates WHERE id = ?').get(id) as { id: number } | undefined
  if (!existing) {
    return { exitCode: 1, output: `Error: Template ${id} not found` }
  }
  db.prepare('UPDATE templates SET is_pinned = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(isPinned ? 1 : 0, id)
  return { exitCode: 0, output: JSON.stringify({ id, isPinned }, null, 2) }
}

export async function runAdminCommand(
  args: string[],
  deps?: AdminCommandDeps,
): Promise<AdminCommandResult> {
  const [command, ...rest] = args

  if (!command) {
    return { exitCode: 1, output: `Error: Missing command.\n\n${USAGE}` }
  }

  if (command === 'help' || command === '--help' || command === '-h') {
    return { exitCode: 0, output: USAGE }
  }

  switch (command) {
    case 'stats': {
      if (rest.length > 0) {
        return { exitCode: 1, output: `Error: Unexpected arguments for stats: ${rest.join(' ')}` }
      }
      const stats = getSystemStats(resolveDb(deps))
      return { exitCode: 0, output: JSON.stringify(stats, null, 2) }
    }

    case 'list-users': {
      let limit: number | undefined
      let offset: number | undefined
      for (let i = 0; i < rest.length; i++) {
        const flag = rest[i]
        if (flag === '--limit') {
          const parsed = parsePositiveInt(rest[++i], '--limit')
          if (!parsed.ok) return { exitCode: 1, output: `Error: ${parsed.error}` }
          limit = parsed.value
        } else if (flag === '--offset') {
          const parsed = parseNonNegativeInt(rest[++i], '--offset')
          if (!parsed.ok) return { exitCode: 1, output: `Error: ${parsed.error}` }
          offset = parsed.value
        } else {
          return { exitCode: 1, output: `Error: Unknown option "${flag}" for list-users` }
        }
      }
      const result = listUsers(resolveDb(deps), { limit, offset })
      return { exitCode: 0, output: JSON.stringify(result, null, 2) }
    }

    case 'delete-user': {
      if (rest.length !== 1) {
        return { exitCode: 1, output: 'Error: Usage: delete-user <id>' }
      }
      const parsedId = parsePositiveInt(rest[0], 'user id')
      if (!parsedId.ok) return { exitCode: 1, output: `Error: ${parsedId.error}` }
      try {
        const result = await deleteUserCascade(resolveDb(deps), resolveStorage(deps), parsedId.value)
        if (!result.deleted) {
          return {
            exitCode: 1,
            output: JSON.stringify({ error: `User ${parsedId.value} not found`, ...result }, null, 2),
          }
        }
        return {
          exitCode: 0,
          output: JSON.stringify({ userId: parsedId.value, ...result }, null, 2),
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return { exitCode: 1, output: `Error: ${message}` }
      }
    }

    case 'list-templates': {
      let status: TemplateStatusFilter | undefined
      let visibility: TemplateVisibilityFilter | undefined
      for (let i = 0; i < rest.length; i++) {
        const flag = rest[i]
        if (flag === '--status') {
          const value = rest[++i]
          if (!value || !isTemplateStatus(value)) {
            return { exitCode: 1, output: `Error: Invalid --status "${value ?? ''}". Must be active, hidden, or deleted.` }
          }
          status = value
        } else if (flag === '--visibility') {
          const value = rest[++i]
          if (!value || !isTemplateVisibility(value)) {
            return { exitCode: 1, output: `Error: Invalid --visibility "${value ?? ''}". Must be public or unlisted.` }
          }
          visibility = value
        } else {
          return { exitCode: 1, output: `Error: Unknown option "${flag}" for list-templates` }
        }
      }

      const conditions: string[] = []
      const params: unknown[] = []
      if (status) {
        conditions.push('t.status = ?')
        params.push(status)
      }
      if (visibility) {
        conditions.push('t.visibility = ?')
        params.push(visibility)
      }
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
      const db = resolveDb(deps)
      const templates = db
        .prepare(`
          SELECT
            t.id,
            t.user_id AS userId,
            u.nickname AS authorName,
            t.title,
            t.grid_size AS gridSize,
            t.category,
            t.visibility,
            t.status,
            t.is_pinned AS isPinned,
            t.favorite_count AS favoriteCount,
            t.use_count AS useCount,
            t.created_at AS createdAt,
            t.updated_at AS updatedAt
          FROM templates t
          LEFT JOIN users u ON u.id = t.user_id
          ${where}
          ORDER BY t.created_at DESC, t.id DESC
        `)
        .all(...params) as Array<Record<string, unknown>>

      const formatted = templates.map((row) => ({
        ...row,
        isPinned: Boolean(row.isPinned),
      }))

      return { exitCode: 0, output: JSON.stringify({ templates: formatted, total: formatted.length }, null, 2) }
    }

    case 'hide-template': {
      if (rest.length !== 1) return { exitCode: 1, output: 'Error: Usage: hide-template <id>' }
      const parsedId = parsePositiveInt(rest[0], 'template id')
      if (!parsedId.ok) return { exitCode: 1, output: `Error: ${parsedId.error}` }
      return updateTemplateStatus(resolveDb(deps), parsedId.value, 'hidden')
    }

    case 'show-template': {
      if (rest.length !== 1) return { exitCode: 1, output: 'Error: Usage: show-template <id>' }
      const parsedId = parsePositiveInt(rest[0], 'template id')
      if (!parsedId.ok) return { exitCode: 1, output: `Error: ${parsedId.error}` }
      return updateTemplateStatus(resolveDb(deps), parsedId.value, 'active')
    }

    case 'pin-template': {
      if (rest.length !== 1) return { exitCode: 1, output: 'Error: Usage: pin-template <id>' }
      const parsedId = parsePositiveInt(rest[0], 'template id')
      if (!parsedId.ok) return { exitCode: 1, output: `Error: ${parsedId.error}` }
      return updateTemplatePinned(resolveDb(deps), parsedId.value, true)
    }

    case 'unpin-template': {
      if (rest.length !== 1) return { exitCode: 1, output: 'Error: Usage: unpin-template <id>' }
      const parsedId = parsePositiveInt(rest[0], 'template id')
      if (!parsedId.ok) return { exitCode: 1, output: `Error: ${parsedId.error}` }
      return updateTemplatePinned(resolveDb(deps), parsedId.value, false)
    }

    case 'gc-media': {
      let graceHours = 24
      let dryRun = false
      for (let i = 0; i < rest.length; i++) {
        const flag = rest[i]
        if (flag === '--dry-run') {
          dryRun = true
        } else if (flag === '--grace-hours') {
          const parsed = parseNonNegativeInt(rest[++i], '--grace-hours')
          if (!parsed.ok) return { exitCode: 1, output: `Error: ${parsed.error}` }
          graceHours = parsed.value
        } else {
          return { exitCode: 1, output: `Error: Unknown option "${flag}" for gc-media` }
        }
      }
      if (deps?.uploadDir === undefined && config.storage.driver !== 'local') {
        return {
          exitCode: 1,
          output: `Error: gc-media only supports the local storage driver (current STORAGE_DRIVER="${config.storage.driver}").`,
        }
      }
      const uploadDir = deps?.uploadDir ?? config.uploadDir
      const summary = await collectOrphanedShareableMedia(resolveDb(deps), uploadDir, {
        graceMs: graceHours * 60 * 60 * 1000,
        dryRun,
      })
      return { exitCode: 0, output: JSON.stringify(summary, null, 2) }
    }

    default:
      return { exitCode: 1, output: `Error: Unknown command "${command}".\n\n${USAGE}` }
  }
}

async function main(): Promise<void> {
  try {
    const result = await runAdminCommand(process.argv.slice(2))
    if (result.exitCode === 0) {
      process.stdout.write(`${result.output}\n`)
    } else {
      process.stderr.write(`${result.output}\n`)
    }
    process.exitCode = result.exitCode
  } finally {
    closeDb()
  }
}

if (require.main === module) {
  void main()
}
