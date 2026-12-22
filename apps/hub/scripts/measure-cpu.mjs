#!/usr/bin/env node
// Measures the CPU time of the GitHub App client (T2.3, D-44), the owner sign-in (T2.2, D-47), the push webhook (T2.4,
// D-48) and publishing (T4.2) under `wrangler dev`.
//
// Local observability records cpu_time_ms = 0, so this script samples the Worker with the V8
// CPU profiler through wrangler's inspector proxy instead. It starts the measurement Worker
// (wrangler.measure.jsonc), profiles requests that each repeat one scenario REPEAT times and
// prints the CPU per operation as a Markdown table. Exit code 1 when any scenario reaches 10 ms
// of JS-attributed CPU per operation, or when the profiler captured nothing. Profiles are written to the OS temp folder; nothing is written into the repo.
//
// Usage: npm run measure:cpu -w @docs-hub/hub [-- <text in a scenario name>…]
//   (close any DevTools attached to wrangler first; a busy machine multiplies every number, so compare the minimum, and
//   the same run's api-me, with the numbers in docs/DECISIONS.md)

import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const LIMIT_MS = 10
const WARN_MS = 5
// One request repeats an operation REPEAT times: the sampler's real interval can be far coarser than
// requested (about 15 ms on Windows), so only the average over many operations is meaningful.
const BATCHES = 3
const REPEAT = 100
const SAMPLING_INTERVAL_US = 50
const STARTUP_TIMEOUT_MS = 60_000

const hubDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const wranglerBin = join(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')), 'bin', 'wrangler.js')

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function stopWrangler(child) {
  if (child.exitCode !== null || child.pid === undefined) return
  if (process.platform === 'win32') {
    // Without /T workerd survives and keeps the ports.
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    child.kill('SIGINT')
  }
}

class Inspector {
  constructor(url) {
    this.nextId = 1
    this.pending = new Map()
    // wrangler's inspector proxy rejects a handshake that has a User-Agent but no localhost Origin.
    this.socket = new WebSocket(url, { headers: { Origin: 'http://127.0.0.1' } })
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      const waiter = message.id === undefined ? undefined : this.pending.get(message.id)
      if (!waiter) return
      this.pending.delete(message.id)
      if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`))
      else waiter.resolve(message.result)
    })
  }

  open() {
    return new Promise((resolve, reject) => {
      this.socket.addEventListener('open', () => resolve(), { once: true })
      this.socket.addEventListener('error', () => reject(new Error('inspector WebSocket failed')), { once: true })
      this.socket.addEventListener(
        'close',
        (event) => reject(new Error(`inspector WebSocket closed: ${event.code} ${event.reason}`)),
        { once: true },
      )
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method}: no answer from the inspector`))
      }, 30_000)
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  close() {
    this.socket.close()
  }
}

/** JS-attributed CPU: samples whose frame, or an ancestor frame, belongs to a script (native crypto counts for its caller). */
function analyse(profile) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]))
  const parents = new Map()
  for (const node of profile.nodes) for (const child of node.children ?? []) parents.set(child, node.id)
  const inScript = new Map()
  const isScript = (id) => {
    if (inScript.has(id)) return inScript.get(id)
    const node = nodes.get(id)
    const parent = parents.get(id)
    const value = Boolean(node?.callFrame.url) || (parent !== undefined && isScript(parent))
    inScript.set(id, value)
    return value
  }
  let jsUs = 0
  let nonIdleUs = 0
  let jsSamples = 0
  profile.samples.forEach((id, i) => {
    const delta = profile.timeDeltas[i] ?? 0
    const name = nodes.get(id)?.callFrame.functionName
    if (name !== '(idle)') nonIdleUs += delta
    if (isScript(id)) {
      jsUs += delta
      jsSamples++
    }
  })
  return {
    jsMs: jsUs / 1000,
    nonIdleMs: nonIdleUs / 1000,
    jsSamples,
    samples: profile.samples.length,
    durationUs: profile.endTime - profile.startTime,
  }
}

const fmt = (ms) => ms.toFixed(2)
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

