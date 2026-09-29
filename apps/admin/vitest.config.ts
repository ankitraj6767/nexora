import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
/**
 * Unit tests for the pure helpers in `src/lib`.
 *
 * Deliberately narrow. Anything that renders, reads a cookie or talks to the API belongs in the Playwright
 * suite (`e2e/`), against the real server — see `playwright.config.ts` for why that suite does not mock.
 * What lives here is the logic a console run exercises only indirectly and a failing assertion explains
 * badly: id and date validation, the open-redirect guard on the sign-in return, `FormData` coercion rules,
 * the proxy-chain address ladder, and the pill and label mappings a reviewer reads.
 *
 * A module that imports `next/*` (`api.ts`, `session.ts`, `action-result.ts`, `metrics.ts`) is not
 * imported here at all; its pure parts are covered through the modules it delegates to.
 *
 * Node environment, no DOM. A module that needs `window` stubs exactly the globals it reads, so a test
 * cannot pass by accident against a full DOM implementation the production code never sees on the server.
 */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Every test restores what it stubs; this is the backstop for one that forgets.
    unstubGlobals: true,
    restoreMocks: true,
  },
});
