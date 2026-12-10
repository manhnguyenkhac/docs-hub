import path from 'node:path'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

// Worker tests run inside workerd with the bindings from wrangler.jsonc. The D1 migrations are read here in Node and
// applied to the test database by worker/test/apply-migrations.ts (the same files `npm run db:migrate:local` applies).
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, '../../packages/db/migrations')),
          // Fake sign-in settings; they override a local .dev.vars so tests never see real secrets (D-47).
          BETTER_AUTH_SECRET: 'test-only-secret-0123456789-abcdefghijklmnop',
          BETTER_AUTH_URL: 'https://hub.test',
          GITHUB_APP_CLIENT_ID: 'Iv-test-client',
          GITHUB_APP_CLIENT_SECRET: 'test-client-secret',
          OWNER_GITHUB_ID: '1001',
        },
      },
    })),
  ],
  test: {
    name: 'hub-worker',
    include: ['worker/**/*.test.ts'],
    setupFiles: ['./worker/test/apply-migrations.ts'],
  },
})
