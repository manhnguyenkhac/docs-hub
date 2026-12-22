import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  API_TOKEN_PATTERN,
  equalBytes,
  fromBase64Url,
  generateApiToken,
  generatePassword,
  generateShareToken,
  hashPassword,
  hmacSha256,
  SHARE_TOKEN_PATTERN,
  safeReturnPath,
  sha256Hex,
  signGrant,
  toBase64Url,
  toHex,
  verifyGrant,
  verifyHmacSha256,
  verifyPassword,
} from './gate.ts'

const SECRET = 'test-only-grant-secret-0123456789abcdef'
const PEPPER = 'test-only-pepper-0123456789abcdefghijkl'
const NOW = 1_800_000_000_000
const encode = (value: unknown) => toBase64Url(new TextEncoder().encode(JSON.stringify(value)))

/** A token signed with the right secret but any header and claims. */
async function forge(header: unknown, claims: unknown, secret = SECRET): Promise<string> {
  const data = `${encode(header)}.${encode(claims)}`
  return `${data}.${toBase64Url(await hmacSha256(secret, data))}`
}

describe('encoding', () => {
  it('round-trips base64url and refuses padding, other alphabets and non-canonical bits', () => {
    const bytes = Uint8Array.from([0, 255, 62, 63, 1])
    expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes)
    for (const text of ['AA==', 'a+b/', 'a', 'AB', 'ạ']) expect(fromBase64Url(text)).toBeNull()
  })

  it('hashes like the published SHA-256 test vector', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('compares bytes by value', () => {
    expect(equalBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 2))).toBe(true)
    expect(equalBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 3))).toBe(false)
    expect(equalBytes(Uint8Array.of(1, 2), Uint8Array.of(1))).toBe(false)
  })
})

describe('HMAC', () => {
  it('gives the same signature as node:crypto and verifies only the signed text', async () => {
    const signature = await hmacSha256(SECRET, 'dữ liệu')
    expect(toHex(signature)).toBe(createHmac('sha256', SECRET).update('dữ liệu').digest('hex'))
    expect(await verifyHmacSha256(SECRET, 'dữ liệu', signature)).toBe(true)
    expect(await verifyHmacSha256(SECRET, 'du lieu', signature)).toBe(false)
    expect(await verifyHmacSha256(`${SECRET}x`, 'dữ liệu', signature)).toBe(false)
  })

  it('refuses a missing or short secret instead of signing with it', async () => {
    await expect(hmacSha256('', 'data')).rejects.toThrow(TypeError)
    await expect(hmacSha256('short', 'data')).rejects.toThrow(TypeError)
  })
})

describe('owner grant', () => {
  it('is accepted for its page within 60 seconds, with a new id each time', async () => {
    const token = await signGrant(SECRET, 'cai-dat', NOW)
    const grant = await verifyGrant(SECRET, token, 'cai-dat', NOW + 59_000)
    expect(grant).toEqual({
      jti: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      issuedAt: NOW / 1000,
      expiresAt: NOW + 60_000,
    })
    const other = await verifyGrant(SECRET, await signGrant(SECRET, 'cai-dat', NOW), 'cai-dat', NOW)
    expect(other?.jti).not.toBe(grant?.jti)
  })

  it('is refused for another page, after 60 seconds, with another secret or when changed', async () => {
    const token = await signGrant(SECRET, 'cai-dat', NOW)
    expect(await verifyGrant(SECRET, token, 'so-tay', NOW)).toBeNull()
    expect(await verifyGrant(SECRET, token, 'cai-dat', NOW + 60_000)).toBeNull()
    expect(await verifyGrant(`${SECRET}x`, token, 'cai-dat', NOW)).toBeNull()
    const [header, , mac] = token.split('.')
    const claims = { iss: 'docs-hub', aud: 'so-tay', iat: NOW / 1000, exp: NOW / 1000 + 60, jti: 'a'.repeat(22) }
    expect(await verifyGrant(SECRET, `${header}.${encode(claims)}.${mac}`, 'so-tay', NOW)).toBeNull()
    for (const bad of ['', 'a.b', `${token}.x`, `${token}a`, 'x'.repeat(2000)]) {
      expect(await verifyGrant(SECRET, bad, 'cai-dat', NOW)).toBeNull()
    }
  })

  it('is refused with another algorithm, a longer life, a future start or missing claims, even when signed', async () => {
    const header = { alg: 'HS256', typ: 'JWT' }
    const iat = NOW / 1000
    const claims = { iss: 'docs-hub', aud: 'cai-dat', iat, exp: iat + 60, jti: 'a'.repeat(22) }
    expect(await verifyGrant(SECRET, await forge(header, claims), 'cai-dat', NOW)).not.toBeNull()
    expect(await verifyGrant(SECRET, await forge({ alg: 'none' }, claims), 'cai-dat', NOW)).toBeNull()
    for (const change of [
      { exp: iat + 3600 },
      { iat: iat + 30, exp: iat + 90 },
      { iss: 'other' },
      { jti: 'short' },
      { exp: undefined },
      { aud: ['cai-dat'] },
    ]) {
      expect(await verifyGrant(SECRET, await forge(header, { ...claims, ...change }), 'cai-dat', NOW)).toBeNull()
    }
    expect(await verifyGrant(SECRET, await forge(header, null), 'cai-dat', NOW)).toBeNull()
  })
})

