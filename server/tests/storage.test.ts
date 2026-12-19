import { describe, expect, it } from 'vitest'
import {
  isPublicStorageKey,
  signLocalFileUrl,
  validateStorageKey,
  verifyLocalFileSignature,
} from '../src/services/storage'

describe('validateStorageKey', () => {
  it('accepts namespaced object keys', () => {
    expect(() => validateStorageKey('photos/u1/abc.jpg')).not.toThrow()
    expect(() => validateStorageKey('illustrations/u1/abc.jpg')).not.toThrow()
  })

  it('rejects traversal, absolute paths, and null bytes', () => {
    expect(() => validateStorageKey('../secret.jpg')).toThrow()
    expect(() => validateStorageKey('photos/u1/../../secret.jpg')).toThrow()
    expect(() => validateStorageKey('/etc/passwd')).toThrow()
    expect(() => validateStorageKey('photos/u1/a\0.jpg')).toThrow()
  })
})

describe('local signed URLs', () => {
  it('distinguishes public and private prefixes', () => {
    expect(isPublicStorageKey('illustrations/u1/art.png')).toBe(true)
    expect(isPublicStorageKey('templates/t1/cover.png')).toBe(true)
    expect(isPublicStorageKey('photos/u1/checkin.jpg')).toBe(false)
  })

  it('signs and verifies private keys and rejects tampered or expired tokens', () => {
    const key = 'photos/u7/sample.jpg'
    const url = signLocalFileUrl(key, 60)
    const parsed = new URL(url, 'http://localhost')
    const exp = parsed.searchParams.get('exp') || ''
    const sig = parsed.searchParams.get('sig') || ''

    expect(parsed.pathname).toBe('/api/upload/file')
    expect(parsed.searchParams.get('key')).toBe(key)
    expect(verifyLocalFileSignature(key, exp, sig)).toBe(true)
    expect(verifyLocalFileSignature('photos/u8/sample.jpg', exp, sig)).toBe(false)
    expect(verifyLocalFileSignature(key, exp, '0'.repeat(64))).toBe(false)
    expect(verifyLocalFileSignature(key, exp, sig, Number(exp) + 1)).toBe(false)
  })
})
