/**
 * Admin dashboard statistics & system telemetry routes:
 *  - GET /api/admin/stats
 *  - GET /api/admin/system
 */
import fs from 'fs'
import path from 'path'
import { Router, Request, Response } from 'express'
import { getDb } from '../../db/database'
import { config } from '../../config'
import type { ApiResponse } from '../../../../shared/types'

const router = Router()

// GET /api/admin/stats
router.get('/stats', (_req: Request, res: Response): void => {
  const db = getDb()

  const userStats = db.prepare(`
    SELECT
      COUNT(*) as totalUsers,
      COUNT(CASE WHEN created_at >= datetime('now', '-30 days') THEN 1 END) as newUsers30d,
      COUNT(CASE WHEN updated_at >= datetime('now', '-7 days') THEN 1 END) as activeUsers7d,
      COUNT(CASE WHEN updated_at >= datetime('now', '-1 day') THEN 1 END) as activeUsers1d
    FROM users
  `).get() as any

  const boardStats = db.prepare(`
    SELECT
      COUNT(*) as totalBoards,
      COUNT(CASE WHEN is_active = 1 THEN 1 END) as activeBoards,
      ROUND(AVG(grid_size), 1) as avgGridSize
    FROM boards
  `).get() as any

  const templateStats = db.prepare(`
    SELECT
      COUNT(CASE WHEN status = 'active' THEN 1 END) as activeTemplates,
      COUNT(CASE WHEN status = 'hidden' THEN 1 END) as hiddenTemplates,
      COUNT(CASE WHEN status = 'deleted' THEN 1 END) as deletedTemplates,
      SUM(CASE WHEN status = 'active' THEN use_count ELSE 0 END) as totalUses,
      SUM(CASE WHEN status = 'active' THEN favorite_count ELSE 0 END) as totalFavorites
    FROM templates
  `).get() as any

  const illustrationStats = db.prepare(`
    SELECT COUNT(*) as totalIllustrations FROM illustrations
  `).get() as any

  const dailyNewUsers = db.prepare(`
    SELECT strftime('%Y-%m-%d', created_at) as date, COUNT(*) as count
    FROM users
    WHERE created_at >= datetime('now', '-30 days')
    GROUP BY date
    ORDER BY date
  `).all() as Array<{ date: string; count: number }>

  const categoryDistribution = db.prepare(`
    SELECT category, COUNT(*) as count, SUM(use_count) as totalUses
    FROM templates
    WHERE status = 'active'
    GROUP BY category
    ORDER BY count DESC
  `).all() as Array<{ category: string; count: number; totalUses: number }>

  res.json({
    success: true,
    data: {
      users: userStats,
      boards: boardStats,
      templates: templateStats,
      illustrations: illustrationStats,
      dailyNewUsers,
      categoryDistribution,
    },
  } as ApiResponse)
})

// GET /api/admin/system
router.get('/system', (_req: Request, res: Response): void => {
  let dbSize = 0
  try {
    const stat = fs.statSync(config.dbPath)
    dbSize = stat.size
  } catch { /* ignore */ }

  let uploadsSize = 0
  let uploadsCount = 0
  try {
    const walkDir = (dir: string) => {
      if (!fs.existsSync(dir)) return
      const entries = fs.readdirSync(dir, { withFileTypes: true })
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walkDir(fullPath)
        } else {
          uploadsSize += fs.statSync(fullPath).size
          uploadsCount++
        }
      }
    }
    walkDir(config.uploadDir)
  } catch { /* ignore */ }

  res.json({
    success: true,
    data: {
      nodeVersion: process.version,
      uptime: Math.floor(process.uptime()),
      memoryUsage: process.memoryUsage(),
      dbSizeBytes: dbSize,
      uploadsSizeBytes: uploadsSize,
      uploadsFileCount: uploadsCount,
      storageDriver: config.storage.driver,
    },
  } as ApiResponse)
})

export default router
