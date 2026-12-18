import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'packages/*/src/**/*.test.ts', 'apps/runner/src/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    poolOptions: { forks: { execArgv: ['--disable-warning=ExperimentalWarning'] } },
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
