/**
 * WeChat Mini Program (uni-app mp-weixin) platform adapter implementation.
 *
 * This is the sole boundary module permitted to invoke `uni.*` / `wx.*` APIs.
 */

import type {
  AuthAdapter,
  DownloadResult,
  HttpAdapter,
  HttpRequestOptions,
  HttpResponse,
  MediaAdapter,
  NetworkAdapter,
  PlatformAdapter,
  SaveToAlbumResult,
  ShareAdapter,
  StorageAdapter,
  TemplateSharePayload,
  UploadOptions,
} from '../types'

const WRITE_PHOTOS_ALBUM_SCOPE = 'scope.writePhotosAlbum'

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) {
    return err.message
  }
  if (typeof err === 'string' && err) {
    return err
  }
  if (typeof err === 'object' && err !== null) {
    if ('errMsg' in err && typeof err.errMsg === 'string' && err.errMsg) {
      return err.errMsg
    }
    if ('message' in err && typeof err.message === 'string' && err.message) {
      return err.message
    }
  }
  return fallback
}

function toError(err: unknown, fallback: string): Error {
  return err instanceof Error ? err : new Error(extractErrorMessage(err, fallback))
}

function normalizeHeaders(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null) {
    return {}
  }
  const normalized: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null) {
      continue
    }
    normalized[key.toLowerCase()] = Array.isArray(value) ? value.map(String).join(', ') : String(value)
  }
  return normalized
}

function parseUploadData<T>(raw: unknown): T {
  if (typeof raw !== 'string') {
    return raw as T
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return raw as T
  }
  try {
    return JSON.parse(trimmed) as T
  } catch {
    return raw as T
  }
}

function getFileSystemManagerSafe(): UniNamespace.FileSystemManager | undefined {
  try {
    return typeof uni.getFileSystemManager === 'function' ? uni.getFileSystemManager() : undefined
  } catch {
    return undefined
  }
}

function createStorageAdapter(): StorageAdapter {
  return {
    get<T = unknown>(key: string): T | undefined {
      try {
        const value: unknown = uni.getStorageSync(key)
        if (value === '' || value === null || value === undefined) {
          return undefined
        }
        return value as T
      } catch {
        return undefined
      }
    },

    set(key: string, value: unknown): boolean {
      try {
        uni.setStorageSync(key, value)
        return true
      } catch {
        return false
      }
    },

    remove(key: string): boolean {
      try {
        uni.removeStorageSync(key)
        return true
      } catch {
        return false
      }
    },

    keys(): string[] {
      try {
        const info = uni.getStorageInfoSync()
        return Array.isArray(info?.keys) ? [...info.keys] : []
      } catch {
        return []
      }
    },
  }
}

function createHttpAdapter(): HttpAdapter {
  return {
    request<T = unknown>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
      return new Promise<HttpResponse<T>>((resolve, reject) => {
        try {
          const requestOptions: UniNamespace.RequestOptions = {
            url: options.url,
            // @dcloudio/types omits 'PATCH' from RequestOptions['method'] even though runtime supports it.
            method: (options.method ?? 'GET') as UniNamespace.RequestOptions['method'],
            header: options.headers,
            timeout: options.timeoutMs,
            success: (res) => {
              resolve({
                statusCode: res.statusCode,
                data: res.data as T,
                headers: normalizeHeaders(res.header),
              })
            },
            fail: (err) => {
              reject(toError(err, `Request failed: ${options.url}`))
            },
          }
          if (options.data !== undefined) {
            requestOptions.data = options.data as UniNamespace.RequestOptions['data']
          }
          uni.request(requestOptions)
        } catch (err) {
          reject(toError(err, `Request failed: ${options.url}`))
        }
      })
    },

    upload<T = unknown>(options: UploadOptions): Promise<HttpResponse<T>> {
      return new Promise<HttpResponse<T>>((resolve, reject) => {
        try {
          uni.uploadFile({
            url: options.url,
            filePath: options.filePath,
            name: options.name,
            formData: options.formData,
            header: options.headers,
            timeout: options.timeoutMs,
            success: (res) => {
              const rawHeader = 'header' in res ? (res as { header?: unknown }).header : undefined
              resolve({
                statusCode: res.statusCode,
                data: parseUploadData<T>(res.data),
                headers: normalizeHeaders(rawHeader),
              })
            },
            fail: (err) => {
              reject(toError(err, `Upload failed: ${options.url}`))
            },
          })
        } catch (err) {
          reject(toError(err, `Upload failed: ${options.url}`))
        }
      })
    },

    download(url: string, headers?: Record<string, string>): Promise<DownloadResult> {
      return new Promise<DownloadResult>((resolve, reject) => {
        try {
          uni.downloadFile({
            url,
            header: headers,
            success: (res) => {
              resolve({
                tempFilePath: res.tempFilePath,
                statusCode: res.statusCode,
              })
            },
            fail: (err) => {
              reject(toError(err, `Download failed: ${url}`))
            },
          })
        } catch (err) {
          reject(toError(err, `Download failed: ${url}`))
        }
      })
    },
  }
}

