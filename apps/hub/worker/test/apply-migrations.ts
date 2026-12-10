// Vitest setup file (shared test helpers live in worker/test/): applies the D1 migrations of packages/db to the test
// database before the tests of each file. applyD1Migrations skips migrations already recorded in `d1_migrations`, so
// running it again for every test file is safe.
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'

// TEST_MIGRATIONS exists only in tests (vitest.config.ts); a local cast keeps it out of the production Env type.
const { DB, TEST_MIGRATIONS } = env as Cloudflare.Env & { TEST_MIGRATIONS: D1Migration[] }

await applyD1Migrations(DB, TEST_MIGRATIONS)
