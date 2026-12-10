import { beforeAll, describe, expect, it } from 'vitest'
import { base64UrlDecode, base64UrlEncode } from '../lib/base64url.ts'
import { generateTestAppKey, type TestAppKey, verifyRs256Jwt } from '../test/fake-github-api.ts'
import { createAppJwt, importAppPrivateKey } from './app-jwt.ts'
import { GitHubAppConfigError } from './errors.ts'

const NOW = 1_700_000_000_123
const NOW_S = 1_700_000_000

let keyA: TestAppKey
let keyB: TestAppKey

beforeAll(async () => {
  keyA = await generateTestAppKey()
  keyB = await generateTestAppKey()
})

function pemBody(pem: string) {
  return pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '')
}

describe('importAppPrivateKey', () => {
  it('imports a PKCS#8 PEM as a non-extractable RS256 signing key', async () => {
    const key = await importAppPrivateKey(keyA.privateKeyPem)
    expect(key.extractable).toBe(false)
    expect(key.usages).toEqual(['sign'])
    expect(key.algorithm.name).toBe('RSASSA-PKCS1-v1_5')
    expect(key.type).toBe('private')
  })

  it('accepts CRLF, surrounding spaces and literal \\n sequences', async () => {
    const crlf = `  ${keyA.privateKeyPem.replaceAll('\n', '\r\n')}  `
    const escaped = keyA.privateKeyPem.trim().replaceAll('\n', '\\n')
    for (const pem of [crlf, escaped]) {
      const key = await importAppPrivateKey(pem)
      const jwt = await createAppJwt('1', key, NOW)
      await expect(verifyRs256Jwt(jwt, keyA.publicKey)).resolves.toBeTruthy()
    }
  })

  it('rejects a PKCS#1 key with the openssl hint and without echoing key material', async () => {
    const body = pemBody(keyA.privateKeyPem)
    const pkcs1 = `-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`
    const error = await importAppPrivateKey(pkcs1).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GitHubAppConfigError)
    expect((error as Error).message).toContain('openssl pkcs8 -topk8 -nocrypt')
    expect((error as Error).message).not.toContain(body.slice(0, 16))
  })

  it('rejects text that is not a PEM private key', async () => {
    const body = pemBody(keyA.privateKeyPem)
    const inputs = [
      '',
      'not a key',
      body,
      `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----`,
      '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----',
      '-----BEGIN PRIVATE KEY-----\n!!!!\n-----END PRIVATE KEY-----',
    ]
    for (const pem of inputs) {
      const error = await importAppPrivateKey(pem).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(GitHubAppConfigError)
      expect((error as Error).message).not.toContain(body.slice(0, 16))
    }
  })
})

describe('createAppJwt', () => {
  it('creates header.payload.signature in base64url without padding, with header exactly {alg: RS256, typ: JWT}', async () => {
    const jwt = await createAppJwt('12345', await importAppPrivateKey(keyA.privateKeyPem), NOW)
    const parts = jwt.split('.')
    expect(parts).toHaveLength(3)
    for (const part of parts) expect(part).toMatch(/^[A-Za-z0-9_-]+$/)
    const header: unknown = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0] ?? '')))
    expect(header).toStrictEqual({ alg: 'RS256', typ: 'JWT' })
  })

  it('sets iat to now - 60 s, exp to now + 540 s and iss to the App ID string', async () => {
    const jwt = await createAppJwt('12345', await importAppPrivateKey(keyA.privateKeyPem), NOW)
    const { payload } = await verifyRs256Jwt(jwt, keyA.publicKey)
    expect(payload).toStrictEqual({ iat: NOW_S - 60, exp: NOW_S + 540, iss: '12345' })
    expect(Number(payload.exp) - Number(payload.iat)).toBe(600)
  })

  it('the signature verifies with the matching public key', async () => {
    const jwt = await createAppJwt('7', await importAppPrivateKey(keyA.privateKeyPem), NOW)
    const { header } = await verifyRs256Jwt(jwt, keyA.publicKey)
    expect(header.alg).toBe('RS256')
  })

  it('verification fails with another key pair', async () => {
    const jwt = await createAppJwt('7', await importAppPrivateKey(keyA.privateKeyPem), NOW)
    await expect(verifyRs256Jwt(jwt, keyB.publicKey)).rejects.toThrow('does not verify')
  })

  it('verification fails when the payload is altered', async () => {
    const jwt = await createAppJwt('7', await importAppPrivateKey(keyA.privateKeyPem), NOW)
    const [header, , signature] = jwt.split('.')
    const forged = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ iat: 0, exp: 9e9, iss: '7' })))
    await expect(verifyRs256Jwt(`${header}.${forged}.${signature}`, keyA.publicKey)).rejects.toThrow('does not verify')
  })

  it('is deterministic for the same key and time', async () => {
    const key = await importAppPrivateKey(keyA.privateKeyPem)
    expect(await createAppJwt('7', key, NOW)).toBe(await createAppJwt('7', key, NOW + 500))
  })
})
