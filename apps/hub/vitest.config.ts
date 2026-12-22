import path from 'node:path'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'
import { unstable_readConfig } from 'wrangler'

// Worker tests run inside workerd with the bindings from wrangler.jsonc. The D1 migrations are read here in Node and
// applied to the test database by worker/test/apply-migrations.ts (the same files `npm run db:migrate:local` applies).
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, '../../packages/db/migrations')),
          // The cron triggers, to compare with the steps the Worker has for them (worker/cron/index.test.ts).
          TEST_CRONS:
            unstable_readConfig({ config: path.join(import.meta.dirname, 'wrangler.jsonc') }).triggers.crons ?? [],
          // Fake sign-in settings; they override a local .dev.vars so tests never see real secrets (D-47).
          BETTER_AUTH_SECRET: 'test-only-secret-0123456789-abcdefghijklmnop',
          BETTER_AUTH_URL: 'https://hub.test',
          GITHUB_APP_CLIENT_ID: 'Iv-test-client',
          GITHUB_APP_CLIENT_SECRET: 'test-client-secret',
          OWNER_GITHUB_ID: '1001',
          // Fake push webhook settings (D-48), also overriding .dev.vars.
          GITHUB_WEBHOOK_SECRET: 'test-only-webhook-secret-0123456789abcdef',
          GITHUB_CONTENT_REPO: 'owner-test/docs-hub-content',
          GITHUB_BACKUP_REPO: 'owner-test/docs-hub-backup',
          // Fake gate secrets and pages host (T3.3, T3.4).
          GRANT_SECRET: 'test-only-grant-secret-0123456789abcdef',
          PASSWORD_PEPPER: 'test-only-pepper-0123456789abcdefghijkl',
          PAGES_HOST: 'pages.test',
          // Empty, so the Worker's own GitHub App client is never configured in tests (no real GitHub calls even with
          // a filled .dev.vars); tests that need GitHub inject a fake.
          GITHUB_APP_ID: '',
          GITHUB_APP_INSTALLATION_ID: '',
          GITHUB_APP_PRIVATE_KEY: '',
        },
      },
    })),
  ],
  test: {
    name: 'hub-worker',
    // Tests in workerd are slow on a busy computer; the default of 5 s then fails tests that are fine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ['worker/**/*.test.ts'],
    setupFiles: ['./worker/test/apply-migrations.ts'],
  },
})
