export type {
  AuthAdapter,
  DownloadResult,
  HttpAdapter,
  HttpMethod,
  HttpRequestOptions,
  HttpResponse,
  MediaAdapter,
  NetworkAdapter,
  PlatformAdapter,
  SaveToAlbumResult,
  ShareAdapter,
  StorageAdapter,
  TemplateShareParams,
  TemplateSharePayload,
  UploadOptions,
} from './types'

import { createMpWeixinPlatform } from './mp-weixin'
import type { PlatformAdapter } from './types'

let activePlatform: PlatformAdapter | null = null

export function getPlatform(): PlatformAdapter {
  if (activePlatform === null) {
    activePlatform = createMpWeixinPlatform()
  }
  return activePlatform
}

export function setPlatform(adapter: PlatformAdapter): void {
  activePlatform = adapter
}

export function resetPlatform(): void {
  activePlatform = null
}
