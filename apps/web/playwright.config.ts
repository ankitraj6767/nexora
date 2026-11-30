import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests for the web app, against a real API.
 *
 * <h2>No mocking, deliberately</h2>
 * These tests talk to a running Spring Boot API backed by real PostgreSQL and Redis. Mocking the
 * network here would test that the components render a fixture — which is the one thing that was
 * never in doubt. The interesting failures live in the seams: a cookie that is not sent, a cursor
 * that is misread, a field the server renamed. A mock reproduces none of them and passes forever
 * while the product is broken.
 *
 * The cost is that these are slow and need infrastructure. That is the right trade for a suite of
 * this size; it is the wrong trade at a thousand tests, and the answer then is fewer of these plus
 * component tests, not mocked E2E.
 *
 * <h2>Prerequisites</h2>
 * The API must already be running, because Playwright cannot usefully own a Maven process that
 * needs a database migrated first. `webServer` starts only the Next.js app.
 *
 *   scripts/dev-up.sh                 # Postgres, Redis
 *   cd backend/api && mvn spring-boot:run
 *   pnpm --filter @nexora/web test:e2e
 */

const WEB_PORT = Number(process.env.PLAYWRIGHT_WEB_PORT ?? 3100);
/**
 * An already-deployed web app to test instead of a local build — deploy.yml sets it to staging and
 * runs only the `@critical` subset (signed-out journeys; everything else needs the API log, Redis and
 * psql, which a deployed environment does not expose). When set, `webServer` is skipped entirely:
 * starting a local build would test the wrong thing.
 */
const EXTERNAL_BASE_URL = process.env.PLAYWRIGHT_BASE_URL?.replace(/\/+$/, '') || undefined;
const WEB_URL = EXTERNAL_BASE_URL ?? `http://localhost:${WEB_PORT}`;
const API_URL = process.env.NEXORA_API_URL ?? 'http://localhost:8080';

export default defineConfig({
  testDir: './e2e',

  // Registration is rate limited per IP, fail-closed, at 3 per hour. Parallel workers all share the
  // runner's IP, so they would exhaust that limiter and fail on setup rather than on any assertion.
  // The suite clears the limiter between tests, which only works if one test runs at a time.
  workers: 1,
  fullyParallel: false,

  // A failing assertion here means the product is broken; a retry would only hide a flake that is
  // itself worth knowing about. CI retries once, because a genuinely flaky infrastructure start is
  // more likely there than locally.
  retries: process.env.CI ? 1 : 0,

  // Fails the run if a test is left focused with .only. Without this a PR can go green having run
  // one test.
  forbidOnly: Boolean(process.env.CI),

  timeout: 45_000,
  expect: { timeout: 10_000 },

  reporter: process.env.CI ? [['github'], ['list']] : [['list']],

  use: {
    baseURL: WEB_URL,
    // Traces and screenshots only for a failure. Keeping them for passes fills the artefact store
    // with recordings nobody watches.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // The product is mobile-first, and the layout genuinely differs below `lg` — the desktop rail
      // is replaced by bottom navigation. Testing only a desktop viewport would leave that whole
      // branch unexercised.
      name: 'mobile',
      use: { ...devices['Pixel 7'] },
    },
  ],

  webServer: EXTERNAL_BASE_URL
    ? undefined
    : {
        // A production build, not `next dev`. Dev-mode React double-invokes effects and serves
        // unminified output, so a test suite against it verifies a bundle that is never shipped.
        // Run the same standalone entry point as the container. `next start` does not support
        // output: 'standalone' and can diverge from the deployed artifact.
        command:
          'pnpm build && node scripts/prepare-playwright-standalone.mjs && node .next/standalone/apps/web/server.js',
        url: WEB_URL,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,

        // Forward the Next.js server's own output. Without this, an error thrown during a Server
        // Component render is invisible: the browser gets a redirect or an error boundary and the test
        // reports a wrong-looking page with no cause attached. This is how the refresh-during-render
        // bug stayed hidden.
        stdout: 'pipe',
        stderr: 'pipe',

        env: {
          // Keep the existing localhost origin used by the browser, including passkey tests.
          HOSTNAME: 'localhost',
          PORT: String(WEB_PORT),
          NEXORA_API_URL: API_URL,

          // Cookies must not be marked `Secure` here, because the suite runs over plain HTTP.
          //
          // Setting NODE_ENV=test does not achieve that. `next build` inlines `process.env.NODE_ENV`
          // as a literal, so anything derived from it is frozen at build time — the built output
          // contained `secure:!0` outright, with the runtime value ignored. This variable is an
          // ordinary server-side one and is genuinely read per request.
          NEXORA_COOKIE_SECURE: 'false',
          // The API's local profile default. A production build only asserts client addresses when this is
          // set, so without it the suite would exercise the degraded one-address path instead of the real one.
          NEXORA_EDGE_BFF_SHARED_SECRET:
            process.env.NEXORA_EDGE_BFF_SHARED_SECRET ?? 'nexora_edge_bff_secret_local_only',
        },
      },
});
