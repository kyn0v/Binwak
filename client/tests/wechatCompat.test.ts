import { describe, expect, it } from 'vitest'
import {
  REWARD_MIN_SDK_VERSION,
  compareVersion,
  supportsRewardComponent,
} from '@/utils/wechatCompat'

describe('wechatCompat', () => {
  it('compares dotted version strings numerically', () => {
    expect(compareVersion('3.17.5', '3.17.5')).toBe(0)
    expect(compareVersion('3.17.4', '3.17.5')).toBe(-1)
    expect(compareVersion('3.17.6', '3.17.5')).toBe(1)
    expect(compareVersion('3.17.10', '3.17.5')).toBe(1)
    expect(compareVersion('3.18.0', '3.17.5')).toBe(1)
    expect(compareVersion('4.0.0', '3.17.5')).toBe(1)
    expect(compareVersion('2.32.3', '3.17.5')).toBe(-1)
  })

  it('gates <reward /> strictly at base library >= 3.17.5', () => {
    expect(REWARD_MIN_SDK_VERSION).toBe('3.17.5')
    expect(supportsRewardComponent({ sdkVersion: '3.17.4' })).toBe(false)
    expect(supportsRewardComponent({ sdkVersion: '3.17.5' })).toBe(true)
    expect(supportsRewardComponent({ sdkVersion: '3.18.1' })).toBe(true)
    expect(supportsRewardComponent({ sdkVersion: '3.17.4', canIUse: () => true })).toBe(false)
  })

  it('falls back to canIUse when SDKVersion is unavailable', () => {
    expect(supportsRewardComponent({ canIUse: (s) => s === 'reward' })).toBe(true)
    expect(supportsRewardComponent({ canIUse: () => false })).toBe(false)
    expect(supportsRewardComponent({})).toBe(false)
  })
})
