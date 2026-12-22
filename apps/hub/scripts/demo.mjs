#!/usr/bin/env node
// The whole product on this computer, without GitHub or Cloudflare: `npm run demo` at the root of the repo. Builds the
// SPA, makes an empty local D1 and runs worker/demo (real hub, real gate, fake GitHub) with scripts/demo-server.mjs.
// Everything it writes is in apps/hub/.wrangler/demo/<port> (gitignored) and is made again at every start, so an e2e run
// does not touch a demo that is open on another port. It listens on this computer only, needs no secret and no network.
//
// Usage: npm run demo [-- --port <port>]
//   --reuse-build    serve the SPA already in dist/client (e2e: the preview server has just built it)
//   --deploy-delay   milliseconds a fake deploy takes

import { spawn } from 'node:child_process'
import { cp, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { SAMPLE_PASSWORD, SAMPLE_PASSWORD_SLUG } from '../worker/demo/sample-pages.ts'

const START_TIMEOUT_MS = 180_000
const HUB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT_BUILD = join(HUB_DIR, 'dist/client')
const CONFIG = 'worker/demo/wrangler.jsonc'

const require = createRequire(import.meta.url)
/** The script of a package's command, run with this Node: npx and .cmd files behave differently on each system. */
const bin = (name, file) => join(dirname(require.resolve(`${name}/package.json`)), file)
const WRANGLER = bin('wrangler', 'bin/wrangler.js')
const VITE = bin('vite', 'bin/vite.js')
const SERVER = join(HUB_DIR, 'scripts/demo-server.mjs')

const { values: options } = parseArgs({
  options: {
    port: { type: 'string', default: '5186' },
    'reuse-build': { type: 'boolean', default: false },
    'deploy-delay': { type: 'string', default: '5000' },
  },
})
const port = Number(options.port)
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  console.error(`Cổng không hợp lệ: ${options.port}`)
  process.exit(1)
}
const origin = `http://localhost:${port}`
const WORK_DIR = join(HUB_DIR, '.wrangler/demo', String(port))
const CLIENT_COPY = join(WORK_DIR, 'client')
const STATE = join(WORK_DIR, 'state')

/** Runs a command and returns its process; what it prints to stdout is kept for an error message. */
function start(script, args) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd: HUB_DIR,
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
    // CI=true: wrangler asks nothing.
    env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
  })
  child.output = ''
  child.stdout.on('data', (chunk) => {
    child.output += chunk
  })
  return child
}

async function run(what, script, args) {
  const child = start(script, args)
  const code = await new Promise((resolve) => child.once('exit', resolve))
  if (code !== 0) throw new Error(`${what} bị lỗi (mã ${code}):\n${child.output}`)
}

const isFree = (port) =>
  new Promise((resolve) => {
    const probe = createServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })

async function waitUntilReady(child) {
  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Máy chủ dừng khi đang khởi động:\n${child.output}`)
    const response = await fetch(`${origin}/api/health`).catch(() => null)
    if (response?.ok) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Máy chủ không khởi động xong trong ${START_TIMEOUT_MS / 1000} giây:\n${child.output}`)
}

const GUIDE = `
docs-hub bản dùng thử đã chạy. Mở bằng Chrome hoặc Edge trên máy này:

    ${origin}

  Bấm "Đăng nhập bằng GitHub" là vào: GitHub ở đây là giả, không cần tài khoản.

Có thể thử:
  - Tìm trang, gõ không dấu cũng được ("may chu" ra "máy chủ"); lọc theo loại, trạng thái, dự án.
  - Mở một trang từ danh mục. Trang Riêng tư chỉ mở được khi đã đăng nhập hub.
  - Đăng trang: dán HTML hoặc chọn file; khoảng ${Number(options['deploy-delay']) / 1000} giây sau trang chuyển từ "Đang deploy" sang "Đang chạy".
  - Xem phiên bản, so sánh hai bản, khôi phục bản cũ, sửa thông tin mô tả.
  - Đổi quyền truy cập, đặt mật khẩu, tạo và thu hồi link chia sẻ, gỡ trang rồi đặt lại.
    Mở thử trong cửa sổ ẩn danh để thấy trang như người ngoài. Thay đổi quyền có hiệu lực trong 30 giây.
  - Trang mẫu có mật khẩu: http://${SAMPLE_PASSWORD_SLUG}.localhost:${port}  (mật khẩu: ${SAMPLE_PASSWORD})

Mọi dữ liệu là giả và chỉ nằm trên máy này; không có gì được gửi lên GitHub hay Cloudflare.
Những gì bạn đăng hoặc sửa còn nguyên khi tải lại trang, nhưng MẤT khi tắt bản dùng thử: lần chạy sau bắt đầu lại từ
các trang mẫu.

Nhấn Ctrl+C để tắt.
`

async function main() {
  if (!(await isFree(port))) {
    throw new Error(`Cổng ${port} đang được dùng. Chọn cổng khác: npm run demo -- --port ${port + 10}`)
  }
  const built = options['reuse-build'] && (await stat(join(CLIENT_BUILD, 'index.html')).catch(() => null))
  if (!built) {
    console.log('Đang build giao diện…')
    await run('Build giao diện', VITE, ['build'])
  }
  console.log('Đang chuẩn bị cơ sở dữ liệu và các trang mẫu…')
  await rm(WORK_DIR, { recursive: true, force: true, maxRetries: 3 })
  // A copy, so that a build made meanwhile does not change what the demo serves.
  await cp(CLIENT_BUILD, CLIENT_COPY, { recursive: true })
  await run('Tạo cơ sở dữ liệu', WRANGLER, [
    ...['d1', 'migrations', 'apply', 'docs-hub-demo', '--local', '--config', CONFIG],
    ...['--persist-to', STATE],
  ])

  const server = start(SERVER, [String(port), CLIENT_COPY, STATE, options['deploy-delay']])
  const stop = () => {
    if (server.exitCode !== null || server.pid === undefined) return
    // On Windows only /T also ends workerd, which would keep the port.
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' })
    else server.kill('SIGINT')
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop)
  try {
    await waitUntilReady(server)
  } catch (error) {
    stop()
    throw error
  }
  console.log(GUIDE)
  server.stdout.pipe(process.stdout)
  await new Promise((resolve) => server.once('exit', resolve))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
