/**
 * Platform-agnostic media upload API service.
 */

import type { UploadIllustrationResponse, UploadResponse } from '../../../../shared/types'
import { uploadMedia } from './client'

export function uploadCellPhoto(
  filePath: string,
  boardId: number,
  position: number,
): Promise<UploadResponse> {
  return uploadMedia<UploadResponse>('/api/upload', filePath, 'image', {
    boardId: String(boardId),
    position: String(position),
  })
}

export function uploadCellIllustration(filePath: string): Promise<UploadIllustrationResponse> {
  return uploadMedia<UploadIllustrationResponse>('/api/upload/illustration', filePath, 'image')
}
