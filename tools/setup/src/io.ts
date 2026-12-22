import path from 'node:path'

// What the commands share, and everything they touch outside their own process (Io) so tests can replace it. The real
// one is in process-io.ts.

export interface WranglerResult {
  code: number | null
  stdout: string
  stderr: string
}

export interface Io {
  env: Record<string, string | undefined>
  /** Whether answers come from a person at a terminal, not from a pipe or a script. */
  isTerminal: boolean
  write(text: string): void
  /** The answer without its line break, or null when the input ended (Ctrl+C, Ctrl+D). */
  ask(question: string): Promise<string | null>
  /** The same without showing what is typed. */
  askHidden(question: string): Promise<string | null>
  fetch(url: string, init?: RequestInit): Promise<Response>
  /** Runs wrangler. Secrets go to `stdin` only: an argument would be visible in the process list. */
  wrangler(args: string[], stdin?: string): Promise<WranglerResult>
}

/** A refusal or failure the owner can act on; `message` is Vietnamese and never carries a secret. */
export class SetupError extends Error {
  override name = 'SetupError'
}

/** The command itself is wrong (exit code 2): nothing was tried. */
export class UsageError extends SetupError {
  override name = 'UsageError'
}

/** Takes every secret value out of a text before it is shown. */
export class Redactor {
  readonly #values = new Set<string>()

  add(secret: string): void {
    // wrangler receives JSON, where a key's line breaks are escaped; one line of a key is still part of a key.
    const lines = secret.split(/\r?\n/).filter((line) => line.length >= 16 && !line.startsWith('-----'))
    for (const value of [secret, JSON.stringify(secret).slice(1, -1), ...lines]) {
      if (value.trim() !== '') this.#values.add(value)
    }
  }

  hide(text: string): string {
    const longestFirst = [...this.#values].sort((a, b) => b.length - a.length)
    return longestFirst.reduce((shown, value) => shown.replaceAll(value, '[đã ẩn]'), text)
  }
}

export interface Context {
  io: Io
  secrets: Redactor
  say(text?: string): void
}

/** False unless the answer is an explicit yes. */
export async function confirm({ io }: Pick<Context, 'io'>, question: string): Promise<boolean> {
  const answer = await io.ask(`${question} Gõ "y" rồi Enter để tiếp tục: `)
  return /^(?:y|yes|c|co|có)$/i.test(answer?.trim() ?? '')
}

export const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
