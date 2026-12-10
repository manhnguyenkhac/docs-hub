// PreToolUse guard: blocks destructive shell commands and access to secrets, lockfiles and .git/.
// Asks for confirmation before pushing to main, deploying or touching remote Cloudflare resources.
import { decide, isSecretPath, readInput, relativeToProject, run, splitCommands, toPosix } from './lib.mjs'

const input = await readInput()
const tool = input.tool_name
const toolInput = input.tool_input ?? {}

if (tool === 'Bash' || tool === 'PowerShell') checkCommand(String(toolInput.command ?? ''))
else if (tool === 'Read') checkRead(toolInput.file_path)
else if (tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit') {
  checkWrite(toolInput.file_path ?? toolInput.notebook_path)
}
process.exit(0)

function checkRead(filePath) {
  if (filePath && isSecretPath(filePath)) {
    decide('deny', `Reading secrets is blocked (${toPosix(filePath)}). Use the matching *.example file instead.`)
  }
}

function checkWrite(filePath) {
  if (!filePath) return
  const posix = toPosix(filePath)
  if (isSecretPath(posix)) decide('deny', `Editing secrets is blocked (${posix}). Ask the owner to change it.`)
  if (/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/.test(posix)) {
    decide('deny', 'Lockfiles are changed only by the package manager (npm install), never edited by hand.')
  }
  const rel = relativeToProject(input, filePath)
  if (/(^|\/)\.git(\/|$)/.test(rel ?? posix)) decide('deny', 'Writing inside .git/ is blocked.')
}

function checkCommand(command) {
  for (const part of splitCommands(command)) {
    // Drop wrappers, quotes and git global options (`git -C dir`, `git -c k=v`) so checks see the real command.
    const c = part
      .replace(/^(sudo|command|builtin|time|nohup)\s+/, '')
      .replace(/["']/g, '')
      .replace(/^git(\s+-[Cc]\s+\S+|\s+--[\w-]+(=\S+)?)+\s+(?=[a-z])/, 'git ')
    const lower = c.toLowerCase()

    // Secrets: .env*, .dev.vars* (except *.example) and environment dumps.
    if (/(^|[\s'"=/\\:])\.(env|dev\.vars)(\.(?!example\b)[\w.-]+)?(?=$|[\s'";|&)<>])/.test(c)) {
      decide('deny', 'Commands touching .env / .dev.vars are blocked. Use the *.example files.')
    }
    if (/^(printenv|env|set)\s*$/.test(c) || /\b(get-childitem|gci|dir|ls)\s+env:/i.test(c)) {
      decide('deny', 'Dumping environment variables is blocked (they may hold secrets).')
    }

    // Recursive force delete, except generated folders inside the project.
    if (isRecursiveForceDelete(c)) {
      const targets = c
        .split(/\s+/)
        .slice(1)
        .filter((t) => t && !t.startsWith('-'))
      const safe =
        /^(\.\/)?(apps\/[\w-]+\/|packages\/[\w-]+\/)?(node_modules|dist|\.wrangler|test-results|playwright-report|coverage|\.tmp)\/?$/
      const allSafe = targets.length > 0 && targets.every((t) => safe.test(toPosix(t).replace(/^["']|["']$/g, '')))
      if (!allSafe) {
        decide(
          'deny',
          'Recursive force delete is blocked. Only generated folders (node_modules, dist, .wrangler, test-results, playwright-report, coverage) may be removed.',
        )
      }
    }

    // Git history and branch safety.
    if (/^git\s+push\b/.test(c)) {
      if (/\s(--force(-with-lease)?|-f|--mirror|--delete|-d)(\s|=|$)/.test(c) || /\s\+[\w/.-]+/.test(c)) {
        decide('deny', 'Force push, mirror push and remote branch deletion are blocked.')
      }
      // Destination main/master as a bare ref, `src:main` or `src:refs/heads/main`.
      const pushesMain = /(\s|:)(refs\/heads\/)?(main|master)(\s|$)/.test(c)
      // `git push`, `git push origin` and `git push origin HEAD` target the current branch.
      const bare = /^git\s+push(\s+(-u|--set-upstream))?(\s+origin)?(\s+HEAD)?\s*$/.test(c)
      if (pushesMain || (bare && currentBranch() === 'main')) {
        decide('ask', 'Pushing to main always needs the owner’s approval.')
      }
    }
    if (/^git\s+reset\s+.*--hard/.test(c) || /^git\s+reset\s+--hard/.test(c)) {
      decide('deny', 'git reset --hard is blocked (it discards work). Use git stash or a new commit.')
    }
    if (/^git\s+clean\s+.*-\w*f/.test(c)) decide('deny', 'git clean -f is blocked (it deletes untracked files).')
    if (/^git\s+(checkout|restore)\s+(--\s+)?\.\s*$/.test(c) || /^git\s+branch\s+-D\b/.test(c)) {
      decide('ask', 'This discards local changes or deletes a branch.')
    }

    // GitHub: Claude never merges; destructive repo changes need the owner.
    if (/^gh\s+pr\s+merge\b/.test(c)) decide('deny', 'Claude never merges pull requests; the owner merges.')
    if (/^gh\s+repo\s+delete\b/.test(c) || /^gh\s+issue\s+delete\b/.test(c))
      decide('deny', 'Deleting repos or issues is blocked.')
    if (/^gh\s+(repo\s+(edit|create)|secret|variable)\b/.test(c))
      decide('ask', 'Changing repository settings or secrets needs approval.')

    // Cloudflare: deletions are blocked, remote changes and deploys need approval.
    if (
      /wrangler\s+(delete|d1\s+delete|pages\s+project\s+delete|kv\s+namespace\s+delete|r2\s+bucket\s+delete)\b/.test(
        lower,
      )
    ) {
      decide('deny', 'Deleting Cloudflare resources is blocked.')
    }
    if (/wrangler\s+d1\s+execute\b.*--remote/.test(lower) && /\b(drop|delete|truncate|alter)\b/.test(lower)) {
      decide('deny', 'Destructive SQL against the remote D1 database is blocked.')
    }
    if (
      /wrangler\s+((versions\s+)?deploy|pages\s+deploy|secret\b|pages\s+secret\b)/.test(lower) ||
      /--remote\b/.test(lower) ||
      /^npm\s+run\s+deploy\b/.test(c)
    ) {
      decide('ask', 'Deploys, secrets and remote Cloudflare operations need the owner’s approval.')
    }
  }
}

function isRecursiveForceDelete(c) {
  const ps = /^(remove-item|ri|rm|rmdir|rd|del)\b.*-recurse\b/i.test(c) && /-force\b/i.test(c)
  const cmd = /^(rd|rmdir)\s+.*\/s\b/i.test(c)
  if (ps || cmd) return true
  if (!/^rm\s/.test(c)) return false
  const flags = c.split(/\s+/).filter((t) => t.startsWith('-'))
  const joined = flags.join(' ')
  const recursive = /(^|\s)-\w*[rR]|--recursive/.test(joined)
  const force = /(^|\s)-\w*f|--force/.test(joined)
  return recursive && force
}

function currentBranch() {
  const res = run(input, 'git', ['rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 5000 })
  return res.ok ? res.output.trim() : ''
}
