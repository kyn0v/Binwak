/**
 * Platform-agnostic adapter contracts for Binwak client core.
 *
 * Strictly forbids any runtime-specific globals or imports so that
 * stores, API services, and domain logic remain portable across
 * WeChat Mini Program, iOS/App Store, and Node test environments.
 */

export interface StorageAdapter {
  get<T = unknown>(key: string): T | undefined
  set(key: string, value: unknown): boolean
  remove(key: string): boolean
  keys(): string[]
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface HttpRequestOptions {
  url: string
  method?: HttpMethod
  data?: unknown
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface HttpResponse<T = unknown> {
  statusCode: number
  data: T
  headers: Record<string, string>
}

export interface UploadOptions {
  url: string
  filePath: string
  name: string
  formData?: Record<string, string>
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface DownloadResult {
  tempFilePath: string
  statusCode: number
}

export interface HttpAdapter {
  request<T = unknown>(options: HttpRequestOptions): Promise<HttpResponse<T>>
  upload<T = unknown>(options: UploadOptions): Promise<HttpResponse<T>>
  download(url: string, headers?: Record<string, string>): Promise<DownloadResult>
}

export interface AuthAdapter {
  loginCode(): Promise<string>
}

export type SaveToAlbumResult =
  | { ok: true }
  | { ok: false; reason: 'denied' | 'cancelled' | 'error'; message?: string }

export interface MediaAdapter {
  persistFile(tempFilePath: string): Promise<string>
  removeFile(filePath: string): Promise<boolean>
  fileExists(filePath: string): Promise<boolean>
  saveImageToAlbum(filePath: string): Promise<SaveToAlbumResult>
}

export interface TemplateShareParams {
  templateId: number
  title: string
  shareToken?: string
  imageUrl?: string
}

export interface TemplateSharePayload {
  title: string
  path: string
  imageUrl?: string
}

export interface ShareAdapter {
  buildTemplateSharePayload(params: TemplateShareParams): TemplateSharePayload
}

export interface NetworkAdapter {
  isOnline(): Promise<boolean>
  onStatusChange(listener: (online: boolean) => void): () => void
}

export interface PlatformAdapter {
  readonly name: string
  readonly storage: StorageAdapter
  readonly http: HttpAdapter
  readonly auth: AuthAdapter
  readonly media: MediaAdapter
  readonly share: ShareAdapter
  readonly network: NetworkAdapter
}
