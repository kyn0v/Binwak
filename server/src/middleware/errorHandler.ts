import { Request, Response, NextFunction } from 'express'
import multer from 'multer'
import { logger } from '../services/logger'

function extractHttpStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) return null
  const record = err as { statusCode?: unknown; status?: unknown }
  const candidate =
    typeof record.statusCode === 'number'
      ? record.statusCode
      : typeof record.status === 'number'
        ? record.status
        : null
  return candidate !== null && Number.isInteger(candidate) ? candidate : null
}

export function errorHandler(err: Error, req: Request, res: Response, _next: NextFunction): void {
  const traceId = req.traceId || '-'
  const context = {
    traceId,
    method: req.method,
    url: req.originalUrl,
    userId: (req as Request & { user?: { userId?: number } }).user?.userId,
  }

  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400
    const message = err.code === 'LIMIT_FILE_SIZE' ? '文件大小超过限制' : err.message || '上传参数错误'
    logger.warn(message, { ...context, code: err.code })
    res.status(status).json({
      success: false,
      error: message,
      traceId,
    })
    return
  }

  const httpStatus = extractHttpStatus(err)

  if (err instanceof SyntaxError && ('body' in err || httpStatus === 400)) {
    logger.warn('Malformed JSON body', context)
    res.status(400).json({
      success: false,
      error: '请求体 JSON 格式错误',
      traceId,
    })
    return
  }

  if (httpStatus !== null && httpStatus >= 400 && httpStatus <= 499) {
    logger.warn(err.message, { ...context, status: httpStatus })
    res.status(httpStatus).json({
      success: false,
      error: err.message || '请求无效',
      traceId,
    })
    return
  }

  logger.error(err.message, {
    ...context,
    stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined,
  })

  res.status(500).json({
    success: false,
    error: process.env.NODE_ENV === 'production'
      ? '服务器内部错误'
      : err.message,
    traceId,
  })
}
