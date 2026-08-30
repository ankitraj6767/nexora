import eslintJs from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Base flat config for every TypeScript workspace in Nexora.
 *
 * Why this package exists at all
 * -----------------------------
 * `pnpm lint` had never worked. Both apps declared `"lint": "next lint"` with no ESLint dependency and
 * no config file, so `next lint` fell through to its interactive first-run setup — which prompts, which
 * means it hangs rather than fails in CI. CI therefore never ran it, `next build` printed "Skipping
 * linting", and the root `lint` script was one that could not pass. Three years of TypeScript with no
 * linter is the sort of gap that only shows up when somebody tries to use the command.
 *
 * Why a package rather than root devDependencies
 * ---------------------------------------------
 * pnpm does not hoist by default, so a devDependency at the workspace root is not resolvable from
 * `apps/web`. Putting the toolchain in a package that the apps depend on is the shape that actually
 * works, and it also means the ruleset is versioned and reviewed in one place instead of drifting
 * between two nearly-identical config files.
 *
 * Why flat config and not `.eslintrc` + `next lint`
 * ------------------------------------------------
 * `next lint` is deprecated in Next 15 and slated for removal, and it wraps ESLint in a way that hides
 * which rules are actually running. Calling `eslint` directly means the config is the whole truth, and
 * it removes the interactive-setup failure mode that caused this in the first place.
 *
 * Rule philosophy
 * ---------------
 * Type-aware rules are on. They cost a TypeScript program per run, which is slower, and they are the
 * only rules that can catch the class of bug worth catching here — a floating promise, an unawaited
 * mutation, a value narrowed to `any` by an unchecked cast. Brief §78 forbids `any` and forbids
 * suppressing type errors; without type-aware linting neither is enforceable.
 *
 * Everything below is an `error` rather than a `warn`. A warning in CI is a line of output nobody reads;
 * the repo either cares about a rule or should not enable it.
 */
export const base = tseslint.config(
  {
    // Applies to every config below. Kept as one ignore block because ESLint 9 merges `ignores` from
    // every object, and scattering them makes "why was this file linted?" unanswerable.
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/*.tsbuildinfo',
      '**/next-env.d.ts',
    ],
  },

  eslintJs.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,

  {
    languageOptions: {
      // Node globals for every file by default. Without these, `no-undef` reports `process`, `console`
      // and `fetch` as undefined in build scripts — which is what happened the first time this config ran
      // against a package that does not go through `eslint-config-next` (that config supplies globals of
      // its own, which is why the two Next apps did not show the problem).
      //
      // `es2024` covers the language built-ins; `nodeBuiltin` rather than `node` because the latter also
      // declares CommonJS globals such as `require` and `__dirname`, which do not exist in the `.mjs`
      // modules this repo actually uses and should therefore stay undefined.
      globals: {
        ...globals.es2024,
        ...globals.nodeBuiltin,
      },
      parserOptions: {
        // Resolves the nearest tsconfig for each linted file, so an app and a package each get their
        // own compiler settings without this config knowing where either lives.
        projectService: true,
        tsconfigRootDir: process.cwd(),
      },
    },
    rules: {
      // ---- brief §78: no `any`, no suppressed errors
      '@typescript-eslint/no-explicit-any': 'error',
      // A bare @ts-ignore hides a real type error forever. @ts-expect-error is allowed with a
      // description, because it fails the build once the underlying problem is fixed — so it cannot rot.
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-expect-error': 'allow-with-description',
          minimumDescriptionLength: 10,
        },
      ],
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',

      // ---- brief §78: do not swallow exceptions
      // A floating promise in a Server Action means a mutation whose failure nobody observes: the action
      // returns success and the write did not happen. This is the single most valuable rule here.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      'no-empty': ['error', { allowEmptyCatch: false }],
      // Empty arrow functions are allowed. A callback-taking helper such as `run(action, onSuccess)`
      // has legitimate call sites with nothing to do on success, and `() => {}` states that more
      // clearly than making the parameter optional and checking for it. An empty *named* function or
      // method is still an error, because that is usually an unfinished implementation.
      '@typescript-eslint/no-empty-function': ['error', { allow: ['arrowFunctions'] }],

      // ---- correctness
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'prefer-const': 'error',
      'no-var': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        // Leading underscore is the conventional "deliberately unused", and is needed for positional
        // parameters that must exist to reach a later one.
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-non-null-assertion': 'error',

      // Deliberately OFF. `interface` vs `type` is a genuine toss-up, this codebase has already settled
      // on `interface`, and turning it on flagged 43 existing declarations. Rewriting working code to
      // satisfy a style preference introduced with the linter is diff noise with no correctness benefit,
      // and it would bury the handful of findings that do matter.
      '@typescript-eslint/consistent-type-definitions': 'off',

      // ---- formatting is Prettier's job, not the linter's
      // Enabling stylistic rules here would produce two tools with opinions about the same characters,
      // and the conflict surfaces as a file that fails whichever ran second.
      '@typescript-eslint/no-extra-non-null-assertion': 'error',
    },
  },

);

/**
 * Exemptions that must be the LAST entries in the composed config.
 *
 * Flat config resolves by order: for a given file, later objects override earlier ones. So these cannot
 * live inside `base` — `next.mjs` spreads `base` and then spreads `eslint-config-next`, which applies to
 * every file and would re-enable type-aware rules on the very files exempted here.
 *
 * That is not hypothetical. Keeping them in `base` is what produced the first failure of this config:
 * ESLint crashed trying to type-check `eslint.config.mjs`, which belongs to no tsconfig program, with the
 * unhelpful message "you have used a rule which requires type information". Exported separately so both
 * entry points append them after everything else.
 */
export const tail = tseslint.config(
  {
    // Config and build scripts run in Node and are outside every tsconfig program, so type-aware rules
    // cannot apply. Disabled rather than the files being ignored, because they still benefit from the
    // rules that need no type information.
    files: [
      '**/*.config.{js,mjs,cjs,ts,mts}',
      '**/eslint.config.mjs',
      '**/scripts/**/*.{js,mjs,cjs}',
      '**/*.mjs',
    ],
    ...tseslint.configs.disableTypeChecked,
    rules: {
      // The spread above sets its own `rules` key. Declaring `rules` after it would REPLACE that object
      // rather than extend it, silently discarding every disable and leaving the type-aware rules on —
      // which is the second way this config failed before it worked. Merge, never overwrite.
      ...tseslint.configs.disableTypeChecked.rules,
      'no-console': 'off',
      // A config file's whole job is to export a literal. Naming it first to satisfy a lint rule adds a
      // variable nobody reads.
      'import/no-anonymous-default-export': 'off',
    },
  },

  {
    // Tests may reach into internals and may log.
    files: ['**/e2e/**/*.ts', '**/*.spec.ts', '**/*.test.ts', '**/*.spec.tsx', '**/*.test.tsx'],
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
);

export default [...base, ...tail];
