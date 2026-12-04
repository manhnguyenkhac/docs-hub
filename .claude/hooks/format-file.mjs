// PostToolUse (Edit|Write): formats the edited file with Biome. Silent on success.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { projectDir, readInput, relativeToProject, run, tail } from './lib.mjs'

const input = await readInput()
const filePath = input.tool_input?.file_path
const rel = relativeToProject(input, filePath)
// Markdown is excluded: Biome's Markdown formatter breaks YAML frontmatter in rules, skills and agents.
const supported = /\.(m?[jt]sx?|cjs|cts|json|jsonc|css)$/i

if (!rel || !supported.test(rel)) process.exit(0)

const biome = path.join(projectDir(input), 'node_modules', '@biomejs', 'biome', 'bin', 'biome')
if (!existsSync(biome)) process.exit(0)

const res = run(
  input,
  process.execPath,
  [biome, 'format', '--write', '--no-errors-on-unmatched', '--files-ignore-unknown=true', rel],
  {
    timeoutMs: 30_000,
  },
)
if (!res.ok) {
  // Usually a syntax error: tell Claude instead of failing silently.
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: `Biome could not format ${rel} (likely a syntax error):\n${tail(res.output, 1500)}`,
      },
    }),
  )
}
