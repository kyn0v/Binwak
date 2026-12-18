import { describe, it, expect, beforeEach } from 'vitest'
import {
  MAX_IMG_OBJ_CACHE_SIZE,
  clearImgObjCache,
  getImgObjCacheSize,
  loadCanvasImage,
  roundRect,
  wrapText,
} from '../src/pages/index/cardStyles/helpers'
import {
  fitSingleLineText,
  hexToRgba,
  polaroidStyle,
} from '../src/pages/index/cardStyles/polaroid'
import { clampGrayRect } from '../src/pages/index/useCanvasExport'
import type {
  Canvas2DContextLike,
  CanvasImageLike,
  CanvasNodeLike,
} from '../src/pages/index/cardStyles/types'

// ── roundRect ──
//
// roundRect only issues path commands (no fill/stroke). We record the calls on a
// mock ctx and assert the geometry, including the radius clamp that makes the
// consolidated helper safe for every caller (radius never exceeds half the
// smaller side).

type Call = { fn: string; args: number[] }

function makeCtx() {
  const calls: Call[] = []
  const rec = (fn: string) => (...args: number[]) => { calls.push({ fn, args }) }
  return {
    calls,
    beginPath: rec('beginPath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    arcTo: rec('arcTo'),
    closePath: rec('closePath'),
  }
}

describe('roundRect', () => {
  it('emits a closed rounded-rect path with the expected corner radius', () => {
    const ctx = makeCtx()
    roundRect(ctx, 0, 0, 100, 80, 10)

    expect(ctx.calls.filter((c) => c.fn === 'beginPath')).toHaveLength(1)
    expect(ctx.calls.filter((c) => c.fn === 'closePath')).toHaveLength(1)
    expect(ctx.calls.filter((c) => c.fn === 'arcTo')).toHaveLength(4)
    const move = ctx.calls.find((c) => c.fn === 'moveTo')!
    expect(move.args).toEqual([10, 0])
    for (const c of ctx.calls.filter((c) => c.fn === 'arcTo')) {
      expect(c.args[c.args.length - 1]).toBe(10)
    }
  })

  it('clamps the radius to half the smaller side (prevents arc overflow)', () => {
    const ctx = makeCtx()
    roundRect(ctx, 0, 0, 100, 30, 50)

    const expected = Math.min(50, 100 / 2, 30 / 2) // 15
    const move = ctx.calls.find((c) => c.fn === 'moveTo')!
    expect(move.args).toEqual([expected, 0])
    for (const c of ctx.calls.filter((c) => c.fn === 'arcTo')) {
      expect(c.args[c.args.length - 1]).toBe(expected)
    }
  })

  it('does not clamp when the radius already fits', () => {
    const ctx = makeCtx()
    roundRect(ctx, 0, 0, 220, 220, 32)
    const move = ctx.calls.find((c) => c.fn === 'moveTo')!
    expect(move.args).toEqual([32, 0])
  })
})

// ── wrapText ──

function makeTextCtx(charWidth = 10) {
  return {
    measureText: (s: string) => ({ width: s.length * charWidth }),
  }
}

describe('wrapText', () => {
  it('keeps short text on a single line', () => {
    const ctx = makeTextCtx()
    expect(wrapText(ctx, 'abc', 100)).toEqual(['abc'])
  })

  it('wraps text onto multiple lines at the width boundary', () => {
    const ctx = makeTextCtx()
    expect(wrapText(ctx, 'abcdef', 30, 3)).toEqual(['abc', 'def'])
  })

  it('truncates the last line with an ellipsis when exceeding maxLines', () => {
    const ctx = makeTextCtx()
    const out = wrapText(ctx, 'abcdefgh', 20, 2)
    expect(out).toHaveLength(2)
    expect(out[0]).toBe('ab')
    expect(out[1].endsWith('…')).toBe(true)
    expect(ctx.measureText(out[1]).width).toBeLessThanOrEqual(20)
  })

  it('respects a custom maxLines', () => {
    const ctx = makeTextCtx()
    const out = wrapText(ctx, 'aaabbbcccddd', 30, 1)
    expect(out).toHaveLength(1)
    expect(out[0].endsWith('…')).toBe(true)
  })
})

// ── hexToRgba ──

describe('hexToRgba', () => {
  it('converts 6-digit #RRGGBB hex colors', () => {
    expect(hexToRgba('#3D2E1E', 0.25)).toBe('rgba(61,46,30,0.25)')
    expect(hexToRgba('ffffff', 0.5)).toBe('rgba(255,255,255,0.5)')
  })

  it('expands 3-digit #RGB hex colors cleanly', () => {
    expect(hexToRgba('#fff', 0.8)).toBe('rgba(255,255,255,0.8)')
    expect(hexToRgba('#09f', 1)).toBe('rgba(0,153,255,1)')
    expect(hexToRgba('abc', 0.4)).toBe('rgba(170,187,204,0.4)')
  })

  it('falls back gracefully for non-hex or malformed input without producing NaN', () => {
    for (const bad of ['', '#12', '#gggggg', 'rgb(1,2,3)', 'transparent', 'not-a-color']) {
      const result = hexToRgba(bad, 0.35)
      expect(result).toBe('rgba(34,34,34,0.35)')
      expect(result).not.toContain('NaN')
    }
  })

  it('clamps alpha to [0, 1] and handles non-finite alpha', () => {
    expect(hexToRgba('#000', -0.5)).toBe('rgba(0,0,0,0)')
    expect(hexToRgba('#000', 2)).toBe('rgba(0,0,0,1)')
    expect(hexToRgba('#000', Number.NaN)).toBe('rgba(0,0,0,1)')
  })
})

// ── fitSingleLineText ──

describe('fitSingleLineText', () => {
  it('keeps short text unchanged', () => {
    const ctx = makeTextCtx(10)
    expect(fitSingleLineText(ctx, 'Binwak', 100)).toBe('Binwak')
  })

  it('truncates long text with ellipsis within maxWidth', () => {
    const ctx = makeTextCtx(10)
    const fitted = fitSingleLineText(ctx, '超长城市漫步城市探索标题测试', 60)
    expect(fitted.endsWith('…')).toBe(true)
    expect(ctx.measureText(fitted).width).toBeLessThanOrEqual(60)
  })
})

// ── loadCanvasImage LRU cache cap ──

describe('loadCanvasImage LRU cache', () => {
  beforeEach(() => {
    clearImgObjCache()
  })

  function makeMockCanvas(): CanvasNodeLike {
    return {
      width: 100,
      height: 100,
      getContext: () => null,
      createImage(): CanvasImageLike {
        const img: CanvasImageLike = {
          width: 100,
          height: 100,
          onload: null,
          onerror: null,
          get src() {
            return this._src
          },
          set src(v: string) {
            this._src = v
            queueMicrotask(() => {
              this.onload?.()
            })
          },
          _src: '',
        } as CanvasImageLike & { _src: string }
        return img
      },
    }
  }

  it('caps _imgObjCache at MAX_IMG_OBJ_CACHE_SIZE (60) entries', async () => {
    const canvas = makeMockCanvas()
    for (let i = 0; i < MAX_IMG_OBJ_CACHE_SIZE + 15; i += 1) {
      await loadCanvasImage(canvas, `file:///img-${i}.png`)
    }
    expect(getImgObjCacheSize()).toBe(MAX_IMG_OBJ_CACHE_SIZE)
  })
})

// ── clampGrayRect ──

describe('clampGrayRect', () => {
  it('clamps negative and out-of-bounds rect coordinates into [0, max]', () => {
    expect(clampGrayRect({ gx: -10.4, gy: -5, gw: 50.2, gh: 20 }, 100, 100)).toEqual({
      x0: 0,
      y0: 0,
      x1: 40,
      y1: 15,
    })
    expect(clampGrayRect({ gx: 80.2, gy: 90.6, gw: 40, gh: 30 }, 100, 100)).toEqual({
      x0: 80,
      y0: 90,
      x1: 100,
      y1: 100,
    })
  })
})

// ── polaroidStyle render & brand badge toggle ──

function createRecordingCanvas(charWidth = 40) {
  const drawnTexts: Array<{ text: string; x: number; y: number }> = []
  const ctx: Canvas2DContextLike = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    arcTo() {},
    clip() {},
    fill() {},
    stroke() {},
    fillRect() {},
    clearRect() {},
    setLineDash() {},
    drawImage() {},
    fillText(text: string, x: number, y: number) {
      drawnTexts.push({ text, x, y })
    },
    measureText(text: string) {
      return { width: text.length * charWidth }
    },
    createLinearGradient() {
      return { addColorStop() {} }
    },
    createImageData(width: number, height: number) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) }
    },
    getImageData(sx: number, sy: number, sw: number, sh: number) {
      void sx
      void sy
      return { width: sw, height: sh, data: new Uint8ClampedArray(sw * sh * 4) }
    },
    putImageData() {},
  }

  const canvas: CanvasNodeLike = {
    width: polaroidStyle.canvasWidth,
    height: polaroidStyle.canvasHeight,
    getContext: () => ctx,
    createImage(): CanvasImageLike {
      const img: CanvasImageLike = {
        width: 1000,
        height: 1000,
        onload: null,
        onerror: null,
        get src() {
          return this._src
        },
        set src(v: string) {
          this._src = v
          queueMicrotask(() => {
            this.onload?.()
          })
        },
        _src: '',
      } as CanvasImageLike & { _src: string }
      return img
    },
  }

  return { canvas, ctx, drawnTexts }
}

