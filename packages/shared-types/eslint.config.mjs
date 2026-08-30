import base from '@nexora/eslint-config';

/** ESLint for `@nexora/shared-types`. No React, no DOM, so the base config rather than the Next one. */
export default [
  ...base,
  {
    ignores: ['dist/**'],
  },
];
