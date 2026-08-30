import base from '@nexora/eslint-config';

/**
 * ESLint for `@nexora/design-tokens`.
 *
 * The base config rather than the Next one: this package emits tokens and a Tailwind preset, and imports
 * neither React nor the DOM.
 *
 * Its `lint` script previously ran `tsc --noEmit`, which is what `typecheck` already does — so `pnpm lint`
 * reported success here while linting nothing. That is now a real lint.
 */
export default [
  ...base,
  {
    ignores: ['dist/**'],
  },
];
