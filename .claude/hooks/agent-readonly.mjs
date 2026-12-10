// PreToolUse for read-only subagents (code-reviewer, security-auditor, ui-reviewer, planner):
// shell commands must be read-only checks; writes are allowed only into the agent's own local memory.
import { decide, readInput, relativeToProject, splitCommands, toPosix } from './lib.mjs'

const input = await readInput()
const tool = input.tool_name
const toolInput = input.tool_input ?? {}

const READ_ONLY = [
  /^cd(\s|$)/,
  /^git(\s+-C\s+\S+)?\s+(status|diff|log|show|blame|grep|ls-files|rev-parse|merge-base|branch(\s+--show-current|\s+-a|\s+--list)?)\b/,
  /^npm\s+(test|run\s+(lint|typecheck|build|test:e2e|dev))(\s|$)/,
  /^npx\s+(vitest|playwright\s+test|tsc)\b/,
  /^npx\s+biome\s+(check|lint|format)\b(?!.*--(write|fix))/,
  /^gh\s+(pr\s+(view|diff|checks|list)|issue\s+(view|list)|run\s+(view|list))\b/,
  /^(ls|cat|head|tail|wc|grep|rg|find|pwd|echo|node\s+--version)\b/,
]

if (tool === 'Bash' || tool === 'PowerShell') {
  for (const part of splitCommands(toolInput.command)) {
    if (/[^>]>[^&>]|^>|>>/.test(part) || !READ_ONLY.some((re) => re.test(part))) {
      decide(
        'deny',
        `Read-only agent: "${part}" is not an allowed read-only command. Report the finding instead of changing files.`,
      )
    }
  }
}

if (tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit') {
  const rel = relativeToProject(input, toolInput.file_path ?? toolInput.notebook_path)
  const memoryDir = `.claude/agent-memory-local/${input.agent_type ?? ''}/`
  if (!rel || !toPosix(rel).startsWith(memoryDir) || memoryDir.endsWith('//')) {
    decide('deny', `Read-only agent: you may only write your memory under ${memoryDir}. Report changes instead.`)
  }
}
process.exit(0)
