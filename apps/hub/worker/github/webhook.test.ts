import { describe, expect, it } from 'vitest'
import { GitHubAppConfigError } from './errors.ts'
import { MIN_WEBHOOK_SECRET_LENGTH, parseWebhookSecret, verifyWebhookSignature } from './webhook.ts'

const encode = (text: string) => new TextEncoder().encode(text)

// The example of GitHub's "Validating webhook deliveries" documentation.
const DOC_SECRET = "It's a Secret to Everybody"
const DOC_BODY = encode('Hello, World!')
const DOC_SIGNATURE = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17'

async function sign(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, body))
  return `sha256=${[...mac].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

describe('verifyWebhookSignature', () => {
  it("accepts GitHub's documented example", async () => {
    expect(await verifyWebhookSignature(DOC_SECRET, DOC_BODY, DOC_SIGNATURE)).toBe(true)
    expect(
      await verifyWebhookSignature(DOC_SECRET, DOC_BODY, DOC_SIGNATURE.toUpperCase().replace('SHA256', 'sha256')),
    ).toBe(true)
  })

  it.each([
    ['no header', undefined],
    ['an empty header', ''],
    ['the old SHA-1 header format', 'sha1=0123456789abcdef0123456789abcdef01234567'],
    ['no prefix', DOC_SIGNATURE.slice('sha256='.length)],
    ['a short digest', DOC_SIGNATURE.slice(0, -2)],
    ['a long digest', `${DOC_SIGNATURE}00`],
    ['non-hex characters', `${DOC_SIGNATURE.slice(0, -1)}g`],
    ['a flipped bit', `${DOC_SIGNATURE.slice(0, -1)}6`],
  ])('refuses %s', async (_case, header) => {
    expect(await verifyWebhookSignature(DOC_SECRET, DOC_BODY, header)).toBe(false)
  })

  it('refuses a body changed after signing and a signature made with another secret', async () => {
    expect(await verifyWebhookSignature(DOC_SECRET, encode('Hello, World?'), DOC_SIGNATURE)).toBe(false)
    expect(await verifyWebhookSignature('another secret', DOC_BODY, DOC_SIGNATURE)).toBe(false)
  })

  it('follows a secret change in the same isolate', async () => {
    const body = encode('{"ref":"refs/heads/main"}')
    const first = 'a'.repeat(32)
    const second = 'b'.repeat(32)
    expect(await verifyWebhookSignature(first, body, await sign(first, body))).toBe(true)
    expect(await verifyWebhookSignature(second, body, await sign(first, body))).toBe(false)
    expect(await verifyWebhookSignature(second, body, await sign(second, body))).toBe(true)
  })
})

describe('parseWebhookSecret', () => {
  it('reads a secret of at least 32 characters', () => {
    const secret = 'x'.repeat(MIN_WEBHOOK_SECRET_LENGTH)
    expect(parseWebhookSecret({ GITHUB_WEBHOOK_SECRET: secret })).toBe(secret)
  })

  it.each([undefined, '', 'short-but-secret-value'])('refuses %j and names only the variable', (value) => {
    const run = () => parseWebhookSecret({ GITHUB_WEBHOOK_SECRET: value })
    expect(run).toThrow(GitHubAppConfigError)
    expect(run).toThrow('GitHub webhook is not configured: GITHUB_WEBHOOK_SECRET')
  })
})
