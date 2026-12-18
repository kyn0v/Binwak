/**
 * Admin authentication route (`POST /api/admin/login`).
 */
import { Router, Request, Response } from 'express'
import {
  generateAdminToken,
  getAdminCredentials,
  verifyAdminCredentials,
} from '../../middleware/adminAuth'
import { asyncRoute } from '../../middleware/asyncRoute'
import type { ApiResponse } from '../../../../shared/types'

const router = Router()

// POST /api/admin/login
router.post('/login', asyncRoute(async (req: Request, res: Response): Promise<void> => {
  const { username, password } = req.body as { username?: string; password?: string }
  const creds = getAdminCredentials()

  if (!creds.username || (!creds.passwordHash && !creds.passwordPlain)) {
    res.status(503).json({ success: false, error: '管理员账号未配置' } as ApiResponse)
    return
  }

  if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
    res.status(400).json({ success: false, error: '请输入用户名和密码' } as ApiResponse)
    return
  }

  const valid = await verifyAdminCredentials(username, password, creds)
  if (!valid) {
    res.status(401).json({ success: false, error: '用户名或密码错误' } as ApiResponse)
    return
  }

  const token = generateAdminToken(username)
  res.json({ success: true, data: { token } } as ApiResponse)
}))

export default router