function createAuthAdapter(): AuthAdapter {
  return {
    loginCode(): Promise<string> {
      return new Promise<string>((resolve, reject) => {
        try {
          uni.login({
            provider: 'weixin',
            success: (res) => {
              if (typeof res?.code === 'string' && res.code.length > 0) {
                resolve(res.code)
                return
              }
              reject(new Error('WeChat login did not return a code'))
            },
            fail: (err) => {
              reject(toError(err, 'WeChat login failed'))
            },
          })
        } catch (err) {
          reject(toError(err, 'WeChat login failed'))
        }
      })
    },
  }
}

type SettingLookupResult =
  | { ok: true; authSetting: UniNamespace.AuthSetting }
  | { ok: false; message: string }

function getSettingSafe(): Promise<SettingLookupResult> {
  return new Promise<SettingLookupResult>((resolve) => {
    try {
      uni.getSetting({
        success: (res) => {
          resolve({
            ok: true,
            authSetting: res?.authSetting ?? {},
          })
        },
        fail: (err) => {
          resolve({
            ok: false,
            message: extractErrorMessage(err, '获取相册权限状态失败'),
          })
        },
      })
    } catch (err) {
      resolve({
        ok: false,
        message: extractErrorMessage(err, '获取相册权限状态失败'),
      })
    }
  })
}

function authorizeAlbum(): Promise<{ ok: true } | { ok: false; message: string }> {
  return new Promise((resolve) => {
    try {
      uni.authorize({
        scope: WRITE_PHOTOS_ALBUM_SCOPE,
        success: () => resolve({ ok: true }),
        fail: (err) => resolve({ ok: false, message: extractErrorMessage(err, '未获得相册写入权限') }),
      })
    } catch (err) {
      resolve({ ok: false, message: extractErrorMessage(err, '未获得相册写入权限') })
    }
  })
}

function promptOpenSettings(): Promise<SaveToAlbumResult> {
  return new Promise<SaveToAlbumResult>((resolve) => {
    try {
      uni.showModal({
        title: '需要相册权限',
        content: '请在设置中开启「保存到相册」权限后再试',
        confirmText: '去设置',
        cancelText: '取消',
        success: (modalRes) => {
          if (!modalRes?.confirm) {
            resolve({ ok: false, reason: 'cancelled' })
            return
          }
          try {
            uni.openSetting({
              success: (settingRes) => {
                if (settingRes?.authSetting?.[WRITE_PHOTOS_ALBUM_SCOPE] === true) {
                  resolve({ ok: true })
                } else {
                  resolve({ ok: false, reason: 'denied', message: '未开启相册写入权限' })
                }
              },
              fail: (err) => {
                resolve({
                  ok: false,
                  reason: 'error',
                  message: extractErrorMessage(err, '打开权限设置失败'),
                })
              },
            })
          } catch (err) {
            resolve({
              ok: false,
              reason: 'error',
              message: extractErrorMessage(err, '打开权限设置失败'),
            })
          }
        },
        fail: (err) => {
          resolve({
            ok: false,
            reason: 'error',
            message: extractErrorMessage(err, '弹窗提示失败'),
          })
        },
      })
    } catch (err) {
      resolve({
        ok: false,
        reason: 'error',
        message: extractErrorMessage(err, '弹窗提示失败'),
      })
    }
  })
}

function savePhotoFileToAlbum(filePath: string): Promise<SaveToAlbumResult> {
  return new Promise<SaveToAlbumResult>((resolve) => {
    try {
      uni.saveImageToPhotosAlbum({
        filePath,
        success: () => resolve({ ok: true }),
        fail: (err) => {
          const message = extractErrorMessage(err, '保存到相册失败')
          const lower = message.toLowerCase()
          if (lower.includes('cancel')) {
            resolve({ ok: false, reason: 'cancelled', message })
            return
          }
          if (lower.includes('auth deny') || lower.includes('auth denied') || lower.includes('authorize')) {
            resolve({ ok: false, reason: 'denied', message })
            return
          }
          resolve({ ok: false, reason: 'error', message })
        },
      })
    } catch (err) {
      resolve({
        ok: false,
        reason: 'error',
        message: extractErrorMessage(err, '保存到相册失败'),
      })
    }
  })
}

function tryRemoveWith(invoke: (callbacks: { success: () => void; fail: () => void }) => void): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      invoke({
        success: () => resolve(true),
        fail: () => resolve(false),
      })
    } catch {
      resolve(false)
    }
  })
}

