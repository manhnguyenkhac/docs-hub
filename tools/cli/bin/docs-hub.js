#!/usr/bin/env node
// Plain JavaScript, so this runs before Node loads any TypeScript: Node 22 prints an ExperimentalWarning the first time
// it strips types, and neither a shebang nor npm's Windows shims can pass --disable-warning on every system.
const listeners = process.listeners('warning')
process.removeAllListeners('warning')
process.on('warning', (warning) => {
  if (warning.name !== 'ExperimentalWarning') for (const listener of listeners) listener(warning)
})

const { run } = await import('../src/main.ts')
// Not process.exit(): output still waiting in a pipe would be cut off.
process.exitCode = await run(process.argv.slice(2), process)
