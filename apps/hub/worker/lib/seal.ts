import { base64UrlDecode, base64UrlEncode } from './base64url.ts'

// AES-256-GCM sealing for values the Worker keeps in D1 (kv_cache), so that reading the
// database alone does not reveal them (D-44). The key is derived with HKDF-SHA-256 from an
// existing Worker secret; each value is bound to its cache key through the GCM additional data.

const SEAL_VERSION = 'v1'
const HKDF_SALT = new TextEncoder().encode('docs-hub/kv-cache-seal/v1')
const IV_BYTES = 12
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Derives a non-extractable AES-GCM key. `info` separates keys for different purposes. */
export async function deriveSealKey(secret: BufferSource, info: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: encoder.encode(info) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** Encrypts `plaintext` as `v1.<iv>.<ciphertext>` (base64url), bound to `context`. */
export async function seal(key: CryptoKey, plaintext: string, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
    key,
    encoder.encode(plaintext),
  )
  return `${SEAL_VERSION}.${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(ciphertext))}`
}

/** Returns the plaintext, or null when the value is malformed, tampered with or sealed under another key/context. */
export async function unseal(key: CryptoKey, sealed: string, context: string): Promise<string | null> {
  const [version, ivPart, dataPart, ...rest] = sealed.split('.')
  if (version !== SEAL_VERSION || ivPart === undefined || dataPart === undefined || rest.length > 0) return null
  try {
    const iv = base64UrlDecode(ivPart)
    if (iv.length !== IV_BYTES) return null
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
      key,
      base64UrlDecode(dataPart),
    )
    return decoder.decode(plaintext)
  } catch {
    return null
  }
}
