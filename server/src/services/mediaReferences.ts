import fs from 'fs/promises'
import path from 'path'
import type { Database } from 'better-sqlite3'
import { validateStorageKey, type StorageDriver } from './storage'

export function extractStorageKey(pathOrUrl: string | null): string {
  if (!pathOrUrl) return ''
  let value = pathOrUrl.trim()
  while (value.startsWith('http://') || value.startsWith('https://')) {
    try {
      value = decodeURIComponent(new URL(value).pathname.slice(1))
    } catch {
      return ''
    }
  }
  return value.startsWith('/uploads/') ? value.slice('/uploads/'.length) : value
}

export const LEGACY_URL_REFERENCES_SQL = `
  SELECT image_name AS key FROM cells WHERE image_name GLOB 'http*'
  UNION ALL SELECT illustration_path AS key FROM cells WHERE illustration_path GLOB 'http*'
  UNION ALL SELECT image_path AS key FROM template_cells WHERE image_path GLOB 'http*'
`

/**
 * Checks whether a storage key is referenced by any cell or template cell.
 * Uses indexed exact-match lookups first (O(log N) via idx_cells_image_name,
 * idx_cells_illustration_path, idx_template_cells_image_path) and only falls
 * back to an indexed prefix range scan of legacy absolute-URL rows (`GLOB 'http*'`).
 */
export function isMediaKeyReferenced(db: Database, key: string): boolean {
  if (!key) return false
  const canonicalKey = extractStorageKey(key).replace(/^uploads\//, '')
  if (!canonicalKey) return false

  const slashUploads = `/uploads/${canonicalKey}`
  const bareUploads = `uploads/${canonicalKey}`

  const directHit = db.prepare(`
    SELECT 1 AS hit FROM cells WHERE image_name IN (?, ?, ?)
    UNION ALL
    SELECT 1 AS hit FROM cells WHERE illustration_path IN (?, ?, ?)
    UNION ALL
    SELECT 1 AS hit FROM template_cells WHERE image_path IN (?, ?, ?)
    LIMIT 1
  `).get(
    canonicalKey, slashUploads, bareUploads,
    canonicalKey, slashUploads, bareUploads,
    canonicalKey, slashUploads, bareUploads,
  ) as { hit: number } | undefined

  if (directHit) return true

  // Fallback for legacy rows storing full http(s) URLs (empty in V2)
  const legacyRows = db.prepare(LEGACY_URL_REFERENCES_SQL).iterate() as Iterable<{ key: string }>

  for (const row of legacyRows) {
    const refKey = extractStorageKey(row.key).replace(/^uploads\//, '')
    if (refKey === canonicalKey) return true
  }

  return false
}

/**
 * Shareable objects (illustrations/, templates/) can be attached right after
 * upload, so inline deletion retains them; use `collectOrphanedShareableMedia`
 * with a grace period for offline GC instead.
 * Private photos keep best-effort cleanup via indexed reference checks.
 */
export async function deleteUnreferencedMedia(db: Database, storage: StorageDriver, key: string): Promise<boolean> {
  if (!key) return false
  const normalizedKey = extractStorageKey(key).replace(/^uploads\//, '')
  if (normalizedKey.startsWith('illustrations/') || normalizedKey.startsWith('templates/')) return false
  if (isMediaKeyReferenced(db, normalizedKey)) return false
  try {
    validateStorageKey(key)
    await storage.delete(key)
    return true
  } catch {
    return false
  }
}

export interface CollectOrphanedMediaOptions {
  /** Minimum file age before an unreferenced shareable file is eligible for deletion. Defaults to 24h. */
  graceMs?: number
  /** When true, reports candidate deletions without removing files from disk. */
  dryRun?: boolean
  /** Clock override for deterministic testing. */
  nowMs?: number
}

export interface CollectOrphanedMediaResult {
  scanned: number
  retainedReferenced: number
  retainedRecent: number
  deleted: number
  deletedKeys: string[]
  dryRun: boolean
}

const DEFAULT_GC_GRACE_MS = 24 * 60 * 60 * 1000
const SHAREABLE_PREFIXES = ['illustrations', 'templates'] as const

function isEnoentError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT'
}

async function walkFiles(dir: string): Promise<string[]> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err: unknown) {
    if (isEnoentError(err)) return []
    throw err
  }
  const results: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...await walkFiles(fullPath))
    } else if (entry.isFile()) {
      results.push(fullPath)
    }
  }
  return results
}

/**
 * Grace-period garbage collector for unreferenced local shareable media
 * (`illustrations/` and `templates/`). Only deletes files older than `graceMs`
 * that are not referenced by any `cells` or `template_cells` row.
 */
export async function collectOrphanedShareableMedia(
  db: Database,
  uploadDir: string,
  options: CollectOrphanedMediaOptions = {},
): Promise<CollectOrphanedMediaResult> {
  const graceMs = options.graceMs ?? DEFAULT_GC_GRACE_MS
  const dryRun = options.dryRun ?? false
  const nowMs = options.nowMs ?? Date.now()
  const cutoffMs = nowMs - graceMs

  const result: CollectOrphanedMediaResult = {
    scanned: 0,
    retainedReferenced: 0,
    retainedRecent: 0,
    deleted: 0,
    deletedKeys: [],
    dryRun,
  }

  for (const prefix of SHAREABLE_PREFIXES) {
    const rootDir = path.join(uploadDir, prefix)
    const files = await walkFiles(rootDir)
    for (const fullPath of files) {
      let stat
      try {
        stat = await fs.stat(fullPath)
      } catch (err: unknown) {
        if (isEnoentError(err)) continue
        throw err
      }
      result.scanned++
      const relKey = path.relative(uploadDir, fullPath).split(path.sep).join('/')
      if (stat.mtimeMs > cutoffMs) {
        result.retainedRecent++
        continue
      }
      if (isMediaKeyReferenced(db, relKey)) {
        result.retainedReferenced++
        continue
      }
      if (!dryRun) {
        try {
          await fs.unlink(fullPath)
        } catch (err: unknown) {
          if (isEnoentError(err)) continue
          throw err
        }
      }
      result.deleted++
      result.deletedKeys.push(relKey)
    }
  }

  return result
}
