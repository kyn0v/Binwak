/**
 * Canvas card export composable.
 * Handles building the bingo card image on canvas and saving to album.
 */
import { type Ref, nextTick, ref } from 'vue'
import type {
  Canvas2DContextLike,
  CanvasImageLike,
  CanvasNodeLike,
  CardRenderData,
  CardStyleDefinition,
  CellLike,
} from './cardStyles/types'
import { roundRect, loadCanvasImage, wrapText } from './cardStyles/helpers'
import { EXPORT_CANVAS_SIZE } from '@/config/limits'
import { STORAGE_KEYS } from '@/config/storageKeys'
import { getPlatform, type SaveToAlbumResult } from '@/platform'
import { resolveApiUrl } from '@/services/api'
import { safeGet } from '@/utils/safeStorage'

export const MAX_LOCAL_PATH_CACHE_SIZE = 60

type ThemeValue = {
  canvasBg: string
  canvasCellBg: string
  canvasTextColor: string
  completedCellBg: string
  borderColor: string
  ringColor: string
  cellBorderStyle: string
  cellBorderWidth: string
  cellBorderRadius: string
}

interface SelectorNodeEntry {
  node?: CanvasNodeLike
}

interface CanvasExportOptions {
  canvas: CanvasNodeLike
  destWidth: number
  destHeight: number
  success: (res: { tempFilePath: string }) => void
  fail: (err: unknown) => void
}

// ── canvas helpers ──

function getCanvas2D(
  id: string,
  width: number,
  height?: number,
): Promise<{ canvas: CanvasNodeLike; ctx: Canvas2DContextLike }> {
  const h = height ?? width
  return new Promise((resolve, reject) => {
    const query = uni.createSelectorQuery()
    query
      .select(`#${id}`)
      .fields({ node: true, size: true }, () => {})
      .exec((res: unknown) => {
        const entries = Array.isArray(res) ? (res as SelectorNodeEntry[]) : []
        const canvas = entries[0]?.node
        if (!canvas) {
          reject(new Error(`canvas #${id} not found`))
          return
        }
        canvas.width = width
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error(`canvas #${id} 2D context unavailable`))
          return
        }
        resolve({ canvas, ctx })
      })
  })
}

function exportCanvasToTempFile(
  canvas: CanvasNodeLike,
  destWidth: number,
  destHeight: number,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const exportFn = uni.canvasToTempFilePath as unknown as (opts: CanvasExportOptions) => void
    exportFn({
      canvas,
      destWidth,
      destHeight,
      success: (res) => resolve(res.tempFilePath),
      fail: reject,
    })
  })
}

// Module-level LRU cache: remote URL → local temp path (capped to bound memory)
const _localPathCache = new Map<string, string>()

function setLocalPathCache(key: string, localPath: string): void {
  if (_localPathCache.has(key)) {
    _localPathCache.delete(key)
  }
  while (_localPathCache.size >= MAX_LOCAL_PATH_CACHE_SIZE) {
    const oldestKey = _localPathCache.keys().next().value
    if (oldestKey === undefined) break
    _localPathCache.delete(oldestKey)
  }
  _localPathCache.set(key, localPath)
}

/** Strip query string for stable cache keys (OSS signed URLs change params each time) */
function cacheKey(url: string): string {
  const idx = url.indexOf('?')
  return idx >= 0 ? url.substring(0, idx) : url
}

function resolveRemoteUrl(src: string): string {
  if (src.startsWith('/') && !src.startsWith('/static/')) {
    return resolveApiUrl(src)
  }
  return src
}

/** Download a remote URL to local temp file (hits HTTP cache if already downloaded by <image>) */
function resolveLocalPath(src: string): Promise<string> {
  const resolvedSrc = resolveRemoteUrl(src)
  if (!resolvedSrc.startsWith('http')) return Promise.resolve(resolvedSrc)
  const key = cacheKey(resolvedSrc)
  const cached = _localPathCache.get(key)
  if (cached) {
    setLocalPathCache(key, cached)
    return Promise.resolve(cached)
  }
  return new Promise((resolve) => {
    uni.downloadFile({
      url: resolvedSrc,
      success: (res) => {
        if (res.statusCode === 200 && res.tempFilePath) {
          setLocalPathCache(key, res.tempFilePath)
          resolve(res.tempFilePath)
        } else {
          resolve(resolvedSrc) // fallback
        }
      },
      fail: () => resolve(resolvedSrc),
    })
  })
}

