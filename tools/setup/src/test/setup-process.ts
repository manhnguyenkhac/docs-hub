// main.ts for process.test.ts: the same process with its real streams and questions, but the APIs and wrangler are the
// fakes. The published entry point has no switch for this, so nothing can point it at another server.
import { run } from '../cli.ts'
import { processIo, spawnWrangler } from '../process-io.ts'
import { fetchFrom } from './fake-apis.ts'

const { FAKE_APIS_ORIGIN = '', FAKE_WRANGLER = '' } = process.env
process.exitCode = await run(process.argv.slice(2), {
  ...processIo(),
  // The streams are pipes here; that the real entry refuses them for secrets is tested on main.ts itself.
  isTerminal: true,
  fetch: fetchFrom(FAKE_APIS_ORIGIN),
  wrangler: spawnWrangler(FAKE_WRANGLER, process.env),
})