async function main() {
  const port = await freePort()
  const inspectorPort = await freePort()
  const workDir = await mkdtemp(join(tmpdir(), 'docs-hub-cpu-'))
  const profileDir = join(workDir, 'profiles')
  await mkdir(profileDir)
  const base = `http://127.0.0.1:${port}`
  const wranglerEnv = {
    ...process.env,
    WRANGLER_SEND_METRICS: 'false',
    X_LOCAL_EXPLORER: 'false',
    X_LOCAL_OBSERVABILITY: 'false',
  }

  // The same SQL migrations as production (packages/db), applied to the temp local D1 before the Worker starts.
  const migrate = spawnSync(
    process.execPath,
    [
      wranglerBin,
      'd1',
      'migrations',
      'apply',
      'docs-hub-measure',
      '--local',
      '--config',
      'wrangler.measure.jsonc',
      '--persist-to',
      join(workDir, 'state'),
    ],
    { cwd: hubDir, windowsHide: true, encoding: 'utf8', env: { ...wranglerEnv, CI: 'true' } },
  )
  if (migrate.status !== 0) throw new Error(`applying the D1 migrations failed:\n${migrate.stdout}${migrate.stderr}`)

  const child = spawn(
    process.execPath,
    [
      wranglerBin,
      'dev',
      '--config',
      'wrangler.measure.jsonc',
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--inspector-port',
      String(inspectorPort),
      '--persist-to',
      join(workDir, 'state'),
      '--show-interactive-dev-session=false',
      '--log-level',
      'warn',
    ],
    {
      cwd: hubDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: wranglerEnv,
    },
  )
  let output = ''
  child.stdout.on('data', (chunk) => {
    output += chunk
  })
  child.stderr.on('data', (chunk) => {
    output += chunk
  })

  let inspector
  let failed = false
  try {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS
    for (;;) {
      if (child.exitCode !== null) throw new Error(`wrangler dev exited early:\n${output}`)
      try {
        if ((await fetch(`${base}/health`)).status === 200) break
      } catch {}
      if (Date.now() > deadline) throw new Error(`wrangler dev did not start in time:\n${output}`)
      await sleep(250)
    }

    inspector = new Inspector(`ws://127.0.0.1:${inspectorPort}/ws`)
    await inspector.open()
    await inspector.send('Profiler.enable')
    await inspector.send('Profiler.setSamplingInterval', { interval: SAMPLING_INTERVAL_US })

    const post = async (path) => {
      const started = performance.now()
      const res = await fetch(`${base}${path}`, { method: 'POST' })
      const body = await res.text()
      const wallMs = performance.now() - started
      if (res.status !== 200) throw new Error(`POST ${path} answered ${res.status}: ${body}`)
      return wallMs
    }

    await post('/setup')
    const wanted = process.argv.slice(2)
    const scenarios = (await (await fetch(`${base}/scenarios`)).json()).filter(
      (name) => wanted.length === 0 || wanted.some((text) => name.includes(text)),
    )
    if (scenarios.length === 0) throw new Error(`no scenario matches ${wanted.join(', ')}`)
    for (const name of ['token-memory-hit', 'request-warm', 'auth-get-session', 'api-me'])
      await post(`/scenario/${name}`)

    const rows = []
    for (const name of scenarios) {
      const batches = []
      for (let run = 0; run < BATCHES; run++) {
        await post(`/prepare/${name}?repeat=${REPEAT}`)
        await inspector.send('Profiler.start')
        const wallMs = await post(`/scenario/${name}?repeat=${REPEAT}`)
        const { profile } = await inspector.send('Profiler.stop')
        await writeFile(join(profileDir, `${name}-x${REPEAT}-${run}.cpuprofile`), JSON.stringify(profile))
        batches.push({ ...analyse(profile), wallMs })
      }
      rows.push({ name, batches })
    }

    const lines = [
      `| scenario | max jsMs/op | median jsMs/op | min jsMs/op | max nonIdleMs/op | max wall ms/op |`,
      '| --- | --- | --- | --- | --- | --- |',
    ]
    let samples = 0
    let sampledUs = 0
    for (const { name, batches } of rows) {
      const js = batches.map((b) => b.jsMs / REPEAT)
      const maxJs = Math.max(...js)
      if (maxJs >= LIMIT_MS) failed = true
      const flag = maxJs >= LIMIT_MS ? ' FAIL' : maxJs >= WARN_MS ? ' warn' : ''
      for (const b of batches) {
        samples += b.samples
        sampledUs += b.durationUs
      }
      lines.push(
        `| ${name} | ${fmt(maxJs)}${flag} | ${fmt(median(js))} | ${fmt(Math.min(...js))} | ${fmt(Math.max(...batches.map((b) => b.nonIdleMs / REPEAT)))} | ${fmt(Math.max(...batches.map((b) => b.wallMs / REPEAT)))} |`,
      )
    }
    console.log(`Each scenario: ${BATCHES} requests x ${REPEAT} operations, CPU per operation.\n`)
    console.log(lines.join('\n'))
    console.log(
      `\nEffective sampling interval: ${fmt(sampledUs / Math.max(samples, 1) / 1000)} ms (requested ${SAMPLING_INTERVAL_US} us)`,
    )
    if (rows.every((row) => row.batches.every((b) => b.jsSamples === 0))) {
      failed = true
      console.error('The profiler captured no JS samples: it is not measuring anything.')
    }

    console.log(
      `\nwrangler ${createRequire(import.meta.url)('wrangler/package.json').version}, Node ${process.version}`,
    )
    console.log(`Profiles: ${profileDir}`)
    console.log(
      failed ? `\nFAIL: a scenario reached ${LIMIT_MS} ms of CPU.` : `\nOK: every scenario is under ${LIMIT_MS} ms.`,
    )
  } catch (error) {
    failed = true
    console.error(error instanceof Error ? error.message : error)
  } finally {
    inspector?.close()
    stopWrangler(child)
    await sleep(1000)
    await rm(join(workDir, 'state'), { recursive: true, force: true }).catch(() => {})
  }
  process.exit(failed ? 1 : 0)
}

await main()
