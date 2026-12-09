// Test and measurement helpers only: never imported by worker/index.ts.
// Key pairs are generated at runtime; no key material is committed.

import { base64Encode, base64UrlDecode } from '../lib/base64url.ts'

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const
const decoder = new TextDecoder()
const encoder = new TextEncoder()

export interface TestAppKey {
  privateKeyPem: string
  publicKey: CryptoKey
}

/** A fresh RSA-2048 key pair; the private key is returned as a PKCS#8 PEM. */
export async function generateTestAppKey(): Promise<TestAppKey> {
  const pair = (await crypto.subtle.generateKey(
    { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const der = (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer
  const body = base64Encode(new Uint8Array(der)).replace(/.{1,64}/g, '$&\n')
  return { privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${body}-----END PRIVATE KEY-----\n`, publicKey: pair.publicKey }
}

function decodeJson(part: string): Record<string, unknown> {
  const value: unknown = JSON.parse(decoder.decode(base64UrlDecode(part)))
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('JWT part is not an object')
  return value as Record<string, unknown>
}

/** Verifies an RS256 JWT and returns its decoded header and payload; throws when it is invalid. */
export async function verifyRs256Jwt(
  jwt: string,
  publicKey: CryptoKey,
): Promise<{ header: Record<string, unknown>; payload: Record<string, unknown> }> {
  const parts = jwt.split('.')
  if (parts.length !== 3) throw new Error('JWT must have three parts')
  const [headerPart = '', payloadPart = '', signaturePart = ''] = parts
  const header = decodeJson(headerPart)
  if (header.alg !== 'RS256') throw new Error('JWT alg is not RS256')
  const ok = await crypto.subtle.verify(
    RS256.name,
    publicKey,
    base64UrlDecode(signaturePart),
    encoder.encode(`${headerPart}.${payloadPart}`),
  )
  if (!ok) throw new Error('JWT signature does not verify')
  return { header, payload: decodeJson(payloadPart) }
}
