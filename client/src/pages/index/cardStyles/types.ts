/**
 * Card style system types.
 * Each card style defines how the share/export image is rendered on canvas.
 */

export interface CanvasImageLike {
  src: string
  width: number
  height: number
  onload: (() => void) | null
  onerror: ((err: unknown) => void) | null
}

export interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void
}

export interface CanvasImageDataLike {
  readonly width: number
  readonly height: number
  readonly data: Uint8ClampedArray
}

export interface CanvasTextMetricsLike {
  readonly width: number
}

export interface Canvas2DContextLike {
  fillStyle: string | CanvasGradientLike
  strokeStyle: string | CanvasGradientLike
  lineWidth: number
  font: string
  textAlign: CanvasTextAlign
  textBaseline: CanvasTextBaseline
  globalAlpha: number
  globalCompositeOperation: GlobalCompositeOperation
  shadowColor: string
  shadowBlur: number
  shadowOffsetX: number
  shadowOffsetY: number
  save(): void
  restore(): void
  beginPath(): void
  closePath(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void
  clip(): void
  fill(): void
  stroke(): void
  fillRect(x: number, y: number, w: number, h: number): void
  clearRect(x: number, y: number, w: number, h: number): void
  setLineDash(segments: number[]): void
  drawImage(
    image: CanvasImageLike,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void
  fillText(text: string, x: number, y: number, maxWidth?: number): void
  measureText(text: string): CanvasTextMetricsLike
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike
  createImageData(width: number, height: number): CanvasImageDataLike
  getImageData(sx: number, sy: number, sw: number, sh: number): CanvasImageDataLike
  putImageData(imageData: CanvasImageDataLike, dx: number, dy: number): void
}

export interface CanvasNodeLike {
  width: number
  height: number
  createImage(): CanvasImageLike
  getContext(contextId: '2d'): Canvas2DContextLike | null
}

/** Minimal cell shape compatible with both V1 and V2 board cells */
export interface CellLike {
  id?: number
  position?: number
  title: string
  imagePath?: string
  localPath?: string
  completed: boolean
  illustrationPath?: string
  illustrationUrl?: string
  note?: string
  locationName?: string
}

/** Rendering context passed to every card style renderer */
export interface CardRenderContext {
  /** The 2D canvas element (for createImage, etc.) */
  canvas: CanvasNodeLike
  /** The 2D rendering context */
  ctx: Canvas2DContextLike
  /** Canvas pixel width */
  width: number
  /** Canvas pixel height */
  height: number
}

/** Options / data passed to the card style render function */
export interface CardRenderData {
  /** Temp file path of the board grid image (transparent background) */
  boardImagePath: string
  /** Board title text */
  title: string
  /** Watermark text */
  watermark: string
  /** Board ID for display (user's Nth board) */
  boardId?: number
  /** Whether to draw the subtle right-side Polaroid brand badge (default: true) */
  showBrandBadge?: boolean
  /** Optional cell details for renderers that use cell metadata */
  cells?: readonly CellLike[]
  /** Theme colors from current color theme */
  colors: {
    bg: string
    cellBg: string
    textColor: string
    borderColor: string
    accentColor: string
  }
}

/** Backwards-compatible alias for CardRenderData */
export type CardRenderOptions = CardRenderData

/** A card style definition */
export interface CardStyleDefinition {
  /** Unique identifier */
  id: string
  /** Display name (Chinese) */
  name: string
  /** Icon/emoji for picker */
  icon: string
  /** Short description */
  description: string
  /** Canvas dimensions */
  canvasWidth: number
  canvasHeight: number
  /** Render the card onto the canvas */
  render: (rctx: CardRenderContext, opts: CardRenderData) => Promise<void>
}
