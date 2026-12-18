import { CROP_CANVAS_SIZE, UPLOAD_IMAGE_FILE_TYPE, UPLOAD_IMAGE_QUALITY, IMAGE_SIZE_TYPE } from '@/config/image'
import type { Canvas2DContextLike, CanvasNodeLike } from './cardStyles/types'

const CROP_CANVAS_ID = 'cropCanvas'

interface WxCropImageOptions {
  src: string
  cropScale: string
  success: (res: { tempFilePath: string }) => void
  fail: (err: unknown) => void
}

interface WxGlobalLike {
  cropImage?: (options: WxCropImageOptions) => void
}

interface SelectorNodeEntry {
  node?: CanvasNodeLike
}

interface CanvasExportOptions {
  canvasId: string
  canvas: CanvasNodeLike
  destWidth: number
  destHeight: number
  fileType?: 'jpg' | 'png'
  quality?: number
  success: (res: { tempFilePath: string }) => void
  fail: (err: unknown) => void
}

async function chooseSquareImage(): Promise<string> {
  const result = await new Promise<UniApp.ChooseImageSuccessCallbackResult>((resolve, reject) => {
    uni.chooseImage({
      count: 1,
      sizeType: [...IMAGE_SIZE_TYPE],
      sourceType: ['album', 'camera'],
      success: resolve,
      fail: reject,
    })
  })

  return result.tempFilePaths[0]
}

/**
 * Interactive crop: uses WeChat's native wx.cropImage (base library 2.26.0+)
 * Provides zoom + drag + 1:1 crop frame so the user picks the area.
 * Falls back to automatic centered crop when unavailable.
 */
async function cropImageInteractive(src: string): Promise<string> {
  const wxApi = (globalThis as { wx?: WxGlobalLike }).wx
  const cropImage = wxApi?.cropImage
  if (typeof cropImage === 'function') {
    return new Promise<string>((resolve, reject) => {
      cropImage({
        src,
        cropScale: '1:1',
        success: (res) => resolve(res.tempFilePath),
        fail: (err) => reject(err),
      })
    })
  }
  return cropImageToSquare(src)
}

/** Auto-center crop to a square (canvas-based, no user interaction) */
async function cropImageToSquare(path: string): Promise<string> {
  const info = await getImageInfo(path)
  const side = Math.min(info.width, info.height)
  const sx = Math.floor((info.width - side) / 2)
  const sy = Math.floor((info.height - side) / 2)

  const { canvas, ctx } = await getCropCanvas2D()

  const img = canvas.createImage()
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = (err) => reject(err)
    img.src = info.path
  })

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, CROP_CANVAS_SIZE, CROP_CANVAS_SIZE)
  ctx.drawImage(img, sx, sy, side, side, 0, 0, CROP_CANVAS_SIZE, CROP_CANVAS_SIZE)

  return exportCanvasToTempFile(canvas)
}

async function compressImageForUpload(path: string): Promise<string> {
  const info = await getImageInfo(path)
  const { canvas, ctx } = await getCropCanvas2D()

  const img = canvas.createImage()
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = (err) => reject(err)
    img.src = info.path
  })

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, CROP_CANVAS_SIZE, CROP_CANVAS_SIZE)
  ctx.drawImage(img, 0, 0, info.width, info.height, 0, 0, CROP_CANVAS_SIZE, CROP_CANVAS_SIZE)

  return exportCanvasToTempFile(canvas, {
    fileType: UPLOAD_IMAGE_FILE_TYPE,
    quality: UPLOAD_IMAGE_QUALITY,
  })
}

async function prepareImageForUpload(path: string): Promise<string> {
  const croppedPath = await cropImageInteractive(path)
  return compressImageForUpload(croppedPath)
}

function exportCanvasToTempFile(
  canvas: CanvasNodeLike,
  options?: {
    fileType?: 'jpg' | 'png'
    quality?: number
  },
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const exportFn = uni.canvasToTempFilePath as unknown as (opts: CanvasExportOptions) => void
    exportFn({
      canvasId: CROP_CANVAS_ID,
      canvas,
      destWidth: CROP_CANVAS_SIZE,
      destHeight: CROP_CANVAS_SIZE,
      fileType: options?.fileType,
      quality: options?.quality,
      success: (res) => resolve(res.tempFilePath),
      fail: reject,
    })
  })
}

function getCropCanvas2D(): Promise<{ canvas: CanvasNodeLike; ctx: Canvas2DContextLike }> {
  return new Promise((resolve, reject) => {
    const query = uni.createSelectorQuery()
    query
      .select(`#${CROP_CANVAS_ID}`)
      .fields({ node: true, size: true }, () => {})
      .exec((res: unknown) => {
        const entries = Array.isArray(res) ? (res as SelectorNodeEntry[]) : []
        const canvas = entries[0]?.node
        if (!canvas) {
          reject(new Error('cropCanvas not found'))
          return
        }
        canvas.width = CROP_CANVAS_SIZE
        canvas.height = CROP_CANVAS_SIZE
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('cropCanvas 2D context unavailable'))
          return
        }
        resolve({ canvas, ctx })
      })
  })
}

async function persistImageLocally(tempPath: string): Promise<string> {
  try {
    const fs = uni.getFileSystemManager()
    const savedFilePath = await new Promise<string>((resolve, reject) => {
      fs.saveFile({
        tempFilePath: tempPath,
        success: (res) =>
          res.savedFilePath
            ? resolve(res.savedFilePath)
            : reject(new Error('照片保存路径无效')),
        fail: reject,
      })
    })
    return savedFilePath
  } catch {
    throw new Error('照片未能保存到本地，请释放空间后重试')
  }
}

function getImageInfo(path: string): Promise<UniNamespace.GetImageInfoSuccessData> {
  return new Promise<UniNamespace.GetImageInfoSuccessData>((resolve, reject) => {
    uni.getImageInfo({
      src: path,
      success: resolve,
      fail: reject,
    })
  })
}

const cropToSquare = cropImageToSquare
const saveImage = persistImageLocally

export {
  chooseSquareImage,
  cropImageInteractive,
  cropImageToSquare,
  cropToSquare,
  compressImageForUpload,
  prepareImageForUpload,
  persistImageLocally,
  saveImage,
  getImageInfo,
}
