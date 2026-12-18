/**
 * Core user management & system telemetry service.
 *
 * Shared by the local Admin CLI today and future App Store self-service account
 * deletion (`DELETE /api/auth/account`).
 */
import type { Database } from 'better-sqlite3'
import type { StorageDriver } from './storage'
import { deleteUnreferencedMedia } from './mediaReferences'

export interface DeleteUserCascadeResult {
  deleted: boolean
  removedBoards: number
  removedTemplates: number
  removedFiles: number
}

export interface UserSummary {
  id: number
  openid: string
  nickname: string | null
  kind: string
  createdAt: string
  updatedAt: string
  boardCount: number
  templateCount: number
}

export interface ListUsersOptions {
  limit?: number
  offset?: number
}

export interface ListUsersResult {
  users: UserSummary[]
  total: number
  limit: number
  offset: number
}

export interface SystemStats {
  users: number
  boards: number
  cells: number
  completedCells: number
  templates: {
    active: number
    hidden: number
    deleted: number
    total: number
  }
}

/**
 * Safely cascade-delete a user and all owned rows, then clean up unreferenced
 * private photos AFTER the database transaction commits.
 *
 * Refuses to delete system accounts (`kind = 'system'`).
 */
export async function deleteUserCascade(
  db: Database,
  storage: StorageDriver,
  userId: number,
): Promise<DeleteUserCascadeResult> {
  const txResult = db.transaction(() => {
    const user = db.prepare('SELECT id, kind FROM users WHERE id = ?').get(userId) as
      | { id: number; kind: string }
      | undefined

    if (!user) {
      return {
        deleted: false,
        removedBoards: 0,
        removedTemplates: 0,
        photoKeys: [] as string[],
      }
    }

    if (user.kind === 'system') {
      throw new Error('系统账号不可删除')
    }

    const { cnt: removedBoards } = db
      .prepare('SELECT COUNT(*) AS cnt FROM boards WHERE user_id = ?')
      .get(userId) as { cnt: number }

    const { cnt: removedTemplates } = db
      .prepare('SELECT COUNT(*) AS cnt FROM templates WHERE user_id = ?')
      .get(userId) as { cnt: number }

    const photoRows = db
      .prepare(`
        SELECT DISTINCT c.image_name AS key
        FROM cells c
        JOIN boards b ON b.id = c.board_id
        WHERE b.user_id = ? AND c.image_name != ''
      `)
      .all(userId) as Array<{ key: string }>

    const info = db.prepare('DELETE FROM users WHERE id = ?').run(userId)

    return {
      deleted: info.changes > 0,
      removedBoards,
      removedTemplates,
      photoKeys: photoRows.map((row) => row.key),
    }
  })()

  if (!txResult.deleted) {
    return {
      deleted: false,
      removedBoards: 0,
      removedTemplates: 0,
      removedFiles: 0,
    }
  }

  let removedFiles = 0
  for (const key of txResult.photoKeys) {
    const removed = await deleteUnreferencedMedia(db, storage, key)
    if (removed) removedFiles++
  }

  return {
    deleted: true,
    removedBoards: txResult.removedBoards,
    removedTemplates: txResult.removedTemplates,
    removedFiles,
  }
}

/**
 * List users with pagination and owned board/template counts.
 */
export function listUsers(db: Database, options?: ListUsersOptions): ListUsersResult {
  const rawLimit = options?.limit ?? 20
  const rawOffset = options?.offset ?? 0
  const limit = Math.min(100, Math.max(1, Math.trunc(rawLimit)))
  const offset = Math.max(0, Math.trunc(rawOffset))

  const { total } = db.prepare('SELECT COUNT(*) AS total FROM users').get() as { total: number }

  const users = db
    .prepare(`
      SELECT
        u.id,
        u.openid,
        u.nickname,
        u.kind,
        u.created_at AS createdAt,
        u.updated_at AS updatedAt,
        (SELECT COUNT(*) FROM boards WHERE user_id = u.id) AS boardCount,
        (SELECT COUNT(*) FROM templates WHERE user_id = u.id AND status != 'deleted') AS templateCount
      FROM users u
      ORDER BY u.created_at DESC, u.id DESC
      LIMIT ? OFFSET ?
    `)
    .all(limit, offset) as UserSummary[]

  return { users, total, limit, offset }
}

/**
 * Aggregate counts across users, boards, cells, and templates.
 */
export function getSystemStats(db: Database): SystemStats {
  const { users } = db.prepare('SELECT COUNT(*) AS users FROM users').get() as { users: number }
  const { boards } = db.prepare('SELECT COUNT(*) AS boards FROM boards').get() as { boards: number }
  const cellRow = db
    .prepare(`
      SELECT
        COUNT(*) AS cells,
        COALESCE(SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END), 0) AS completedCells
      FROM cells
    `)
    .get() as { cells: number; completedCells: number }

  const tplRow = db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active,
        COALESCE(SUM(CASE WHEN status = 'hidden' THEN 1 ELSE 0 END), 0) AS hidden,
        COALESCE(SUM(CASE WHEN status = 'deleted' THEN 1 ELSE 0 END), 0) AS deleted,
        COUNT(*) AS total
      FROM templates
    `)
    .get() as { active: number; hidden: number; deleted: number; total: number }

  return {
    users,
    boards,
    cells: cellRow.cells,
    completedCells: cellRow.completedCells,
    templates: {
      active: tplRow.active,
      hidden: tplRow.hidden,
      deleted: tplRow.deleted,
      total: tplRow.total,
    },
  }
}