describe('polaroidStyle.render', () => {
  beforeEach(() => {
    clearImgObjCache()
  })

  it('renders right-side Binwak brand stamp by default and truncates overly long titles', async () => {
    const { canvas, ctx, drawnTexts } = createRecordingCanvas(60)
    const longTitle = '这是一个非常非常非常非常非常非常非常非常非常长的城市漫步卡标题'

    await polaroidStyle.render(
      {
        canvas,
        ctx,
        width: polaroidStyle.canvasWidth,
        height: polaroidStyle.canvasHeight,
      },
      {
        boardImagePath: 'file:///board-1.png',
        title: longTitle,
        watermark: '@walker',
        colors: {
          bg: '#fff',
          cellBg: '#fff',
          textColor: '#222',
          borderColor: '#ccc',
          accentColor: '#f00',
        },
      },
    )

    const texts = drawnTexts.map((d) => d.text)
    expect(texts).toContain('Binwak')
    expect(texts).toContain('CITYWALK')

    const renderedTitle = drawnTexts[0]
    expect(renderedTitle.text.endsWith('…')).toBe(true)
    expect(ctx.measureText(renderedTitle.text).width).toBeLessThanOrEqual(
      polaroidStyle.canvasWidth - (80 + 10) * 2,
    )
  })

  it('omits right-side brand badge when showBrandBadge is false (clean pure export)', async () => {
    const { canvas, ctx, drawnTexts } = createRecordingCanvas(30)

    await polaroidStyle.render(
      {
        canvas,
        ctx,
        width: polaroidStyle.canvasWidth,
        height: polaroidStyle.canvasHeight,
      },
      {
        boardImagePath: 'file:///board-2.png',
        title: '周末漫步',
        watermark: '@walker',
        showBrandBadge: false,
        colors: {
          bg: '#EFE2C8',
          cellBg: '#FFFFFF',
          textColor: '#3D2E1E',
          borderColor: '#D0D0D0',
          accentColor: '#E85D75',
        },
      },
    )

    const texts = drawnTexts.map((d) => d.text)
    expect(texts).toContain('周末漫步')
    expect(texts).not.toContain('Binwak')
    expect(texts).not.toContain('CITYWALK')
    expect(texts).not.toContain('@walker')
  })
})
