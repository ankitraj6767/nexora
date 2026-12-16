import { isAbsolute, join } from 'node:path';
import { defineConfig } from '@playwright/test';

const web = 'http://127.0.0.1:3212';
const fixture = 'http://127.0.0.1:8212';
const scratch = process.env.NEXORA_COMMENT_RECOVERY_SCRATCH;
if (!scratch || !isAbsolute(scratch)) {
  throw new Error('An isolated comment recovery scratch directory is required.');
}

// Candidate-only consumer fault test. The normal browser suites keep their real backend.
export default defineConfig({
  testDir: './qa-comment-recovery',
  outputDir: join(scratch, 'results'),
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 45_000,
  reporter: [['dot']],
  use: {
    baseURL: web,
    browserName: 'chromium',
    locale: 'en-US',
    serviceWorkers: 'block',
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  webServer: [
    {
      command: 'node qa-comment-recovery/fixture.mjs',
      url: fixture + '/fixture/health',
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'ignore',
    },
    {
      // Reuse the exact standalone output from the required browser job. Do not rebuild or bypass it.
      command: 'node .next/standalone/apps/web/server.js',
      url: web + '/login',
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'ignore',
      env: {
        HOSTNAME: '127.0.0.1',
        PORT: '3212',
        NEXORA_API_URL: fixture,
        NEXORA_COOKIE_SECURE: 'false',
        NEXT_TELEMETRY_DISABLED: '1',
        NO_PROXY: '127.0.0.1,localhost',
      },
    },
  ],
});
