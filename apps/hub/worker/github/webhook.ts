import { z } from 'zod'
import { GitHubAppConfigError } from './errors.ts'

// GitHub App webhook signature (D-09, D-48). GitHub signs the raw body with HMAC-SHA256 and the webhook secret and
// sends `X-Hub-Signature-256: sha256=<hex>`; nothing in a delivery is trusted before that check.

export const GITHUB_WEBHOOK_PATH = '/api/github/webhook'
/**
 * GitHub sends up to 25 MB, but HMAC alone costs about 3 ms of CPU per MiB (D-48). A push payload of a few thousand
 * changed files stays far below this; a larger one is refused (413) and the next push or the cron catches up.
 */
export const MAX_WEBHOOK_BYTES = 512 * 1024
/** At least 32 characters, like BETTER_AUTH_SECRET (`openssl rand -hex 32` gives 64). */
export const MIN_WEBHOOK_SECRET_LENGTH = 32

const WebhookEnvSchema = z.object({ GITHUB_WEBHOOK_SECRET: z.string().min(MIN_WEBHOOK_SECRET_LENGTH) })

/** Reads `GITHUB_WEBHOOK_SECRET`; the error names the variable, never its value. */
export function parseWebhookSecret(env: unknown): string {
  const parsed = WebhookEnvSchema.safeParse(env)
  if (!parsed.success) throw new GitHubAppConfigError('GitHub webhook is not configured: GITHUB_WEBHOOK_SECRET')
  return parsed.data.GITHUB_WEBHOOK_SECRET
}

// The imported key is reused by the isolate while the secret stays the same (a resolved key, never a promise).
let isolateKey: { secret: string; key: CryptoKey } | undefined

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (isolateKey?.secret !== secret) {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    isolateKey = { secret, key }
  }
  return isolateKey.key
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

/**
 * True when `header` is `sha256=<hex>` of HMAC-SHA256(secret, body). `crypto.subtle.verify` compares in constant time,
 * so the check leaks nothing about how much of a forged signature matched.
 */
export async function verifyWebhookSignature(
  secret: string,
  body: Uint8Array,
  header: string | undefined,
): Promise<boolean> {
  const hex = /^sha256=([0-9a-f]{64})$/i.exec(header ?? '')?.[1]
  if (!hex) return false
  return crypto.subtle.verify('HMAC', await hmacKey(secret), hexToBytes(hex), body as BufferSource)
}
