// Enforces Conventional Commits on the first line of a commit message (docs/DECISIONS.md D-29).
import { readFileSync } from 'node:fs'

const file = process.argv[2]
if (!file) {
  console.error('usage: check-commit-msg <commit-msg-file>')
  process.exit(2)
}

const firstLine = readFileSync(file, 'utf8').split(/\r?\n/)[0]?.trim() ?? ''
const conventional = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9-]+\))?!?: \S.{0,98}$/
const allowed = /^(Merge |Revert "|fixup! |squash! )/

if (!conventional.test(firstLine) && !allowed.test(firstLine)) {
  console.error('✖ Commit message must follow Conventional Commits, e.g. "feat(hub): add page catalog"')
  console.error(`  got: "${firstLine}"`)
  process.exit(1)
}
