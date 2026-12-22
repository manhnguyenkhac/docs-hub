import { defineConfig, devices } from '@playwright/test'
import { DEPLOY_DELAY_MS, FULLSTACK_E2E_PORT, FULLSTACK_ORIGIN } from './e2e/fullstack/constants.ts'
import { GATE_E2E_PORT } from './e2e/gate/constants.ts'
import { SYNC_E2E_ORIGIN, SYNC_E2E_PORT } from './e2e/sync/constants.ts'

// Another port lets a second checkout run its own e2e tests at the same time.
const port = Number(process.env.E2E_PORT ?? 5173)
// The service worker exists only in a production build, so pwa.spec.ts runs against `vite preview`. Its port is outside
// 5182 to 5185, which the gate servers take (e2e/gate/constants.ts).
const pwaPort = Number(process.env.E2E_PWA_PORT ?? 5181)
const PWA_SPEC = '**/pwa.spec.ts'
const isCI = Boolean(process.env.CI)

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'pixel', testIgnore: PWA_SPEC, use: { ...devices['Pixel 7'] } },
    { name: 'iphone', testIgnore: PWA_SPEC, use: { ...devices['iPhone 15'], browserName: 'chromium' } },
    { name: 'pwa', testMatch: PWA_SPEC, use: { ...devices['Pixel 7'], baseURL: `http://localhost:${pwaPort}` } },
  ],
  webServer: [
    {
      command: `npm run dev -w @docs-hub/hub -- --port ${port} --strictPort`,
      url: `http://localhost:${port}`,
      reuseExistingServer: !isCI,
      timeout: 120_000,
    },
    {
      command: `npm run preview -w @docs-hub/hub -- --port ${pwaPort} --strictPort`,
      url: `http://localhost:${pwaPort}`,
      reuseExistingServer: !isCI,
      timeout: 120_000,
    },
    {
      // Builds sync.js, then serves the sample app and the gate sync test double (until T5.2).
      command: `npm run build -w @docs-hub/gate && node --disable-warning=ExperimentalWarning e2e/sync/server.ts ${SYNC_E2E_PORT}`,
      url: `${SYNC_E2E_ORIGIN}/__test/health`,
      reuseExistingServer: !isCI,
      timeout: 120_000,
    },
    {
      // The sample app behind the real gate: local D1, one `wrangler pages dev` per access level.
      command: 'node --disable-warning=ExperimentalWarning e2e/gate/server.ts',
      url: `http://127.0.0.1:${GATE_E2E_PORT}`,
      // Always a fresh database: the attempt counters of an earlier run would block the password page.
      reuseExistingServer: false,
      timeout: 240_000,
    },
    {
      // The whole product with a fake GitHub (`npm run demo`). Servers start one after another, so the preview server
      // above has already built the SPA.
      command: `node --disable-warning=ExperimentalWarning apps/hub/scripts/demo.mjs --port ${FULLSTACK_E2E_PORT} --reuse-build --deploy-delay ${DEPLOY_DELAY_MS}`,
      url: `${FULLSTACK_ORIGIN}/api/health`,
      // Always a fresh database, and never the demo somebody is trying out.
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
})
