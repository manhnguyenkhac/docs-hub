import { base64Decode, base64UrlEncode } from '../lib/base64url.ts'
import { GitHubAppConfigError } from './errors.ts'

// GitHub App JWTs signed with WebCrypto RS256 (no JWT library, D-14 / D-44).

const PKCS1_HINT =
  'GITHUB_APP_PRIVATE_KEY is a PKCS#1 key; convert it to PKCS#8: openssl pkcs8 -topk8 -nocrypt -in <downloaded>.pem -out <app>.pkcs8.pem'
const PKCS8_PEM = /^-----BEGIN PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----$/
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const

/** JWT lifetime: iat is backdated 60 s for clock drift; exp - iat = 600 s, GitHub's maximum. */
export const APP_JWT_BACKDATE_S = 60
export const APP_JWT_TTL_S = 540

const encoder = new TextEncoder()

/**
 * Turns the GITHUB_APP_PRIVATE_KEY secret into PKCS#8 DER bytes. Accepts literal `\n`
 * sequences (the .dev.vars form), CRLF and surrounding whitespace. Rejects PKCS#1.
 */
export function decodeAppPrivateKeyPem(pem: string): Uint8Array<ArrayBuffer> {
  const text = pem.replaceAll('\\n', '\n').trim()
  if (text.includes('BEGIN RSA PRIVATE KEY')) throw new GitHubAppConfigError(PKCS1_HINT)
  const match = PKCS8_PEM.exec(text)
  if (!match?.[1]) throw new GitHubAppConfigError('GITHUB_APP_PRIVATE_KEY is not a PKCS#8 PEM private key')
  try {
    const der = base64Decode(match[1].replace(/\s+/g, ''))
    if (der.length === 0) throw new Error('empty')
    return der
  } catch {
    throw new GitHubAppConfigError('GITHUB_APP_PRIVATE_KEY is not valid base64')
  }
}

/** Imports the App private key as a non-extractable RS256 signing key. */
export async function importAppPrivateKey(pem: string): Promise<CryptoKey> {
  const der = decodeAppPrivateKeyPem(pem)
  try {
    return await crypto.subtle.importKey('pkcs8', der, RS256, false, ['sign'])
  } catch {
    throw new GitHubAppConfigError('GITHUB_APP_PRIVATE_KEY could not be imported as an RSA PKCS#8 key')
  }
}

/** Signs the app JWT used to call `/app/*` endpoints. */
export async function createAppJwt(appId: string, key: CryptoKey, nowMs: number): Promise<string> {
  const seconds = Math.floor(nowMs / 1000)
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))
  const payload = base64UrlEncode(
    encoder.encode(JSON.stringify({ iat: seconds - APP_JWT_BACKDATE_S, exp: seconds + APP_JWT_TTL_S, iss: appId })),
  )
  const signingInput = `${header}.${payload}`
  const signature = await crypto.subtle.sign(RS256.name, key, encoder.encode(signingInput))
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`
}
