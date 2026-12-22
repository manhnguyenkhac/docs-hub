import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'packages', include: ['packages/*/src/**/*.test.ts'], environment: 'node' } },
      {
        test: {
          name: 'gate',
          include: ['apps/gate/src/**/*.test.ts'],
          exclude: ['apps/gate/src/server/**'],
          environment: 'node',
        },
      },
      'apps/gate/vitest.config.ts',
      { test: { name: 'claude-hooks', include: ['.claude/hooks/**/*.test.mjs'], environment: 'node' } },
      'apps/hub/vitest.config.ts',
      { test: { name: 'hub-web', include: ['apps/hub/src/**/*.test.ts'], environment: 'node' } },
      { test: { name: 'tools', include: ['tools/*/src/**/*.test.ts'], environment: 'node' } },
    ],
  },
})
