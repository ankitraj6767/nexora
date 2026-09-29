import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright for Creator Studio. Mirrors `apps/admin/playwright.config.ts`.
 *
 * `workers: 1` and `fullyParallel: false`, for the same reason as the other suites: registration is rate
 * limited per IP and fails closed, and the helpers clear the limiter between tests — which only works if nothing
 * else is registering concurrently. Several tests also grant the CREATOR role and clear the principal cache.
 *
 * Only a desktop project. The studio is responsive (the rail becomes a strip below `md`), but it is a desk tool
 * and the mobile strip is the same links.
 */
const WEB_PORT = Number(process.env.PLAYWRIGHT_STUDIO_PORT ?? 3301);
const WEB_URL = `http://localhost:${WEB_PORT}`;
const API_URL = process.env.NEXORA_API_URL ?? 'http://localhost:8080';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  // 60 seconds, the web suite's budget: no TOTP step to wait out here, but account setup reads a mailed code.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  /*
   * Starts only Next.js. The API must already be running against a migrated database — the same contract as the
   * web and admin suites.
   *
   * A production build rather than `next dev`, so the bundle under test is the one that would ship.
   * NEXORA_CREATOR_COOKIE_SECURE=false because the suite runs over plain HTTP (see `lib/session.ts`).
   */
  webServer: {
    command: `pnpm build && pnpm start --port ${WEB_PORT}`,
    url: `${WEB_URL}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      NEXORA_API_URL: API_URL,
      NEXORA_CREATOR_COOKIE_SECURE: 'false',
      // The API's local profile default, so the suite exercises the real client-address path.
      NEXORA_EDGE_BFF_SHARED_SECRET:
        process.env.NEXORA_EDGE_BFF_SHARED_SECRET ?? 'nexora_edge_bff_secret_local_only',
    },
  },
});
