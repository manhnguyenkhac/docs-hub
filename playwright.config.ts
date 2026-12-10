import { defineConfig, devices } from '@playwright/test'
import { SYNC_E2E_ORIGIN, SYNC_E2E_PORT } from './e2e/sync/constants.ts'

const port = 5173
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
    { name: 'pixel', use: { ...devices['Pixel 7'] } },
    { name: 'iphone', use: { ...devices['iPhone 15'], browserName: 'chromium' } },
  ],
  webServer: [
    {
      command: `npm run dev -w @docs-hub/hub -- --port ${port} --strictPort`,
      url: `http://localhost:${port}`,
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
  ],
})
