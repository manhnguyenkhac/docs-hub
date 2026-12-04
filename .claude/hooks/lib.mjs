// Shared helpers for docs-hub Claude Code hooks (Node, no dependencies; runs on Windows and POSIX).
import { execFileSync } from 'node:child_process'
import path from 'node:path'

/** Reads the hook event JSON from stdin. */
export async function readInput() {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  try {
    return JSON.parse(raw || '{}')
  } catch {
    return {}
  }
}

export function projectDir(input) {
  return path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd())
}

/** Windows paths arrive with backslashes (even under Git Bash): normalise to forward slashes. */
export function toPosix(p) {
  return String(p ?? '').replaceAll('\\', '/')
}

/** Path relative to the project with forward slashes, or null when outside the project. */
export function relativeToProject(input, filePath) {
  if (!filePath) return null
  const rel = toPosix(path.relative(projectDir(input), path.resolve(projectDir(input), filePath)))
  return rel.startsWith('../') || rel === '..' || path.isAbsolute(rel) ? null : rel
}

/** Runs a command in the project and returns { ok, output } (stdout + stderr, never throws). */
export function run(input, file, args, { timeoutMs = 120_000 } = {}) {
  try {
    const out = execFileSync(file, args, {
      cwd: projectDir(input),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
      windowsHide: true,
      shell: process.platform === 'win32' && /^(npm|npx)$/.test(file),
    })
    return { ok: true, output: out }
  } catch (err) {
    return { ok: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}` || String(err.message) }
  }
}

export function tail(text, maxChars = 4000) {
  const s = String(text).trim()
  return s.length > maxChars ? `…${s.slice(-maxChars)}` : s
}

/** PreToolUse decision: 'deny' blocks the call, 'ask' forces a confirmation prompt. */
export function decide(permissionDecision, reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason: reason },
    }),
  )
  process.exit(0)
}

/** Splits a shell command into simple commands on &&, ||, ;, | and newlines (quotes are not parsed). */
export function splitCommands(command) {
  return String(command ?? '')
    .split(/&&|\|\||;|\||\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

const SECRET_FILE = /(^|\/)(\.env(\.[^/]*)?|\.dev\.vars(\.[^/]*)?|[^/]*\.pem|[^/]*\.key|[^/]*private-key[^/]*)$/i
const EXAMPLE_FILE = /\.example$/i

/** True for .env*, .dev.vars*, keys and certificates, except *.example templates. */
export function isSecretPath(p) {
  const posix = toPosix(p)
  return SECRET_FILE.test(posix) && !EXAMPLE_FILE.test(posix)
}