// Track ongoing pre-warm so buildCardImage can await it
let _preWarmPromise: Promise<void> | null = null

/**
 * Pre-warm the local path cache for a list of remote URLs.
 * Call this after illustrations are loaded so the first preview is fast.
 */
export function preWarmLocalPaths(urls: string[]): void {
  const toResolve = urls
    .map((u) => (u ? resolveRemoteUrl(u) : ''))
    .filter((u) => u && u.startsWith('http') && !_localPathCache.has(cacheKey(u)))
  if (toResolve.length === 0) return
  const batchSize = 6
  let chain = Promise.resolve()
  for (let i = 0; i < toResolve.length; i += batchSize) {
    const batch = toResolve.slice(i, i + batchSize)
    chain = chain.then(() => Promise.all(batch.map((u) => resolveLocalPath(u))).then(() => {}))
  }
  _preWarmPromise = chain
    .then(() => { _preWarmPromise = null })
    .catch(() => { _preWarmPromise = null })
}

/** Clamp a grayscale rect cleanly within [0, maxWidth] x [0, maxHeight] */
export function clampGrayRect(
  rect: { gx: number; gy: number; gw: number; gh: number },
  maxWidth: number,
  maxHeight: number,
): { x0: number; y0: number; x1: number; y1: number } {
  const x0 = Math.max(0, Math.min(maxWidth, Math.floor(rect.gx)))
  const y0 = Math.max(0, Math.min(maxHeight, Math.floor(rect.gy)))
  const x1 = Math.max(x0, Math.min(maxWidth, Math.ceil(rect.gx + rect.gw)))
  const y1 = Math.max(y0, Math.min(maxHeight, Math.ceil(rect.gy + rect.gh)))
  return { x0, y0, x1, y1 }
}

function getCellPhotoSrc(cell: CellLike | undefined): string {
  return cell?.localPath || cell?.imagePath || ''
}

function getCellIllustSrc(cell: CellLike | undefined): string {
  return cell?.illustrationUrl || cell?.illustrationPath || ''
}

// ── main export ──

