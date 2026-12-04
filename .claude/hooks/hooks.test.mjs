// Runs the PreToolUse hooks as Claude Code does (JSON on stdin) and checks their decisions.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const proj = path.resolve(import.meta.dirname, '../..')
const win = (p) => p.replaceAll('/', '\\')

function decision(hook, input) {
  const res = spawnSync(process.execPath, [path.join(proj, '.claude/hooks', hook)], {
    input: JSON.stringify({ cwd: proj, ...input }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: proj },
  })
  expect(res.status, res.stderr).toBe(0)
  if (!res.stdout.trim()) return 'allow'
  return JSON.parse(res.stdout).hookSpecificOutput.permissionDecision
}

const bash = (command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command }, ...extra })
const file = (tool, filePath, extra = {}) => ({ tool_name: tool, tool_input: { file_path: filePath }, ...extra })

describe('guard.mjs — shell commands', () => {
  it.each([
    ['rm -rf /', 'deny'],
    ['rm -rf src', 'deny'],
    ['rm -fr ~/projects', 'deny'],
    ['npm test && rm -r -f packages', 'deny'],
    ['rm -rf node_modules apps/hub/dist .wrangler', 'allow'],
    ['git push --force origin feat/1-x', 'deny'],
    ['git push --force-with-lease', 'deny'],
    ['git push origin +feat/1-x', 'deny'],
    ['git -C some/dir push --force', 'deny'],
    ['git push origin main', 'ask'],
    ['git push origin "main"', 'ask'],
    ['git push origin HEAD:main', 'ask'],
    ['git push origin HEAD:refs/heads/main', 'ask'],
    ['git push origin 1a2b3c:refs/heads/main', 'ask'],
    ['git -C . push origin main', 'ask'],
    ['git --no-pager push origin main', 'ask'],
    ['git --git-dir=.git --work-tree=. push --force', 'deny'],
    ['git --no-pager log --oneline', 'allow'],
    ['git push -u origin feat/12-catalog', 'allow'],
    ['git push origin feat/7-main-menu', 'allow'],
    ['git push origin feat/main', 'allow'],
    ['git reset --hard HEAD~1', 'deny'],
    ['git clean -fd', 'deny'],
    ['git commit -m "feat: x"', 'allow'],
    ['cat .env', 'deny'],
    ['cat apps/hub/.dev.vars', 'deny'],
    ['node --env-file=.env.local x.js', 'deny'],
    ['cat .env.example apps/hub/.dev.vars.example', 'allow'],
    ['node -e "console.log(process.env.HOME)"', 'allow'],
    ['printenv', 'deny'],
    ['npx wrangler d1 execute docs-hub-db --remote --command "DROP TABLE pages"', 'deny'],
    ['npx wrangler d1 migrations apply docs-hub-db --remote', 'ask'],
    ['npx wrangler d1 migrations apply docs-hub-db --local', 'allow'],
    ['npx wrangler deploy', 'ask'],
    ['npm run deploy -w @docs-hub/hub', 'ask'],
    ['npx wrangler d1 delete docs-hub-db', 'deny'],
    ['gh pr merge 3 --squash', 'deny'],
    ['gh pr create --draft --title x', 'allow'],
  ])('%s → %s', (command, expected) => {
    expect(decision('guard.mjs', bash(command))).toBe(expected)
  })

  it.each([
    ['Remove-Item -Recurse -Force src', 'deny'],
    ['Get-Content .env', 'deny'],
  ])('PowerShell %s → %s', (command, expected) => {
    expect(decision('guard.mjs', { tool_name: 'PowerShell', tool_input: { command } })).toBe(expected)
  })
})

describe('guard.mjs — files', () => {
  it.each([
    ['Read', `${win(proj)}\\.env`, 'deny'],
    ['Read', `${proj}/apps/hub/.dev.vars.example`, 'allow'],
    ['Read', `${proj}/certs/github-app.private-key.pem`, 'deny'],
    ['Edit', `${proj}/package-lock.json`, 'deny'],
    ['Write', `${win(proj)}\\.git\\config`, 'deny'],
    ['Write', `${proj}/apps/hub/src/routes/index.tsx`, 'allow'],
  ])('%s %s → %s', (tool, filePath, expected) => {
    expect(decision('guard.mjs', file(tool, filePath))).toBe(expected)
  })
})

describe('agent-readonly.mjs', () => {
  const reviewer = { agent_type: 'code-reviewer' }

  it.each([
    [`cd ${proj} && git status --short`, 'allow'],
    ['git -C . diff HEAD', 'allow'],
    ['npm run lint && npm test', 'allow'],
    ['npx biome check .', 'allow'],
    ['npm run lint:fix', 'deny'],
    ['npx biome check --write .', 'deny'],
    ['npx biome format --write .', 'deny'],
    ['git commit -am fix', 'deny'],
    ['cat a.ts > b.ts', 'deny'],
  ])('%s → %s', (command, expected) => {
    expect(decision('agent-readonly.mjs', bash(command, reviewer))).toBe(expected)
  })

  it.each([
    [`${proj}/.claude/agent-memory-local/code-reviewer/MEMORY.md`, 'code-reviewer', 'allow'],
    [`${proj}/.claude/agent-memory-local/security-auditor/MEMORY.md`, 'code-reviewer', 'deny'],
    [`${proj}/apps/hub/worker/index.ts`, 'security-auditor', 'deny'],
    [`${proj}/.claude/agent-memory-local/x.md`, undefined, 'deny'],
  ])('Write %s as %s → %s', (filePath, agentType, expected) => {
    expect(decision('agent-readonly.mjs', file('Write', filePath, { agent_type: agentType }))).toBe(expected)
  })
})