describe('page passwords', () => {
  it('generates 12 characters from the easy-to-read alphabet', () => {
    const passwords = Array.from({ length: 50 }, generatePassword)
    for (const password of passwords) {
      expect(password).toMatch(/^[a-km-np-z2-9]{4}-[a-km-np-z2-9]{4}-[a-km-np-z2-9]{4}$/)
    }
    expect(new Set(passwords).size).toBe(50)
  })

  it('verifies the password, whatever Unicode form it was typed in, and nothing else', async () => {
    const record = await hashPassword('mật khẩu của trang', PEPPER)
    expect(record.hash).toMatch(/^pbkdf2-sha256\$10000\$[A-Za-z0-9_-]{43}$/)
    expect(await verifyPassword('mật khẩu của trang'.normalize('NFD'), PEPPER, record)).toBe(true)
    expect(await verifyPassword('mat khau cua trang', PEPPER, record)).toBe(false)
    expect(await verifyPassword('', PEPPER, record)).toBe(false)
    expect(await verifyPassword('mật khẩu của trang', `${PEPPER}x`, record)).toBe(false)
    const other = await hashPassword('mật khẩu của trang', PEPPER)
    expect(other.hash).not.toBe(record.hash)
  })

  it('never matches a malformed record', async () => {
    const { hash, salt } = await hashPassword('abcdefgh-1234', PEPPER)
    for (const record of [
      { hash: '', salt },
      { hash, salt: '' },
      { hash: hash.replace('10000', '0'), salt },
      { hash: hash.replace('10000', '999999'), salt },
      { hash: hash.replace('pbkdf2-sha256', 'plain'), salt },
      { hash: `${hash}$x`, salt },
    ]) {
      expect(await verifyPassword('abcdefgh-1234', PEPPER, record)).toBe(false)
    }
  })
})

it('generates share and API tokens in their documented shape', () => {
  expect(generateShareToken()).toMatch(SHARE_TOKEN_PATTERN)
  expect(generateApiToken()).toMatch(API_TOKEN_PATTERN)
  expect(generateShareToken()).not.toBe(generateShareToken())
})

describe('safeReturnPath', () => {
  it.each([
    ['/', '/'],
    ['/huong-dan/cai-dat.html', '/huong-dan/cai-dat.html'],
    ['/tệp có dấu', '/t%E1%BB%87p%20c%C3%B3%20d%E1%BA%A5u'],
    ['/a?k=secret#x', '/a'],
    ['/a/../b', '/b'],
  ])('keeps the pathname of %j', (value, expected) => {
    expect(safeReturnPath(value)).toBe(expected)
  })

  it.each([
    null,
    undefined,
    '',
    'a',
    'https://evil.example/',
    '//evil.example/',
    '/\\evil.example/',
    '/\t/evil.example',
    '/..//evil.example',
    '/.//evil.example',
    '/__hub/login',
    '/__HUB/grant',
    '/a/../__hub',
    `/${'a'.repeat(600)}`,
  ])('answers / for %j', (value) => {
    expect(safeReturnPath(value)).toBe('/')
  })
})
