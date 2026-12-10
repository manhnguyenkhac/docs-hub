import { describe, expect, it } from 'vitest'
import { deriveSealKey, seal, unseal } from './seal.ts'

const secretA = new TextEncoder().encode('secret-a-for-tests-only')
const secretB = new TextEncoder().encode('secret-b-for-tests-only')

describe('seal / unseal', () => {
  it('round-trips a value and never contains the plaintext', async () => {
    const key = await deriveSealKey(secretA, 'purpose')
    const sealed = await seal(key, 'ghs_plaintext_value', 'cache-key')
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/)
    expect(sealed).not.toContain('ghs_plaintext_value')
    expect(await unseal(key, sealed, 'cache-key')).toBe('ghs_plaintext_value')
  })

  it('uses a fresh IV for every value', async () => {
    const key = await deriveSealKey(secretA, 'purpose')
    expect(await seal(key, 'same', 'ctx')).not.toBe(await seal(key, 'same', 'ctx'))
  })

  it('derives the same key from the same secret and info', async () => {
    const sealed = await seal(await deriveSealKey(secretA, 'purpose'), 'value', 'ctx')
    expect(await unseal(await deriveSealKey(secretA, 'purpose'), sealed, 'ctx')).toBe('value')
  })

  it('returns null for another secret, another info or another context', async () => {
    const sealed = await seal(await deriveSealKey(secretA, 'purpose'), 'value', 'ctx')
    expect(await unseal(await deriveSealKey(secretB, 'purpose'), sealed, 'ctx')).toBeNull()
    expect(await unseal(await deriveSealKey(secretA, 'other'), sealed, 'ctx')).toBeNull()
    expect(await unseal(await deriveSealKey(secretA, 'purpose'), sealed, 'other-ctx')).toBeNull()
  })

  it('returns null for tampered or malformed values', async () => {
    const key = await deriveSealKey(secretA, 'purpose')
    const sealed = await seal(key, 'value', 'ctx')
    const last = sealed.at(-1) === 'A' ? 'B' : 'A'
    for (const bad of [
      `${sealed.slice(0, -1)}${last}`,
      sealed.replace('v1.', 'v2.'),
      `${sealed}.extra`,
      'v1.short.AAAA',
      'v1.!!!.???',
      '{"token":"plain"}',
      '',
    ]) {
      expect(await unseal(key, bad, 'ctx')).toBeNull()
    }
  })
})
