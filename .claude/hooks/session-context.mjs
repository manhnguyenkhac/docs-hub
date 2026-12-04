// SessionStart (startup, resume, clear, compact): prints git state and the current PLAN tasks as context.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { projectDir, readInput, run } from './lib.mjs'

const input = await readInput()
const lines = [`docs-hub session context (${input.source ?? 'startup'}):`]

const branch = run(input, 'git', ['rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 5000 })
if (branch.ok) {
  lines.push(`- Branch: ${branch.output.trim()}`)
  const last = run(input, 'git', ['log', '-1', '--format=%h %s (%cr)'], { timeoutMs: 5000 })
  if (last.ok) lines.push(`- Last commit: ${last.output.trim()}`)
  const status = run(input, 'git', ['status', '--short'], { timeoutMs: 5000 })
  const changed = status.ok ? status.output.split(/\r?\n/).filter(Boolean) : []
  lines.push(`- Uncommitted files: ${changed.length}`)
  for (const f of changed.slice(0, 15)) lines.push(`    ${f}`)
  if (changed.length > 15) lines.push(`    … ${changed.length - 15} more`)
}

try {
  const plan = readFileSync(path.join(projectDir(input), 'docs', 'PLAN.md'), 'utf8').split(/\r?\n/)
  const doing = plan.filter((l) => /^\s*- \[~\]/.test(l))
  const todo = plan.filter((l) => /^\s*- \[ \]/.test(l)).slice(0, 3)
  lines.push(doing.length ? '- In progress (docs/PLAN.md):' : '- Nothing in progress. Next tasks (docs/PLAN.md):')
  for (const l of doing.length ? doing : todo) lines.push(`    ${l.trim()}`)
} catch {
  lines.push('- docs/PLAN.md not found.')
}

const issues = run(input, 'gh', ['issue', 'list', '--label', 'status:doing', '--limit', '5'], { timeoutMs: 8000 })
if (issues.ok && issues.output.trim()) {
  lines.push('- GitHub issues labelled status:doing:')
  for (const l of issues.output.trim().split(/\r?\n/)) lines.push(`    ${l}`)
}

process.stdout.write(`${lines.join('\n')}\n`)
