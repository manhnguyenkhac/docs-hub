import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'packages', include: ['packages/*/src/**/*.test.ts'], environment: 'node' } },
      { test: { name: 'gate', include: ['apps/gate/src/**/*.test.ts'], environment: 'node' } },
      'apps/hub/vitest.config.ts',
    ],
  },
})
