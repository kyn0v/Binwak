/**
 * WeChat Mini Program base-library compatibility helpers.
 */

export const REWARD_MIN_SDK_VERSION = '3.17.5'

export function compareVersion(v1: string, v2: string): number {
  const parts1 = v1.trim().split('.').map((p) => Number.parseInt(p, 10) || 0)
  const parts2 = v2.trim().split('.').map((p) => Number.parseInt(p, 10) || 0)
  const len = Math.max(parts1.length, parts2.length)

  for (let i = 0; i < len; i++) {
    const num1 = parts1[i] ?? 0
    const num2 = parts2[i] ?? 0
    if (num1 > num2) return 1
    if (num1 < num2) return -1
  }
  return 0
}

export interface RewardCompatRuntime {
  sdkVersion?: string
  canIUse?: (schema: string) => boolean
}

function readDefaultRuntime(): RewardCompatRuntime {
  if (typeof uni === 'undefined') return {}

  let sdkVersion: string | undefined
  try {
    const appBaseInfo = (uni as { getAppBaseInfo?: () => { SDKVersion?: string } }).getAppBaseInfo?.()
    if (typeof appBaseInfo?.SDKVersion === 'string' && appBaseInfo.SDKVersion.trim()) {
      sdkVersion = appBaseInfo.SDKVersion.trim()
    }
  } catch {
    // Fallback to getSystemInfoSync below.
  }

  if (!sdkVersion) {
    try {
      const sysInfo = uni.getSystemInfoSync?.() as { SDKVersion?: string } | undefined
      if (typeof sysInfo?.SDKVersion === 'string' && sysInfo.SDKVersion.trim()) {
        sdkVersion = sysInfo.SDKVersion.trim()
      }
    } catch {
      // Ignore unavailable system info.
    }
  }

  const canIUse = typeof uni.canIUse === 'function' ? (schema: string) => uni.canIUse(schema) : undefined
  return { sdkVersion, canIUse }
}

/**
 * WeChat `<reward />` ("喜欢开发者") is supported starting from base library 3.17.5.
 */
export function supportsRewardComponent(runtime?: RewardCompatRuntime): boolean {
  const env = runtime ?? readDefaultRuntime()

  if (env.sdkVersion) {
    return compareVersion(env.sdkVersion, REWARD_MIN_SDK_VERSION) >= 0
  }

  if (typeof env.canIUse === 'function') {
    try {
      return Boolean(env.canIUse('reward'))
    } catch {
      return false
    }
  }

  return false
}
