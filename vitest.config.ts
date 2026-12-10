import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'packages', include: ['packages/*/src/**/*.test.ts'], environment: 'node' } },
      { test: { name: 'gate', include: ['apps/gate/src/**/*.test.ts'], environment: 'node' } },
      { test: { name: 'claude-hooks', include: ['.claude/hooks/**/*.test.mjs'], environment: 'node' } },
      'apps/hub/vitest.config.ts',
      { test: { name: 'tools', include: ['tools/*/src/**/*.test.ts'], environment: 'node' } },
    ],
  },
})
