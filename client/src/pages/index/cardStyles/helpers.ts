/**
 * Shared canvas drawing helpers used across card style renderers.
 */
import type {
  Canvas2DContextLike,
  CanvasImageLike,
  CanvasNodeLike,
} from './types'

export const MAX_IMG_OBJ_CACHE_SIZE = 60

/** Draw a rounded rectangle path (does NOT fill or stroke) */
export function roundRect(
  ctx: Pick<Canvas2DContextLike, 'beginPath' | 'moveTo' | 'lineTo' | 'arcTo' | 'closePath'>,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const cr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + cr, y)
  ctx.lineTo(x + w - cr, y)
  ctx.arcTo(x + w, y, x + w, y + cr, cr)
  ctx.lineTo(x + w, y + h - cr)
  ctx.arcTo(x + w, y + h, x + w - cr, y + h, cr)
  ctx.lineTo(x + cr, y + h)
  ctx.arcTo(x, y + h, x, y + h - cr, cr)
  ctx.lineTo(x, y + cr)
  ctx.arcTo(x, y, x + cr, y, cr)
  ctx.closePath()
}

// Module-level LRU cache: canvas Image objects keyed by src path.
// Validated against the canvas node so different canvases (e.g. bingoCanvas vs
// polaroidCanvas) never collide, and capped to bound memory usage.
const _imgObjCache = new Map<string, { img: CanvasImageLike; canvas: CanvasNodeLike }>()

function setCachedImage(src: string, entry: { img: CanvasImageLike; canvas: CanvasNodeLike }): void {
  if (_imgObjCache.has(src)) {
    _imgObjCache.delete(src)
  }
  while (_imgObjCache.size >= MAX_IMG_OBJ_CACHE_SIZE) {
    const oldestKey = _imgObjCache.keys().next().value
    if (oldestKey === undefined) break
    _imgObjCache.delete(oldestKey)
  }
  _imgObjCache.set(src, entry)
}

export function clearImgObjCache(): void {
  _imgObjCache.clear()
}

export function getImgObjCacheSize(): number {
  return _imgObjCache.size
}

/** Load an image from a path via Canvas 2D API (LRU-cached by src + canvas) */
export function loadCanvasImage(canvas: CanvasNodeLike, src: string): Promise<CanvasImageLike> {
  const cached = _imgObjCache.get(src)
  if (cached && cached.canvas === canvas) {
    setCachedImage(src, cached)
    return Promise.resolve(cached.img)
  }
  return new Promise((resolve, reject) => {
    const img = canvas.createImage()
    img.onload = () => {
      setCachedImage(src, { img, canvas })
      resolve(img)
    }
    img.onerror = (err: unknown) => reject(err)
    img.src = src
  })
}

/**
 * Break text into lines that fit within maxWidth. Returns an array of line
 * strings; if the text exceeds maxLines, the last line is truncated with an
 * ellipsis.
 */
export function wrapText(
  ctx: Pick<Canvas2DContextLike, 'measureText'>,
  text: string,
  maxWidth: number,
  maxLines: number = 3,
): string[] {
  const lines: string[] = []
  let current = ''
  for (const char of text) {
    const test = current + char
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current)
      current = char
      if (lines.length >= maxLines) break
    } else {
      current = test
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current)
  } else if (current && lines.length === maxLines) {
    let last = lines[maxLines - 1]
    while (last.length > 0 && ctx.measureText(last + '…').width > maxWidth) {
      last = last.slice(0, -1)
    }
    lines[maxLines - 1] = last + '…'
  }
  return lines
}

/** Generate tiled noise texture for paper feel */
export function drawNoiseTile(
  ctx: Pick<Canvas2DContextLike, 'createImageData' | 'putImageData'>,
  w: number,
  h: number,
  alpha: number = 15,
  seed: number = 12345,
): void {
  const noiseW = 200
  const noiseH = 200
  const noiseImageData = ctx.createImageData(noiseW, noiseH)
  const data = noiseImageData.data
  let s = seed
  for (let i = 0; i < data.length; i += 4) {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    const v = (s >> 16) & 0xff
    data[i] = v
    data[i + 1] = v
    data[i + 2] = v
    data[i + 3] = alpha
  }
  for (let ny = 0; ny < h; ny += noiseH) {
    for (let nx = 0; nx < w; nx += noiseW) {
      ctx.putImageData(noiseImageData, nx, ny)
    }
  }
}

/**
 * Get ISO week number of the year (1-52/53)
 */
export function getWeekNumber(date: Date = new Date()): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  const dayNum = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  return Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7)
}

/**
 * Format week string like "Week 08"
 */
export function formatWeekString(date: Date = new Date()): string {
  const week = getWeekNumber(date)
  return `Week ${String(week).padStart(2, '0')}`
}
