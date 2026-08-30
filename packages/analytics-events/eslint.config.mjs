import base from '@nexora/eslint-config';

/** ESLint for `@nexora/analytics-events`. Base config: no React, no JSX. */
export default [
  ...base,
  {
    ignores: ['dist/**'],
  },
];
