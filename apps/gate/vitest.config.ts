import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildPagesASSETSBinding, cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'
import { prepareSite } from './src/build/prepare-site.ts'

// The gate runs inside workerd with the D1 binding of wrangler.toml, the real migrations, and the Pages asset server
// in front of a sample site that prepare-site built like a deploy does (`_headers` included).
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        serviceBindings: { ASSETS: await sampleSite() },
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, '../../packages/db/migrations')),
          // Fake secrets; they override this machine's local ones, so tests never see a real secret.
          GRANT_SECRET: 'test-only-grant-secret-0123456789abcdef',
          COOKIE_SECRET: 'test-only-cookie-secret-0123456789abcdef',
          PASSWORD_PEPPER: 'test-only-pepper-0123456789abcdefghijkl',
          HUB_URL: 'https://hub.test',
        },
      },
    })),
  ],
  test: {
    name: 'gate-worker',
    // Tests in workerd are slow on a busy computer; the default of 5 s then fails tests that are fine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ['src/server/**/*.test.ts'],
    setupFiles: ['./src/server/test/apply-migrations.ts'],
  },
})

async function sampleSite() {
  const folder = mkdtempSync(path.join(tmpdir(), 'docs-hub-gate-'))
  process.once('exit', () => rmSync(folder, { recursive: true, force: true }))
  const outDir = path.join(folder, 'site')
  await prepareSite({
    siteDir: path.join(import.meta.dirname, 'src/server/test/site'),
    outDir,
    slug: 'trang-mau',
    commit: '0'.repeat(40),
    meta: { entry: 'index.html', spa: false, sync: false },
  })
  return buildPagesASSETSBinding(outDir)
}
