import next from '@nexora/eslint-config/next';

/**
 * ESLint for `apps/creator-studio`.
 *
 * The ruleset lives in `@nexora/eslint-config` so this app cannot drift from `apps/web` and
 * `apps/admin`. Anything added here is an app-specific exception and should say why.
 */
export default [
  ...next,
  {
    ignores: ['.next/**', 'next-env.d.ts', 'playwright-report/**', 'test-results/**'],
  },
];
