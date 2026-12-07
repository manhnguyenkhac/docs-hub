import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createStaticServer, resolveFile } from './serve.ts'

let root: string
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'serve-test-'))
  writeFileSync(path.join(root, 'index.html'), '<h1>home</h1>')
  mkdirSync(path.join(root, 'docs'))
  writeFileSync(path.join(root, 'docs', 'index.html'), '<h1>docs</h1>')
  writeFileSync(path.join(root, 'app.js'), 'console.log(1)')
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('resolveFile', () => {
  it('serves files and directory indexes', () => {
    expect(resolveFile(root, '/')).toBe(path.join(root, 'index.html'))
    expect(resolveFile(root, '/docs/')).toBe(path.join(root, 'docs', 'index.html'))
    expect(resolveFile(root, '/app.js?v=1')).toBe(path.join(root, 'app.js'))
  })

  it('never leaves the root', () => {
    expect(resolveFile(root, '/../outside.txt')).toBeNull()
    expect(resolveFile(root, '/%2e%2e/%2e%2e/etc/passwd')).toBeNull()
    expect(resolveFile(root, '/docs/..%2f..%2fsecret')).toBeNull()
  })

  it('falls back to index.html only in SPA mode', () => {
    expect(resolveFile(root, '/deep/link')).toBeNull()
    expect(resolveFile(root, '/deep/link', true)).toBe(path.join(root, 'index.html'))
  })
})

describe('createStaticServer', () => {
  it('serves with content types and 404s', async () => {
    const server = createStaticServer(root)
    await new Promise<void>((resolve) => server.listen(0, resolve))
    const { port } = server.address() as AddressInfo
    try {
      const ok = await fetch(`http://localhost:${port}/app.js`)
      expect(ok.status).toBe(200)
      expect(ok.headers.get('content-type')).toContain('text/javascript')
      expect((await fetch(`http://localhost:${port}/missing.png`)).status).toBe(404)
      const dir = await fetch(`http://localhost:${port}/docs?x=1`, { redirect: 'manual' })
      expect(dir.status).toBe(301)
      expect(dir.headers.get('location')).toBe('/docs/?x=1')
    } finally {
      server.close()
    }
  })
})
