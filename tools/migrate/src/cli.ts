import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const canonical = (file: string) => {
  const real = realpathSync(path.resolve(file))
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
