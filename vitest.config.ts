import { defineConfig } from 'vitest/config'

/** On a busy computer the default of 5 s fails tests that are fine. */
const timeouts = { testTimeout: 30_000, hookTimeout: 30_000 }

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'packages', include: ['packages/*/src/**/*.test.ts'], environment: 'node', ...timeouts } },
      {
        test: {
          name: 'gate',
          include: ['apps/gate/src/**/*.test.ts'],
          exclude: ['apps/gate/src/server/**'],
          environment: 'node',
          ...timeouts,
        },
      },
      'apps/gate/vitest.config.ts',
      { test: { name: 'claude-hooks', include: ['.claude/hooks/**/*.test.mjs'], environment: 'node', ...timeouts } },
      'apps/hub/vitest.config.ts',
      { test: { name: 'hub-web', include: ['apps/hub/src/**/*.test.ts'], environment: 'node', ...timeouts } },
      { test: { name: 'tools', include: ['tools/*/src/**/*.test.ts'], environment: 'node', ...timeouts } },
    ],
  },
})
