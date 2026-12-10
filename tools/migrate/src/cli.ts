import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The real path of an existing file: symlinks and junctions resolved and, on Windows, the one spelling the file
 * system uses (8.3 short names expanded, `\\?\` prefix and subst drives removed, real letter case), lower-cased.
 */
const canonical = (file: string) => {
  const resolved = path.resolve(file)
  let real: string
  try {
    real = realpathSync.native(resolved)
  } catch {
    real = realpathSync(resolved)
  }
  return process.platform === 'win32' ? real.toLowerCase() : real
}

/** True when the module at `metaUrl` is the script Node was started with (symlinks and drive-letter case ignored). */
export function isMain(metaUrl: string): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return canonical(entry) === canonical(fileURLToPath(metaUrl))
  } catch {
    return false
  }
}

/** Resolves a CLI path argument against the folder the user ran npm from (npm -w runs inside the workspace). */
export const resolveArgPath = (arg: string) => path.resolve(process.env.INIT_CWD ?? process.cwd(), arg)

/** Root of the docs-hub repository (this file is tools/migrate/src/cli.ts). */
export const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)))
/** A file that only a docs-hub checkout with these tools has, relative to its root. */
const CHECKOUT_MARKER = path.join('tools', 'migrate', 'src', 'cli.ts')

/**
 * True when `dir` is the root of a docs-hub checkout at any commit: it has the marker, or its root package.json is
 * named docs-hub (true on every commit, including those before tools/migrate existed, such as main).
 */
const isCheckoutRoot = (dir: string) => {
  if (existsSync(path.join(dir, CHECKOUT_MARKER))) return true
  try {
    return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).name === 'docs-hub'
  } catch {
    return false
  }
}

/** Like `canonical`, for paths that may not exist yet: canonicalises the nearest existing ancestor. */
const canonicalFuture = (file: string) => {
  let existing = path.resolve(file)
  const rest: string[] = []
  while (!existsSync(existing) && path.dirname(existing) !== existing) {
    rest.unshift(path.basename(existing))
    existing = path.dirname(existing)
  }
  return path.join(existsSync(existing) ? canonical(existing) : existing, ...rest)
}

/**
 * True when `child` is `parent` or lies inside it, however either is spelled (links, letter case, short names).
 * Compares path segments, not string prefixes: `/repo-x` is outside `/repo`, while `/repo/..x` is inside.
 */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(canonicalFuture(parent), canonicalFuture(child))
  return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
}

/**
 * True when `file` is in any docs-hub checkout (this one, a worktree, another clone, on any branch), found by
 * checking every ancestor. Also covers spellings that cannot be canonicalised, such as UNC shares.
 */
export function inCheckout(file: string): boolean {
  for (const start of new Set([path.resolve(file), canonicalFuture(file)])) {
    let dir = start
    for (;;) {
      if (isCheckoutRoot(dir)) return true
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return false
}

/**
 * Resolves an output folder argument and exits when it lies in this repository or any other docs-hub checkout:
 * the repository is public, while the tools write private page content (files, reports, screenshots), which
 * belongs in the content repo.
 */
export function resolveOutsideRepo(arg: string): string {
  const resolved = resolveArgPath(arg)
  if (isInside(REPO_ROOT, resolved) || inCheckout(resolved)) {
    console.error('refusing to write inside the public docs-hub repository: use e.g. ../docs-hub-content/pages/<slug>')
    process.exit(2)
  }
  return resolved
}
