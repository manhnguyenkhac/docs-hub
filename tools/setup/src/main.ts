import { run } from './cli.ts'
import { processIo } from './process-io.ts'

process.exitCode = await run(process.argv.slice(2), processIo())
// An open question on a pipe would keep the process alive.
process.stdin.unref?.()
