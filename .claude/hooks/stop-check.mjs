// Stop: when code changed, run lint + typecheck; on failure block the stop so Claude fixes it.
// Skips when stop_hook_active (no infinite loops) and when the same working-tree state already passed.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { projectDir, readInput, run, tail } from './lib.mjs'

const input = await readInput()
if (input.stop_hook_active) process.exit(0)

const status = run(input, 'git', ['status', '--porcelain', '--untracked-files=all'], { timeoutMs: 10_000 })
if (!status.ok) process.exit(0)

const code = /\.(m?[jt]sx?|cjs|cts|json|jsonc|css)$/i
const changed = status.output
  .split(/\r?\n/)
  .map((l) =>
    l
      .slice(3)
      .trim()
      .replace(/^.* -> /, ''),
  )
  .filter((f) => f && code.test(f))
if (changed.length === 0) process.exit(0)

// Fingerprint of the changed files' contents (covers untracked files); reuse a previous pass for the same state.
const hash = createHash('sha256').update(status.output)
for (const f of changed) {
  try {
    hash.update(f).update(readFileSync(path.join(projectDir(input), f)))
  } catch {
    hash.update(`${f}:deleted`)
  }
}
const fingerprint = hash.digest('hex')
const cacheDir = path.join(projectDir(input), '.claude', '.cache')
const cacheFile = path.join(cacheDir, 'stop-check.json')
try {
  if (JSON.parse(readFileSync(cacheFile, 'utf8')).passed === fingerprint) process.exit(0)
} catch {}

const lint = run(input, 'npm', ['run', 'lint', '--silent'], { timeoutMs: 120_000 })
const typecheck = lint.ok ? run(input, 'npm', ['run', 'typecheck', '--silent'], { timeoutMs: 240_000 }) : null

if (lint.ok && typecheck?.ok) {
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(cacheFile, JSON.stringify({ passed: fingerprint }))
  process.exit(0)
}

const failed = lint.ok ? 'npm run typecheck' : 'npm run lint'
const output = lint.ok ? typecheck.output : lint.output
process.stdout.write(
  JSON.stringify({
    decision: 'block',
    reason: `${failed} failed on the current changes. Fix the errors below before finishing (run \`npm run lint:fix\` for formatting issues):\n${tail(output)}`,
  }),
)
