import express from 'express'
import path from 'path'
import cors from 'cors'
import helmet from 'helmet'
import morgan from 'morgan'
import rateLimit from 'express-rate-limit'
import { config } from './config'
import { getDb } from './db/database'
import { errorHandler } from './middleware/errorHandler'
import { traceIdMiddleware } from './middleware/traceId'
import authRoutes from './routes/auth'
import boardRoutes from './routes/boards'
import uploadRoutes from './routes/upload'
import templateRoutes from './routes/templates'
import moderationRoutes from './routes/moderation'
import feedbackRoutes from './routes/feedback'

export function createApp() {
  const app = express()

  // Trust X-Forwarded-For behind Nginx so rate-limit uses real IP
  if (config.nodeEnv === 'production') {
    app.set('trust proxy', 1)
  }

  // ---------- Security middleware ----------
  // Allow admin page to load CDN images
  const cdnDomain = config.storage.oss.cdnDomain
  const imgSrc = ["'self'", 'data:', 'blob:']
  if (cdnDomain) imgSrc.push(`https://${cdnDomain}`)

  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        'img-src': imgSrc,
      },
    },
  }))

  // Request tracing
  app.use(traceIdMiddleware)

  // Request logging (with traceId)
  morgan.token('trace-id', (req) => (req as express.Request).traceId || '-')
  if (config.nodeEnv === 'production') {
    // Production: JSON format for grep/jq
    app.use(morgan((tokens, req, res) => JSON.stringify({
      time: tokens.date(req, res, 'iso'),
      method: tokens.method(req, res),
      url: tokens.url(req, res),
      status: Number(tokens.status(req, res)),
      ms: Number(tokens['response-time'](req, res)),
      size: tokens.res(req, res, 'content-length') || '0',
      traceId: tokens['trace-id'](req, res),
    })))
  } else if (config.nodeEnv !== 'test') {
    // Dev: human-readable format
    app.use(morgan(':method :url :status :response-time ms [:trace-id]'))
  }

  app.use(cors({
    origin: config.nodeEnv === 'production'
      ? ['https://servicewechat.com']
      : true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  }))

  // Global rate limit: 120 req/min per IP (skipped in test)
  if (config.nodeEnv !== 'test') {
    app.use(rateLimit({
      windowMs: 60 * 1000,
      max: 120,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, error: '请求过于频繁，请稍后再试' },
    }))
  }

  app.use(express.json({ limit: '100kb' }))
  app.use(express.urlencoded({ extended: true, limit: '100kb' }))

  // Static files: only expose public asset prefixes directly. Private check-in
  // photos (`photos/`) are served via signed temporary URLs at /api/upload/file.
  app.use('/uploads/illustrations', express.static(path.join(config.uploadDir, 'illustrations')))
  app.use('/uploads/templates', express.static(path.join(config.uploadDir, 'templates')))

  // ---------- Rate limits for sensitive endpoints (skipped in test) ----------
  if (config.nodeEnv !== 'test') {
    const loginLimiter = rateLimit({
      windowMs: 60 * 1000,
      max: 10,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, error: '登录请求过于频繁，请稍后再试' },
    })
    const uploadLimiter = rateLimit({
      windowMs: 60 * 60 * 1000,
      max: 60,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, error: '上传过于频繁，请稍后再试' },
    })
    const feedbackLimiter = rateLimit({
      windowMs: 60 * 60 * 1000,
      max: 10,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, error: '反馈提交过于频繁，请稍后再试' },
    })
    const moderationLimiter = rateLimit({
      windowMs: 60 * 1000,
      max: 30,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, error: '审核请求过于频繁，请稍后再试' },
    })
    app.use('/api/auth/login', loginLimiter)
    app.use('/api/auth/refresh', loginLimiter)
    app.post('/api/upload', uploadLimiter)
    app.post('/api/upload/illustration', uploadLimiter)
    app.post('/api/feedback', feedbackLimiter)
    app.use('/api/moderation', moderationLimiter)
  }

  // ---------- Routes ----------
  app.use('/api/auth', authRoutes)
  app.use('/api/boards', boardRoutes)
  app.use('/api/upload', uploadRoutes)
  app.use('/api/templates', templateRoutes)
  app.use('/api/moderation', moderationRoutes)
  app.use('/api/feedback', feedbackRoutes)

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ success: true, data: { status: 'ok', time: new Date().toISOString() } })
  })

  // ---------- Error handling ----------
  app.use(errorHandler)

  // Initialize database
  getDb()

  return app
}
