import { generateKeyPairSync, webcrypto } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { expect, vi } from 'vitest'
import { run } from '../cli.ts'
import { ACCOUNT, APP_ID, FakeApis, fetchFrom, HUB, PROJECT } from './fake-apis.ts'
import { fakeWrangler, type WranglerState } from './fake-wrangler.ts'

type Secrets = Record<string, string>

// A whole run is a dozen HTTP requests and signatures, which takes seconds while the machine is busy.
vi.setConfig({ testTimeout: 30_000 })

// One key per test file: generating RSA keys is slow. PKCS#1 is the form GitHub hands out.
const pair = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'der' },
})

export class Harness {
  readonly dir = mkdtempSync(path.join(tmpdir(), 'docs-hub-setup-'))
  readonly keyFile = path.join(this.dir, 'app.pem')
  apis!: FakeApis
  wrangler: WranglerState = {
    worker: null,
    projects: { [PROJECT]: { domains: `${PROJECT}.pages.dev`, production: {}, preview: {} } },
    calls: [],
  }
  /** Everything printed in this test, questions included. */
  printed = ''

  async start(): Promise<this> {
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
    const key = await webcrypto.subtle.importKey('spki', pair.publicKey, algorithm, false, ['verify'])
    this.apis = await new FakeApis(key as CryptoKey).start()
    writeFileSync(this.keyFile, pair.privateKey)
    return this
  }

  async stop(): Promise<void> {
    await this.apis.stop()
    rmSync(this.dir, { recursive: true, force: true })
  }

  get pages(): { production: Secrets; preview: Secrets } {
    return this.wrangler.projects[PROJECT] ?? { production: {}, preview: {} }
  }

  appOptions(): string[] {
    return ['--hub', HUB, '--app-id', APP_ID, '--key', this.keyFile]
  }

  /**
   * Runs one command; `answers` go to its questions in order, and the input ends after the last one. By default it runs
   * at a terminal with the Cloudflare token in the environment, so the token is not one of the questions.
   */
  async run(
    argv: string[],
    answers: string[] = [],
    {
      env = { CLOUDFLARE_API_TOKEN: this.apis.cloudflareToken },
      isTerminal = true,
    }: { env?: Record<string, string>; isTerminal?: boolean } = {},
  ): Promise<{ code: number; output: string }> {
    const left = [...answers]
    let output = ''
    const ask = async (question: string) => {
      output += question
      return left.shift() ?? null
    }
    const code = await run(argv, {
      env,
      isTerminal,
      write: (text) => {
        output += text
      },
      ask,
      askHidden: ask,
      fetch: fetchFrom(this.apis.origin),
      wrangler: async (args, stdin = '') => {
        const { code, stdout, stderr } = fakeWrangler(this.wrangler, args, stdin)
        return { code, stdout: stripVTControlCharacters(stdout), stderr: stripVTControlCharacters(stderr) }
      },
    })
    this.printed += output
    return { code, output }
  }

  /** `secrets` with the answers of a normal run: read, paste the client secret, write. */
  runSecrets(answers = ['y', this.apis.state.clientSecret, 'y']) {
    return this.run(['secrets', ...this.appOptions(), '--pages', PROJECT, '--account', ACCOUNT], answers)
  }

  /** Every secret value this test has seen anywhere. */
  secretValues(): string[] {
    const { worker, calls } = this.wrangler
    const sent = calls.map((call): Secrets => JSON.parse(call.stdin || '{}'))
    const stored = [worker ?? {}, this.pages.production, this.pages.preview, ...sent]
      .flatMap((values) => Object.entries(values))
      .filter(([name]) => /SECRET|PEPPER|PRIVATE_KEY/.test(name))
      .map(([, value]) => value)
    const keyLines = [pair.privateKey, ...stored]
      .flatMap((value) => value.split('\n'))
      .filter((line) => line.length > 16 && !line.startsWith('-----'))
    const { hook, clientSecret } = this.apis.state
    const { credentials, cloudflareToken } = this.apis
    const all = [...stored, ...keyLines, clientSecret, hook?.secret ?? '', cloudflareToken, ...credentials]
    return [...new Set(all)].filter((value) => value !== '')
  }

  /** No secret in what was printed, in wrangler's arguments or in its environment. */
  expectNoLeak(printed = this.printed): void {
    const shown = [printed, ...this.wrangler.calls.flatMap((call) => [call.args.join(' '), call.env])].join('\n')
    for (const value of this.secretValues()) {
      expect(shown.includes(value), `a secret of ${value.length} characters is visible`).toBe(false)
    }
  }
}
