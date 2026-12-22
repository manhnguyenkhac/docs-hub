// The Worker of `npm run demo` (scripts/demo.mjs starts this file). Not the `wrangler dev` command: that one restarts the
// Worker whenever a source file changes, and the fake content repo lives in its memory, so editing or merging code would
// silently throw away what was published in an open demo. Only this API can switch the watching off.
//
// Usage: node scripts/demo-server.mjs <port> <assets folder> <state folder> <deploy delay in ms>

import { unstable_startWorker as startWorker } from 'wrangler'

const [port, assets, persist, deployDelay] = process.argv.slice(2)

const worker = await startWorker({
  config: 'worker/demo/wrangler.jsonc',
  assets,
  bindings: { DEPLOY_DELAY_MS: { type: 'plain_text', value: deployDelay } },
  dev: { server: { hostname: '127.0.0.1', port: Number(port) }, persist, watch: false, logLevel: 'warn' },
})
await worker.ready