function createMediaAdapter(): MediaAdapter {
  return {
    persistFile(tempFilePath: string): Promise<string> {
      if (!tempFilePath) {
        return Promise.reject(new Error('Invalid tempFilePath'))
      }

      const fs = getFileSystemManagerSafe()
      if (fs && typeof fs.saveFile === 'function') {
        return new Promise<string>((resolve, reject) => {
          try {
            fs.saveFile({
              tempFilePath,
              success: (res) => {
                if (typeof res?.savedFilePath === 'string' && res.savedFilePath.length > 0) {
                  resolve(res.savedFilePath)
                  return
                }
                reject(new Error('Persisted file path is invalid'))
              },
              fail: (err) => {
                reject(toError(err, 'Failed to persist file'))
              },
            })
          } catch (err) {
            reject(toError(err, 'Failed to persist file'))
          }
        })
      }

      if (typeof uni.saveFile === 'function') {
        return new Promise<string>((resolve, reject) => {
          try {
            uni.saveFile({
              tempFilePath,
              success: (res) => {
                if (typeof res?.savedFilePath === 'string' && res.savedFilePath.length > 0) {
                  resolve(res.savedFilePath)
                  return
                }
                reject(new Error('Persisted file path is invalid'))
              },
              fail: (err) => {
                reject(toError(err, 'Failed to persist file'))
              },
            })
          } catch (err) {
            reject(toError(err, 'Failed to persist file'))
          }
        })
      }

      return Promise.resolve(tempFilePath)
    },

    async removeFile(filePath: string): Promise<boolean> {
      if (!filePath) {
        return false
      }

      const fs = getFileSystemManagerSafe()
      if (fs && typeof fs.removeSavedFile === 'function') {
        const removed = await tryRemoveWith(({ success, fail }) => {
          fs.removeSavedFile({ filePath, success, fail })
        })
        if (removed) {
          return true
        }
      }

      if (fs && typeof fs.unlink === 'function') {
        const unlinked = await tryRemoveWith(({ success, fail }) => {
          fs.unlink({ filePath, success, fail })
        })
        if (unlinked) {
          return true
        }
      }

      if (!fs && typeof uni.removeSavedFile === 'function') {
        return tryRemoveWith(({ success, fail }) => {
          uni.removeSavedFile({ filePath, success, fail })
        })
      }

      return false
    },

    fileExists(filePath: string): Promise<boolean> {
      if (!filePath) {
        return Promise.resolve(false)
      }

      const fs = getFileSystemManagerSafe()
      if (!fs || typeof fs.access !== 'function') {
        return Promise.resolve(false)
      }

      return new Promise<boolean>((resolve) => {
        try {
          fs.access({
            path: filePath,
            success: () => resolve(true),
            fail: () => resolve(false),
          })
        } catch {
          resolve(false)
        }
      })
    },

    async saveImageToAlbum(filePath: string): Promise<SaveToAlbumResult> {
      const setting = await getSettingSafe()
      if (!setting.ok) {
        return { ok: false, reason: 'error', message: setting.message }
      }

      const albumPermission = setting.authSetting[WRITE_PHOTOS_ALBUM_SCOPE]
      if (albumPermission === undefined) {
        const authResult = await authorizeAlbum()
        if (!authResult.ok) {
          return { ok: false, reason: 'denied', message: authResult.message }
        }
      } else if (albumPermission === false) {
        const settingsResult = await promptOpenSettings()
        if (!settingsResult.ok) {
          return settingsResult
        }
      }

      return savePhotoFileToAlbum(filePath)
    },
  }
}

function createShareAdapter(): ShareAdapter {
  return {
    buildTemplateSharePayload({ templateId, title, shareToken, imageUrl }) {
      const tokenQuery = shareToken ? `&shareToken=${encodeURIComponent(shareToken)}` : ''
      const payload: TemplateSharePayload = {
        title: `一起玩「${title}」城市漫步 Bingo`,
        path: `/pages/index/index?shareTemplateId=${templateId}${tokenQuery}`,
      }
      if (imageUrl !== undefined) {
        payload.imageUrl = imageUrl
      }
      return payload
    },
  }
}

function createNetworkAdapter(): NetworkAdapter {
  return {
    isOnline(): Promise<boolean> {
      return new Promise<boolean>((resolve) => {
        try {
          uni.getNetworkType({
            success: (res) => {
              resolve(res?.networkType !== 'none')
            },
            fail: () => {
              resolve(true)
            },
          })
        } catch {
          resolve(true)
        }
      })
    },

    onStatusChange(listener: (online: boolean) => void): () => void {
      const handler = (res: UniNamespace.OnNetworkStatusChangeSuccess) => {
        listener(Boolean(res?.isConnected))
      }
      uni.onNetworkStatusChange?.(handler)

      let unsubscribed = false
      return () => {
        if (unsubscribed) {
          return
        }
        unsubscribed = true
        uni.offNetworkStatusChange?.(handler)
      }
    },
  }
}

export function createMpWeixinPlatform(): PlatformAdapter {
  return {
    name: 'mp-weixin',
    storage: createStorageAdapter(),
    http: createHttpAdapter(),
    auth: createAuthAdapter(),
    media: createMediaAdapter(),
    share: createShareAdapter(),
    network: createNetworkAdapter(),
  }
}
