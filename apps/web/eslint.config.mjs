import next from '@nexora/eslint-config/next';

/**
 * ESLint for `apps/web`.
 *
 * The ruleset lives in `@nexora/eslint-config` so that this app and `apps/admin` cannot drift apart.
 * Anything added here is an app-specific exception and should say why.
 */
export default [
  ...next,
  {
    ignores: ['.next/**', 'next-env.d.ts', 'playwright-report/**', 'test-results/**'],
  },
];
