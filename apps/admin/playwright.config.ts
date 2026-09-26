import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright for the staff console.
 *
 * `workers: 1` and `fullyParallel: false`, for the same reason as `apps/web`: registration is rate
 * limited per IP and fails closed, and the suite clears the limiter between tests — which only works
 * if nothing else is registering concurrently. It matters more here, because several tests also grant
 * roles and clear the shared principal cache.
 *
 * Only a desktop project. The console is responsive and readable on a tablet, but it is a desktop tool
 * and there is no mobile-specific layout worth a second full run — unlike `apps/web`, where the rail
 * genuinely becomes a bottom nav.
 */
const WEB_PORT = Number(process.env.PLAYWRIGHT_ADMIN_PORT ?? 3201);
const WEB_URL = `http://localhost:${WEB_PORT}`;
const API_URL = process.env.NEXORA_API_URL ?? 'http://localhost:8080';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  /*
   * 90 seconds, not the 60 the web suite uses.
   *
   * A staff test enrols a TOTP factor and then signs in with one, and the server refuses a code it has
   * already accepted in the same 30-second step — so `freshTotpCode` may wait out most of a window
   * before the sign-in can proceed. 60 seconds leaves that with almost no headroom and turns a slow
   * API into a flake.
   */
  timeout: 90_000,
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
   * Starts only Next.js. Playwright cannot usefully own a Maven process that needs a migrated
   * database, so the API must already be running — the same contract as the web suite.
   *
   * A production build rather than `next dev`, so the bundle under test is the one that would ship.
   *
   * NEXORA_ADMIN_COOKIE_SECURE=false because the suite runs over plain HTTP. `NODE_ENV=test` would not
   * work: `next build` inlines it, which is the defect `lib/session.ts` documents.
   */
  webServer: {
    command: `pnpm build && pnpm start --port ${WEB_PORT}`,
    url: WEB_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      NEXORA_API_URL: API_URL,
      NEXORA_ADMIN_COOKIE_SECURE: 'false',
      // The API's local profile default, so the suite exercises the real client-address path.
      NEXORA_EDGE_BFF_SHARED_SECRET:
        process.env.NEXORA_EDGE_BFF_SHARED_SECRET ?? 'nexora_edge_bff_secret_local_only',
    },
  },
});
