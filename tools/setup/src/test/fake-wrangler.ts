import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { SetupError, type WranglerResult } from '../io.ts'

// Stands in for wrangler 4.171: the few commands the setup uses, with wrangler's own wording, on a state object instead
// of Cloudflare. Most tests call it as a function; run as a script it is the executable process.test.ts starts, with
// its state in the file FAKE_WRANGLER_STATE.

type Secrets = Record<string, string>

export interface WranglerState {
  /** null: the Worker does not exist yet. */
  worker: Secrets | null
  projects: Record<string, { domains: string; production: Secrets; preview: Secrets }>
  calls: { args: string[]; stdin: string; env: string }[]
  /** The bulk command that fails, e.g. `pages secret bulk preview`. */
  failing?: string
  /** `written`: the values arrived but the answer was lost. `crash`: wrangler did not start. */
  failure?: 'written' | 'crash'
  loggedOut?: boolean
  oddOutput?: boolean
}

const done = (stdout: string): WranglerResult => ({ code: 0, stdout: `${stdout}\n`, stderr: '' })
const failed = (message: string): WranglerResult => ({ code: 1, stdout: '', stderr: `✘ [ERROR] ${message}\n` })
const list = (names: string[]) => names.map((name) => `  - ${name}: \u001b[3mValue Encrypted\u001b[23m`)

export function fakeWrangler(state: WranglerState, args: string[], stdin: string, env = ''): WranglerResult {
  state.calls.push({ args, stdin, env })
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      env: { type: 'string' },
      'project-name': { type: 'string' },
      json: { type: 'boolean' },
    },
  })
  const command = positionals.join(' ')
  const project = values['project-name'] ?? ''

  const bulk = (target: Secrets): WranglerResult => {
    const failing = state.failing === [command, values.env].filter(Boolean).join(' ')
    if (failing && state.failure === 'crash') throw new SetupError('Không chạy được wrangler.')
    if (!failing || state.failure === 'written') Object.assign(target, JSON.parse(stdin))
    // Worse than the real one: an error that quotes everything it was given.
    if (failing) return failed(`API failed: ${stdin}`)
    return done('Finished processing secrets file')
  }

  if (state.loggedOut) return failed("In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN")
  switch (command) {
    case 'pages project list':
      return done(
        JSON.stringify(
          Object.entries(state.projects).map(([name, { domains }]) => ({
            'Project Name': name,
            'Project Domains': domains,
          })),
          null,
          2,
        ),
      )
    case 'pages secret list':
    case 'pages secret bulk': {
      // The real one uses production only when --env is left out.
      const environment = values.env === 'preview' ? 'preview' : 'production'
      const secrets = state.projects[project]?.[environment]
      if (!secrets) return failed(`Project "${project}" does not exist.`)
      if (command === 'pages secret bulk') return bulk(secrets)
      if (state.oddOutput) return done('Something new')
      const title = `The "\u001b[34m${environment}\u001b[39m" environment of your Pages project "\u001b[34m${project}\u001b[39m" has access to the following secrets:`
      return done([title, ...list(Object.keys(secrets))].join('\n'))
    }
    case 'secret list':
      if (!state.worker) return failed(`Worker "${values.name}" not found.\n\nIf this is a new Worker, run ...`)
      return done(JSON.stringify(Object.keys(state.worker).map((name) => ({ name, type: 'secret_text' }))))
    case 'secret bulk': {
      const worker = state.worker ?? {}
      const result = bulk(worker)
      if (Object.keys(worker).length > 0) state.worker = worker
      return result
    }
    default:
      return failed(`Unknown command: ${command}`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.env.FAKE_WRANGLER_STATE ?? ''
  const state: WranglerState = JSON.parse(readFileSync(file, 'utf8'))
  const env = Object.entries(process.env)
    .map((entry) => entry.join('='))
    .join('\n')
  const { code, stdout, stderr } = fakeWrangler(state, process.argv.slice(2), readFileSync(0, 'utf8'), env)
  writeFileSync(file, JSON.stringify(state))
  process.stdout.write(stdout)
  process.stderr.write(stderr)
  process.exitCode = code ?? 1
}
