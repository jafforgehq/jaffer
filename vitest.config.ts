import { defineConfig } from 'vitest/config';
import { SESSION_VARS } from './test/helpers/own-env';

// started from a Jaffer terminal, a run would otherwise inherit its variables, the real JAFFER_HOME among them
for (const k of SESSION_VARS) delete process.env[k];

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['test/e2e/**', 'test/electron/**'],
    environment: 'node',
    testTimeout: 20_000,
    hookTimeout: 20_000,
    pool: 'forks',
    // the kill switch: no test, and no daemon or CLI a test starts (they inherit it), can ever run the real launchctl
    env: { JAFFER_NO_LAUNCHCTL: '1' },
  },
});
