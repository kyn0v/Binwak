/**
 * Admin API routes aggregator.
 *
 * /login is public; all other sub-routers are protected by adminAuthMiddleware.
 */
import { Router } from 'express'
import { adminAuthMiddleware } from '../../middleware/adminAuth'
import adminAuthRoutes from './auth'
import adminStatsRoutes from './stats'
import adminUsersRoutes from './users'
import adminTemplatesRoutes from './templates'
import adminWordbankRoutes from './wordbank'

const router = Router()

router.use('/', adminAuthRoutes)
router.use(adminAuthMiddleware)
router.use('/', adminStatsRoutes)
router.use('/users', adminUsersRoutes)
router.use('/templates', adminTemplatesRoutes)
router.use('/wordbank', adminWordbankRoutes)

export default router
