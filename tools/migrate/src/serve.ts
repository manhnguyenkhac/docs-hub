// Minimal static server for a snapshot folder, each site at the root of its own origin (port).
// Usage: npm run serve -w @docs-hub/migrate -- --dir ../docs-hub-content/pages/<slug>/site [--port 4173] [--spa]
import { createReadStream, existsSync, statSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { isMain, resolveArgPath } from './cli.ts'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

const isFile = (p: string) => existsSync(p) && statSync(p).isFile()

/** File to serve for a request path, never outside `root`; SPA mode falls back to index.html. */
export function resolveFile(root: string, requestPath: string, spa = false): string | null {
  const base = path.resolve(root)
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(requestPath, 'http://localhost').pathname)
  } catch {
    return null
  }
  const candidate = path.resolve(base, `.${pathname}`)
  if (candidate !== base && !candidate.startsWith(base + path.sep)) return null
  if (isFile(candidate)) return candidate
  const index = path.join(candidate, 'index.html')
  if (existsSync(candidate) && statSync(candidate).isDirectory() && isFile(index)) return index
  if (spa && isFile(path.join(base, 'index.html'))) return path.join(base, 'index.html')
  return null
}

export function createStaticServer(root: string, { spa = false } = {}): http.Server {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const file = resolveFile(root, url.pathname, spa)
    if (!file) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found')
      return
    }
    // "/docs" served as docs/index.html would break its relative links: redirect to "/docs/".
    if (path.basename(file) === 'index.html' && !url.pathname.endsWith('/') && !url.pathname.endsWith('.html')) {
      const dirIndex = resolveFile(root, `${url.pathname}/`)
      if (dirIndex === file) {
        res.writeHead(301, { location: `${url.pathname}/${url.search}` }).end()
        return
      }
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    })
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res)
  })
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: { dir: { type: 'string' }, port: { type: 'string', default: '4173' }, spa: { type: 'boolean' } },
  })
  if (!values.dir) {
    console.error('usage: serve --dir <site folder> [--port 4173] [--spa]')
    process.exit(2)
  }
  const root = resolveArgPath(values.dir)
  // Loopback only: snapshots can contain confidential runbooks.
  createStaticServer(root, { spa: values.spa ?? false }).listen(Number(values.port), '127.0.0.1', () => {
    console.log(`serving ${root} at http://127.0.0.1:${values.port}/`)
  })
}
