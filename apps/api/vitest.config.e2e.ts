import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    // Database suites inspect global platform totals; isolate files from each other.
    fileParallelism: false,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // Every test signs up a new account from the same address; sign-in limits have their own unit tests.
    env: { AUTH_RATE_LIMIT: 'off' },
  },
});
