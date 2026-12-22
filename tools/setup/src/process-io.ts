import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import { Writable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import { type Io, REPO_ROOT, SetupError, UsageError, type WranglerResult } from './io.ts'

// The Io of the real command: this process's terminal, the network, and the wrangler of this repo.

const WRANGLER_TIMEOUT_MINUTES = 3
/** After a hidden answer, what else arrives this soon is the rest of a paste: it must not reach the shell. */
const PASTE_GRACE_MS = 200

type Input = NodeJS.ReadableStream & { isTTY?: boolean }

export function createPrompter(input: Input, output: { write(text: string): unknown }) {
  // One reader for the whole run: a second one would miss the lines the first has already taken from the pipe.
  let piped: AsyncIterator<string> | undefined

  async function askTerminal(question: string, hidden: boolean): Promise<string | null> {
    let muted = false
    const echo = new Writable({
      write(chunk, _encoding, done) {
        if (!muted) output.write(String(chunk))
        done()
      },
    })
    // historySize 0: otherwise the arrow key would bring a hidden answer back in a later question.
    const reader: Interface = createInterface({ input, output: echo, terminal: true, historySize: 0 })
    try {
      return await new Promise((resolve) => {
        reader.once('line', resolve)
        reader.once('close', () => resolve(null))
        reader.setPrompt(question)
        reader.prompt()
        muted = hidden
      })
    } finally {
      // Still muted and still reading: later lines of a paste are taken here and dropped, unseen.
      if (hidden) await new Promise((resolve) => setTimeout(resolve, PASTE_GRACE_MS))
      muted = false
      reader.close()
      if (hidden) output.write('\n')
    }
  }

  return {
    async ask(question: string): Promise<string | null> {
      if (input.isTTY) return askTerminal(question, false)
      output.write(question)
      piped ??= createInterface({ input })[Symbol.asyncIterator]()
      const line = await piped.next()
      output.write('\n')
      return line.done ? null : line.value
    },
    async askHidden(question: string): Promise<string | null> {
      // Without a real terminal (an old Git Bash window, for example) the window itself would show the secret.
      if (!input.isTTY) {
        throw new UsageError(
          'Cửa sổ này không ẩn được chữ khi gõ secret. Hãy chạy lệnh trong Terminal của VS Code hoặc Windows Terminal.',
        )
      }
      return askTerminal(question, true)
    },
  }
}

/**
 * Runs the wrangler script at `file` with this Node: no shell, so no quoting and no .cmd shim on Windows. It must be the
 * program itself, not a launcher that starts it: stopping a launcher on Windows leaves the program running.
 */
export function spawnWrangler(file: string, processEnv: Io['env']): Io['wrangler'] {
  return (args, stdin = '') => {
    // wrangler signs in with `wrangler login`. A Pages token given for the Fail closed check would replace that login
    // and could not write the Worker's secrets.
    const { GITHUB_APP_CLIENT_SECRET: _, CLOUDFLARE_API_TOKEN: __, ...env } = processEnv
    const child = spawn(process.execPath, ['--no-warnings', file, ...args], {
      // No Wrangler config here: every command names its Worker or project itself.
      cwd: REPO_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: WRANGLER_TIMEOUT_MINUTES * 60_000,
      // wrangler keeps a debug log on disk; with sanitizing on it leaves request bodies out.
      env: {
        ...env,
        WRANGLER_LOG_SANITIZE: 'true',
        WRANGLER_SEND_METRICS: 'false',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
      },
    })
    const result: WranglerResult = { code: null, stdout: '', stderr: '' }
    for (const name of ['stdout', 'stderr'] as const) {
      child[name].setEncoding('utf8').on('data', (chunk: string) => {
        result[name] += chunk
      })
    }
    // A wrangler that stops early closes its stdin; the exit code tells the story.
    child.stdin.on('error', () => {})
    child.stdin.end(stdin)
    return new Promise((resolve, reject) => {
      child.once('error', () =>
        reject(new SetupError('Không chạy được wrangler. Chạy "npm ci" ở gốc repo rồi thử lại.')),
      )
      child.once('close', (code) => {
        const [stdout, stderr] = [result.stdout, result.stderr].map(stripVTControlCharacters)
        const stopped = `\nwrangler bị dừng giữa chừng (tối đa ${WRANGLER_TIMEOUT_MINUTES} phút mỗi lệnh), không rõ đã làm xong chưa.`
        resolve({ code, stdout: stdout ?? '', stderr: `${stderr ?? ''}${code === null ? stopped : ''}` })
      })
    })
  }
}

export function processIo(): Io {
  const wrangler = path.join(
    path.dirname(createRequire(import.meta.url).resolve('wrangler/package.json')),
    // What bin/wrangler.js starts.
    'wrangler-dist/cli.js',
  )
  return {
    env: process.env,
    isTerminal: process.stdin.isTTY === true,
    write: (text) => process.stdout.write(text),
    ...createPrompter(process.stdin, process.stdout),
    fetch: (url, init) => fetch(url, init),
    wrangler: spawnWrangler(wrangler, process.env),
  }
}