export function useCanvasExport(
  gridSize: Ref<number>,
  cells: Ref<CellLike[]>,
  theme: Ref<ThemeValue>,
  boardTitle: Ref<string>,
  getCardStyle: () => CardStyleDefinition,
  getBoardSequenceNumber: () => Promise<number | null>,
  isIllustMode: Ref<boolean>,
  showBrandBadge?: Ref<boolean>,
) {
  const previewImagePath = ref('')

  async function buildCardImage(): Promise<string> {
    const canvasSize = EXPORT_CANVAS_SIZE
    const size = gridSize.value
    const padding = 40
    const gap = 20
    const boardSize = canvasSize - padding * 2
    const cellSize = (boardSize - gap * (size - 1)) / size
    const rpxScale = canvasSize / 750
    const radius = (parseInt(theme.value.cellBorderRadius, 10) || 32) * rpxScale
    const canvasBorderWidth = parseInt(theme.value.cellBorderWidth, 10) || 4

    const { canvas, ctx } = await getCanvas2D('bingoCanvas', canvasSize)

    // Parallel preload: resolve remote URLs to local cache paths, then load into canvas
    if (_preWarmPromise) {
      await _preWarmPromise
    }
    const imageMap = new Map<string, CanvasImageLike | null>()
    const uniqueSrcs: string[] = []
    for (const cell of cells.value) {
      const photoSrc = getCellPhotoSrc(cell)
      const illustSrc = isIllustMode.value ? getCellIllustSrc(cell) : ''
      const src = photoSrc || illustSrc
      if (src && !imageMap.has(src)) {
        imageMap.set(src, null) // placeholder to dedupe
        uniqueSrcs.push(src)
      }
    }
    // Step 1: resolve all remote URLs to local temp paths in parallel
    const localPaths = await Promise.all(uniqueSrcs.map((s) => resolveLocalPath(s)))
    // Step 2: load local images into canvas in parallel
    await Promise.all(
      uniqueSrcs.map((src, i) =>
        loadCanvasImage(canvas, localPaths[i])
          .then((img) => { imageMap.set(src, img) })
          .catch(() => { /* ignore */ }),
      ),
    )

    // board background (matches card bg so gaps between cells are visible)
    ctx.fillStyle = theme.value.canvasBg
    ctx.fillRect(0, 0, canvasSize, canvasSize)

    // Track regions that need grayscale (batched after all cells drawn)
    const grayRegions: { gx: number; gy: number; gw: number; gh: number }[] = []

    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) {
        const idx = row * size + col
        const cell = cells.value[idx]
        const x = padding + col * (cellSize + gap)
        const y = padding + row * (cellSize + gap)
        const photoSrc = getCellPhotoSrc(cell)
        const illustSrc = isIllustMode.value ? getCellIllustSrc(cell) : ''
        const hasPhoto = Boolean(photoSrc)
        const hasIllust = Boolean(illustSrc)

        // cell background — use completed bg for completed cells (but not for illustration cells)
        roundRect(ctx, x, y, cellSize, cellSize, radius)
        ctx.fillStyle = (cell?.completed && hasPhoto)
          ? theme.value.completedCellBg
          : theme.value.canvasCellBg
        ctx.fill()
        ctx.strokeStyle = theme.value.borderColor
        ctx.lineWidth = canvasBorderWidth

        // border style
        const bStyle = theme.value.cellBorderStyle
        if (bStyle === 'dashed') {
          ctx.setLineDash([12, 6])
        } else if (bStyle === 'dotted') {
          ctx.setLineDash([4, 6])
        } else {
          ctx.setLineDash([])
        }
        if (bStyle === 'double') {
          ctx.lineWidth = 2
          ctx.stroke()
          roundRect(ctx, x + 5, y + 5, cellSize - 10, cellSize - 10, Math.max(radius - 5, 0))
          ctx.stroke()
          ctx.setLineDash([])
        } else {
          ctx.stroke()
          ctx.setLineDash([])
        }

        // cell image (photo) — aspectFill
        if (hasPhoto) {
          const img = imageMap.get(photoSrc)
          if (img) {
            ctx.save()
            roundRect(ctx, x, y, cellSize, cellSize, radius)
            ctx.clip()
            const imgAspect = img.width / img.height
            let sx = 0
            let sy = 0
            let sw = img.width
            let sh = img.height
            if (imgAspect > 1) {
              sw = img.height
              sx = (img.width - sw) / 2
            } else {
              sh = img.width
              sy = (img.height - sh) / 2
            }
            ctx.drawImage(img, sx, sy, sw, sh, x, y, cellSize, cellSize)
            ctx.restore()
          }
        } else if (hasIllust) {
          const img = imageMap.get(illustSrc)
          if (img) {
            ctx.save()
            roundRect(ctx, x, y, cellSize, cellSize, radius)
            ctx.clip()
            const pad = cellSize * 0.06
            const area = cellSize - pad * 2 - cellSize * 0.24 // leave room for label
            const imgAspect = img.width / img.height
            let dw: number
            let dh: number
            if (imgAspect > 1) {
              dw = area
              dh = area / imgAspect
            } else {
              dh = area
              dw = area * imgAspect
            }
            const dx = x + (cellSize - dw) / 2
            const dy = y + pad + (area - dh) / 2
            ctx.drawImage(img, 0, 0, img.width, img.height, dx, dy, dw, dh)
            ctx.restore()
            if (!cell?.completed) {
              grayRegions.push({
                gx: Math.floor(dx),
                gy: Math.floor(dy),
                gw: Math.ceil(dw),
                gh: Math.ceil(dh),
              })
            }
          }
        }

        // ✓ checkmark: green circle with white border + white checkmark
        if (cell?.completed && !hasPhoto) {
          ctx.save()
          const badgeR = Math.max(12, Math.round(cellSize * 0.09))
          const badgePad = cellSize * 0.08
          const cx = x + cellSize - badgePad - badgeR
          const cy = y + badgePad + badgeR
          ctx.globalAlpha = 0.85
          ctx.fillStyle = '#34c759'
          ctx.beginPath()
          ctx.arc(cx, cy, badgeR, 0, Math.PI * 2)
          ctx.fill()
          ctx.strokeStyle = '#ffffff'
          ctx.lineWidth = 2
          ctx.stroke()
          ctx.globalAlpha = 1
          ctx.fillStyle = '#ffffff'
          ctx.font = `bold ${Math.round(badgeR * 1.3)}px sans-serif`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText('✓', cx, cy)
          ctx.restore()
        }

        // label at bottom
        const title = cell?.title ?? ''
        if ((hasPhoto || hasIllust) && title) {
          const labelFontSize = Math.max(28, Math.round(cellSize * 0.11))
          ctx.font = `bold ${labelFontSize}px sans-serif`
          const labelPad = cellSize * 0.06
          const labelMaxW = cellSize - labelPad * 2
          const labelLines = wrapText(ctx, title, labelMaxW, 2)
          const labelLineH = labelFontSize * 1.2
          const labelInnerH = labelLines.length * labelLineH
          const labelHeight = Math.max(36, labelInnerH + labelPad * 2)
          const ly = y + cellSize - labelHeight
          const r = radius
          ctx.save()
          ctx.globalAlpha = hasIllust && !hasPhoto ? 0.65 : 0.85
          ctx.fillStyle = hasIllust && !hasPhoto ? '#fff' : '#34c759'
          ctx.beginPath()
          ctx.moveTo(x, ly)
          ctx.lineTo(x + cellSize, ly)
          ctx.lineTo(x + cellSize, y + cellSize - r)
          ctx.arcTo(x + cellSize, y + cellSize, x + cellSize - r, y + cellSize, r)
          ctx.lineTo(x + r, y + cellSize)
          ctx.arcTo(x, y + cellSize, x, y + cellSize - r, r)
          ctx.lineTo(x, ly)
          ctx.closePath()
          ctx.fill()
          ctx.globalAlpha = 1.0
          ctx.fillStyle = hasIllust && !hasPhoto ? theme.value.canvasTextColor : '#fff'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          const labelStartY = ly + (labelHeight - labelInnerH) / 2 + labelLineH / 2
          for (let li = 0; li < labelLines.length; li++) {
            const lineY = labelStartY + li * labelLineH
            ctx.fillText(labelLines[li], x + cellSize / 2, lineY)
            if (hasIllust && !hasPhoto && !cell?.completed) {
              const textW = ctx.measureText(labelLines[li]).width
              const lineW = Math.max(textW + cellSize * 0.1, cellSize * 0.3)
              ctx.strokeStyle = theme.value.canvasTextColor
              ctx.globalAlpha = 0.35
              ctx.lineWidth = Math.max(3, cellSize * 0.015)
              ctx.beginPath()
              ctx.moveTo(x + cellSize / 2 - lineW / 2, lineY)
              ctx.lineTo(x + cellSize / 2 + lineW / 2, lineY)
              ctx.stroke()
              ctx.globalAlpha = 1.0
            }
          }
          ctx.restore()
        } else if (!hasPhoto && !hasIllust) {
          ctx.save()
          ctx.fillStyle = theme.value.canvasTextColor
          const fontSize = Math.max(32, Math.round(cellSize * 0.14))
          ctx.font = `bold ${fontSize}px sans-serif`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          const textX = x + cellSize / 2
          const textPad = cellSize * 0.08
          const maxW = cellSize - textPad * 2
          const lineH = fontSize * 1.3
          const lines = wrapText(ctx, title, maxW, 3)
          const totalH = lines.length * lineH
          const startY = y + (cellSize - totalH) / 2 + lineH / 2
          for (let li = 0; li < lines.length; li++) {
            const ly = startY + li * lineH
            ctx.fillText(lines[li], textX, ly)
            if (!cell?.completed) {
              const textW = ctx.measureText(lines[li]).width
              const lineW = Math.max(textW + cellSize * 0.1, cellSize * 0.3)
              ctx.strokeStyle = theme.value.canvasTextColor
              ctx.globalAlpha = 0.35
              ctx.lineWidth = Math.max(3, cellSize * 0.015)
              ctx.beginPath()
              ctx.moveTo(textX - lineW / 2, ly)
              ctx.lineTo(textX + lineW / 2, ly)
              ctx.stroke()
              ctx.globalAlpha = 1
            }
          }
          ctx.restore()
        }
      }
    }

    // Batched grayscale: ONE getImageData + putImageData for all uncompleted illustration cells
    if (grayRegions.length > 0) {
      const fullData = ctx.getImageData(0, 0, canvasSize, canvasSize)
      const buf = new Uint32Array(fullData.data.buffer)
      const stride = canvasSize
      for (const rect of grayRegions) {
        const { x0, y0, x1, y1 } = clampGrayRect(rect, canvasSize, canvasSize)
        for (let row = y0; row < y1; row++) {
          const rowStart = row * stride
          for (let col = x0; col < x1; col++) {
            const i = rowStart + col
            const pixel = buf[i]
            const r = pixel & 0xFF
            const g = (pixel >> 8) & 0xFF
            const b = (pixel >> 16) & 0xFF
            const a = pixel & 0xFF000000
            const gray = (r * 77 + g * 150 + b * 29) >> 8
            buf[i] = gray | (gray << 8) | (gray << 16) | a
          }
        }
      }
      ctx.putImageData(fullData, 0, 0)
    }

    return exportCanvasToTempFile(canvas, canvasSize, canvasSize)
  }

  /**
   * Build a styled export card using the currently selected card style.
   * Delegates rendering to the card style's render() function.
   */
  async function buildStyledCard(): Promise<string> {
    const [boardPath, boardSeq] = await Promise.all([
      buildCardImage(),
      getBoardSequenceNumber(),
    ])

    const style = getCardStyle()
    const cardW = style.canvasWidth
    const cardH = style.canvasHeight

    const { canvas, ctx } = await getCanvas2D('polaroidCanvas', cardW, cardH)
    ctx.clearRect(0, 0, cardW, cardH)

    const storedBadgePref = safeGet<boolean>(STORAGE_KEYS.POLAROID_SHOW_BADGE)
    const shouldShowBadge = showBrandBadge !== undefined
      ? showBrandBadge.value
      : storedBadgePref !== false

    const opts: CardRenderData = {
      boardImagePath: boardPath,
      title: boardTitle.value || 'Binwak',
      watermark: `@${safeGet<string>(STORAGE_KEYS.NICKNAME) || 'binwak'}`,
      boardId: boardSeq ?? undefined,
      showBrandBadge: shouldShowBadge,
      cells: cells.value,
      colors: {
        bg: theme.value.canvasBg,
        cellBg: theme.value.canvasCellBg,
        textColor: theme.value.canvasTextColor,
        borderColor: theme.value.borderColor,
        accentColor: theme.value.ringColor,
      },
    }

    await style.render({ canvas, ctx, width: cardW, height: cardH }, opts)

    return exportCanvasToTempFile(canvas, cardW, cardH)
  }

  async function previewCard(): Promise<void> {
    await nextTick()
    try {
      uni.showLoading({ title: '生成卡片...' })
      const filePath = await buildStyledCard()
      uni.hideLoading()
      previewImagePath.value = filePath
    } catch (e) {
      uni.hideLoading()
      console.error('[bingo] previewCard error', e)
      uni.showToast({ title: '生成预览失败', icon: 'none' })
    }
  }

  function closePreview(): void {
    previewImagePath.value = ''
  }

  async function previewToSave(): Promise<void> {
    if (!previewImagePath.value) return
    const result = await saveImageToAlbum(previewImagePath.value)
    if (result.ok) {
      uni.showToast({ title: '已保存到相册', icon: 'success' })
      return
    }
    if (result.reason === 'cancelled') {
      return
    }
    if (result.reason === 'denied') {
      uni.showToast({ title: '请在设置中开启相册权限', icon: 'none' })
      return
    }
    uni.showToast({ title: '保存失败', icon: 'none' })
  }

  return {
    previewImagePath,
    previewCard,
    closePreview,
    previewToSave,
  }
}

// ── album helper ──

function saveImageToAlbum(filePath: string): Promise<SaveToAlbumResult> {
  return getPlatform().media.saveImageToAlbum(filePath)
}
