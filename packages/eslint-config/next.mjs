import { FlatCompat } from '@eslint/eslintrc';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import tseslint from 'typescript-eslint';

import { base, tail } from './index.mjs';

/**
 * Flat config for the two Next.js apps.
 *
 * Why FlatCompat is here
 * ---------------------
 * `eslint-config-next` is still published in eslintrc format, so it cannot be spread into a flat config
 * directly. `FlatCompat` is the officially supported bridge and is what Next's own flat-config
 * documentation uses. It is a shim and it will be removed when that package ships native flat config —
 * noted so nobody mistakes it for something we chose.
 *
 * What `next/core-web-vitals` actually buys
 * ----------------------------------------
 * The rules that catch the mistakes brief §84 cares about: an `<img>` where `next/image` belongs, a
 * synchronous script that blocks paint, a bare `<a>` for internal navigation that throws away client-side
 * routing. These are performance defects that no type checker can see and that do not fail any test.
 *
 * Why accessibility rules are errors and not warnings
 * -------------------------------------------------
 * Brief §40 requires WCAG contrast, screen-reader labels and keyboard navigation, and `apps/web` already
 * has an accessibility Playwright spec. A linter catches a missing label at the moment it is typed, which
 * is far cheaper than a failing browser test — but only if it fails the build. `jsx-a11y`'s recommended
 * set defaults to warnings, so it is promoted here.
 *
 * This does not make the product WCAG compliant, and must not be described as doing so: full validation
 * needs manual testing with assistive technology and expert review. It removes a category of obvious
 * defect, which is a different and smaller claim.
 */
const compat = new FlatCompat({ baseDirectory: process.cwd() });

export const next = tseslint.config(
  ...base,

  // eslint-config-next brings the React, hooks and Next-specific rules.
  ...compat.extends('next/core-web-vitals'),

  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'jsx-a11y': jsxA11y },
    rules: {
      ...jsxA11y.configs.recommended.rules,

      // Promoted from the recommended set's warnings. Each one is a real barrier rather than a style
      // preference: an unlabelled control is unusable with a screen reader, and a click handler on a
      // non-interactive element is unreachable by keyboard.
      'jsx-a11y/alt-text': 'error',
      'jsx-a11y/anchor-has-content': 'error',
      'jsx-a11y/anchor-is-valid': 'error',
      'jsx-a11y/aria-props': 'error',
      'jsx-a11y/aria-role': 'error',
      // depth 4, not the default 2. A styled radio row is `<label><input/><span><span>text</span></span></label>`,
      // which puts the accessible text three levels down — the rule's default search gives up before
      // reaching it and reports a label that is in fact correctly associated and correctly labelled.
      // Raising the depth removes the false positive without loosening what the rule actually checks.
      'jsx-a11y/label-has-associated-control': ['error', { depth: 4 }],
      'jsx-a11y/no-autofocus': 'error',
      'jsx-a11y/click-events-have-key-events': 'error',
      'jsx-a11y/no-noninteractive-element-interactions': 'error',
      'jsx-a11y/interactive-supports-focus': 'error',
      'jsx-a11y/heading-has-content': 'error',
      'jsx-a11y/html-has-lang': 'error',
    },
  },

  {
    // Server Actions and route handlers are async by nature and frequently return `Promise<void>` to a
    // form. `no-misused-promises` flags a `<form action={serverAction}>` as passing a promise-returning
    // function to a void position, which is exactly the supported React pattern — so the checksVoidReturn
    // half is disabled for them while the floating-promise rule, which is the one that catches a lost
    // mutation, stays on.
    files: ['**/app/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
    },
  },

  {
    /**
     * `autoFocus` is permitted on the authentication screens and nowhere else.
     *
     * This is a judgement, not a blanket exemption, and the distinction is the page's purpose. The
     * accessibility objection to `autoFocus` is that it moves focus before a screen reader has finished
     * announcing the page, so the user is dropped into a field without knowing what surrounds it. On a
     * sign-in, register, verify or OTP screen there is nothing else to announce — the page exists to
     * collect that one value, focus is where the user was going anyway, and skipping a tab press is a real
     * benefit on a form people fill in repeatedly.
     *
     * On a content page the objection stands, which is why `CommentThread` had its two uses removed rather
     * than being added here: yanking focus into a reply box on a page full of posts is precisely the
     * disorientation the rule describes.
     */
    files: ['**/app/(auth)/**/*.{ts,tsx}'],
    rules: {
      'jsx-a11y/no-autofocus': 'off',
    },
  },

  // LAST, deliberately. `eslint-config-next` above applies to every file, so the type-checking
  // exemptions have to come after it or they are silently overridden. See `tail`'s javadoc.
  ...tail,
);

export default next;
