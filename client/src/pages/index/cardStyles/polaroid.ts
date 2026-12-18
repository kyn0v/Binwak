/**
 * Polaroid / Film Diary card style
 *
 * Layout regions (top to bottom):
 *   Background — full canvas: paper texture + shadows
 *   Header     — reserved, currently empty
 *   Board      — bingo grid image + border + film holes
 *   Footer     — fitted title, separator, date/week, optional restrained Binwak stamp
 */
import type {
  Canvas2DContextLike,
  CanvasNodeLike,
  CardRenderContext,
  CardRenderData,
  CardStyleDefinition,
} from './types'
import { roundRect, loadCanvasImage, drawNoiseTile, formatWeekString } from './helpers'

const FALLBACK_RGB = { r: 34, g: 34, b: 34 } as const

/**
 * Convert a 3-digit (#RGB) or 6-digit (#RRGGBB) hex color to rgba(...).
 * Gracefully falls back to neutral ink for invalid/non-hex input (never produces NaN).
 */
export function hexToRgba(hex: string, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) ? Math.min(Math.max(alpha, 0), 1) : 1
  const normalized = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : ''

  if (/^[0-9a-fA-F]{3}$/.test(normalized)) {
    const r = parseInt(normalized[0] + normalized[0], 16)
    const g = parseInt(normalized[1] + normalized[1], 16)
    const b = parseInt(normalized[2] + normalized[2], 16)
    return `rgba(${r},${g},${b},${safeAlpha})`
  }

  if (/^[0-9a-fA-F]{6}$/.test(normalized)) {
    const r = parseInt(normalized.substring(0, 2), 16)
    const g = parseInt(normalized.substring(2, 4), 16)
    const b = parseInt(normalized.substring(4, 6), 16)
    return `rgba(${r},${g},${b},${safeAlpha})`
  }

  return `rgba(${FALLBACK_RGB.r},${FALLBACK_RGB.g},${FALLBACK_RGB.b},${safeAlpha})`
}

/**
 * Truncate single-line text with a trailing ellipsis so it fits inside maxWidth.
 */
export function fitSingleLineText(
  ctx: Pick<Canvas2DContextLike, 'measureText'>,
  text: string,
  maxWidth: number,
): string {
  if (maxWidth <= 0) return ''
  if (ctx.measureText(text).width <= maxWidth) return text

  const chars = Array.from(text)
  while (chars.length > 0 && ctx.measureText(`${chars.join('')}…`).width > maxWidth) {
    chars.pop()
  }
  return `${chars.join('')}…`
}

/** Region descriptor: y position and available height */
interface Region {
  y: number
  h: number
}

// ── Background ──────────────────────────────────────────────

function drawBackground(
  ctx: Canvas2DContextLike,
  cardW: number,
  cardH: number,
  cornerR: number,
  bg: string,
): void {
  // Paper gradient
  const grad = ctx.createLinearGradient(0, 0, cardW * 0.3, cardH)
  grad.addColorStop(0, bg)
  grad.addColorStop(0.35, bg)
  grad.addColorStop(1, bg)
  roundRect(ctx, 0, 0, cardW, cardH, cornerR)
  ctx.fillStyle = grad
  ctx.fill()

  // Noise texture for paper feel
  ctx.save()
  roundRect(ctx, 0, 0, cardW, cardH, cornerR)
  ctx.clip()
  drawNoiseTile(ctx, cardW, cardH, 15)
  ctx.globalCompositeOperation = 'destination-over'
  const grad2 = ctx.createLinearGradient(0, 0, cardW * 0.3, cardH)
  grad2.addColorStop(0, bg)
  grad2.addColorStop(0.35, bg)
  grad2.addColorStop(1, bg)
  ctx.fillStyle = grad2
  ctx.fillRect(0, 0, cardW, cardH)
  ctx.globalCompositeOperation = 'source-over'
  ctx.restore()

  // Inner shadow
  ctx.save()
  roundRect(ctx, 0, 0, cardW, cardH, cornerR)
  ctx.clip()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.04)'
  ctx.shadowBlur = 30
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 2
  ctx.strokeStyle = 'rgba(0,0,0,0.03)'
  ctx.lineWidth = 2
  roundRect(ctx, 1, 1, cardW - 2, cardH - 2, cornerR)
  ctx.stroke()
  ctx.restore()

  // Outer shadow
  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.25)'
  ctx.shadowBlur = 40
  ctx.shadowOffsetY = 8
  ctx.strokeStyle = 'rgba(0,0,0,0)'
  ctx.lineWidth = 0
  roundRect(ctx, 0, 0, cardW, cardH, cornerR)
  ctx.stroke()
  ctx.restore()
}

// ── Header (reserved) ───────────────────────────────────────

function drawHeader(
  _ctx: Canvas2DContextLike,
  _region: Region,
  _cardW: number,
  _padSide: number,
  _textColor: string,
): void {
  // Reserved for future use
}

// ── Board ───────────────────────────────────────────────────

async function drawBoard(
  ctx: Canvas2DContextLike,
  canvas: CanvasNodeLike,
  region: Region,
  cardW: number,
  padSide: number,
  bg: string,
  textColor: string,
  boardImagePath: string,
): Promise<void> {
  const boardW = cardW - padSide * 2
  const boardH = boardW
  const imgR = 8
  const boardX = padSide
  const boardY = region.y

  // Board image
  const boardImg = await loadCanvasImage(canvas, boardImagePath)
  ctx.save()
  roundRect(ctx, boardX, boardY, boardW, boardH, imgR)
  ctx.clip()
  ctx.fillStyle = bg
  ctx.fillRect(boardX, boardY, boardW, boardH)
  ctx.shadowColor = 'rgba(0,0,0,0.06)'
  ctx.shadowBlur = 6
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 0
  ctx.drawImage(boardImg, 0, 0, boardImg.width, boardImg.height, boardX, boardY, boardW, boardH)
  ctx.restore()

  // Border
  ctx.save()
  ctx.strokeStyle = hexToRgba(textColor, 0.25)
  ctx.lineWidth = 4
  roundRect(ctx, boardX, boardY, boardW, boardH, imgR)
  ctx.stroke()
  ctx.restore()

  // Film strip holes
  ctx.save()
  ctx.fillStyle = hexToRgba(textColor, 0.15)
  const holeR = 10
  const holeSpacing = 80
  const holesCount = Math.floor(boardH / holeSpacing)
  for (let i = 0; i < holesCount; i++) {
    const hy = boardY + 40 + i * holeSpacing
    ctx.beginPath()
    ctx.arc(padSide / 2, hy, holeR, 0, Math.PI * 2)
    ctx.fill()
    ctx.beginPath()
    ctx.arc(cardW - padSide / 2, hy, holeR, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

// ── Brand Stamp (optional right-side Polaroid footer badge) ─

function drawBrandStamp(
  ctx: Canvas2DContextLike,
  right: number,
  topY: number,
  textColor: string,
): { stampX: number; stampW: number } {
  const stampW = 248
  const stampH = 92
  const stampX = right - stampW
  const stampY = topY + 6

  ctx.save()

  // Restrained low-contrast frame
  roundRect(ctx, stampX, stampY, stampW, stampH, 12)
  ctx.fillStyle = hexToRgba(textColor, 0.04)
  ctx.fill()
  ctx.strokeStyle = hexToRgba(textColor, 0.2)
  ctx.lineWidth = 2
  ctx.stroke()

  // Minimal 3x3 bingo mini-code grid on the left inside the stamp
  const gridOriginX = stampX + 18
  const gridOriginY = stampY + 19
  const tile = 14
  const tileGap = 6
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const tx = gridOriginX + col * (tile + tileGap)
      const ty = gridOriginY + row * (tile + tileGap)
      const isDiag = row === col
      roundRect(ctx, tx, ty, tile, tile, 3)
      ctx.fillStyle = hexToRgba(textColor, isDiag ? 0.42 : 0.14)
      ctx.fill()
    }
  }

  // Brand mark + subtle caption on the right inside the stamp
  const textX = gridOriginX + 3 * tile + 2 * tileGap + 18
  ctx.fillStyle = hexToRgba(textColor, 0.62)
  ctx.font = 'bold 28px sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillText('Binwak', textX, stampY + 18)

  ctx.fillStyle = hexToRgba(textColor, 0.38)
  ctx.font = '18px monospace'
  ctx.fillText('CITYWALK', textX, stampY + 54)

  ctx.restore()
  return { stampX, stampW }
}

// ── Footer ──────────────────────────────────────────────────

function drawFooter(
  ctx: Canvas2DContextLike,
  region: Region,
  cardW: number,
  padSide: number,
  textColor: string,
  title: string,
  watermark: string,
  showBrandBadge: boolean,
): void {
  const left = padSide + 10
  const right = cardW - padSide - 10
  const maxFooterWidth = right - left
  let curY = region.y

  // Separator line position
  const sepY = curY + 110

  // Title (left, bottom-aligned to separator, truncated with ellipsis so it never overflows)
  ctx.fillStyle = textColor
  ctx.font = 'bold 64px sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'bottom'
  const fittedTitle = fitSingleLineText(ctx, title || 'Binwak', maxFooterWidth)
  ctx.fillText(fittedTitle, left, sepY - 30)

  // Separator line
  ctx.strokeStyle = hexToRgba(textColor, 0.18)
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(left, sepY)
  ctx.lineTo(right, sepY)
  ctx.stroke()

  // Info row below separator
  curY = sepY + 20
  const now = new Date()
  const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`
  const weekStr = formatWeekString(now)

  // Date (left, top)
  ctx.fillStyle = hexToRgba(textColor, 0.5)
  ctx.font = '44px monospace'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillText(dateStr, left, curY + 6)

  // Week (left, below date)
  ctx.font = '40px monospace'
  ctx.fillText(weekStr, left, curY + 56)

  // Right-side brand badge / stamp (omitted when showBrandBadge === false for pure export)
  if (showBrandBadge) {
    const { stampX } = drawBrandStamp(ctx, right, curY, textColor)
    if (watermark) {
      ctx.fillStyle = hexToRgba(textColor, 0.45)
      ctx.font = 'italic 36px sans-serif'
      ctx.textAlign = 'right'
      ctx.textBaseline = 'top'
      const maxWatermarkWidth = Math.max(0, stampX - left - 360)
      if (maxWatermarkWidth > 80) {
        const fittedWatermark = fitSingleLineText(ctx, watermark, maxWatermarkWidth)
        ctx.fillText(fittedWatermark, stampX - 28, curY + 34)
      }
    }
  }
}

// ── Card style definition ───────────────────────────────────

export const polaroidStyle: CardStyleDefinition = {
  id: 'polaroid',
  name: '胶片·日记',
  icon: '📷',
  description: '经典拍立得效果，纸质纹理背景',
  canvasWidth: 1700,
  canvasHeight: 1950,

  async render(rctx: CardRenderContext, opts: CardRenderData): Promise<void> {
    const { canvas, ctx, width: cardW, height: cardH } = rctx
    const { boardImagePath, title, watermark, colors, showBrandBadge } = opts

    const bg = colors.bg || '#EFE2C8'
    const textColor = colors.textColor || '#3D2E1E'
    const padSide = 80
    const cornerR = 16
    const boardSize = cardW - padSide * 2

    // Layout: divide card into regions
    const headerH = 80
    const boardH = boardSize
    const footerGap = 36
    const footerY = headerH + boardH + footerGap
    const footerH = cardH - footerY

    const header: Region = { y: 0, h: headerH }
    const board: Region = { y: headerH, h: boardH }
    const footer: Region = { y: footerY, h: footerH }

    // Draw each region
    drawBackground(ctx, cardW, cardH, cornerR, bg)
    drawHeader(ctx, header, cardW, padSide, textColor)
    await drawBoard(ctx, canvas, board, cardW, padSide, bg, textColor, boardImagePath)
    drawFooter(
      ctx,
      footer,
      cardW,
      padSide,
      textColor,
      title,
      watermark,
      showBrandBadge !== false,
    )
  },
}
