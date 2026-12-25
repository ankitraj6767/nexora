import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { GuideResult } from './onboarding-actions';

function loadFile(
  file: string,
  exports: Record<string, unknown>,
  deps: Record<string, unknown>,
  window: unknown,
) {
  const output = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    exports: Record<string, unknown>,
    require: (name: string) => unknown,
    window: unknown,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw new Error('Unexpected dependency ' + name);
      return deps[name];
    },
    window,
  );
}
it('navigates only when a confirmed link is committed and retains a no-replay ordinary href', () => {
  const assign = vi.fn();
  const ref: { current: string | null } = { current: null };
  let effect: () => void = () => undefined;
  const exports: Record<string, unknown> = {};
  loadFile(
    './ConfirmedGuideLink.tsx',
    exports,
    {
      'react/jsx-runtime': { Fragment, jsx, jsxs },
      react: {
        useRef: () => ref,
        useEffect: (callback: () => void) => {
          effect = callback;
        },
      },
    },
    { location: { assign } },
  );
  const link = (
    exports.ConfirmedGuideLink as typeof import('./ConfirmedGuideLink').ConfirmedGuideLink
  )({ destination: '/onboarding/photo', label: 'Continue', className: 'nx-btn-primary' });
  expect(link.type).toBe('a');
  expect((link as ReactElement<{ href: string }>).props.href).toBe('/onboarding/photo');
  expect(assign).not.toHaveBeenCalled();
  effect();
  effect();
  expect(assign).toHaveBeenCalledExactlyOnceWith('/onboarding/photo');
});

it('unconfirmed and failed advance states do not mount a navigation link', () => {
  const exports: Record<string, unknown> = {};
  const link = () => null;
  let state: GuideResult | null = null;
  const advance = vi.fn();
  const finish = vi.fn();
  loadFile(
    './OnboardingAdvance.tsx',
    exports,
    {
      'react/jsx-runtime': { Fragment, jsx, jsxs },
      react: { useActionState: () => [state, vi.fn(), false] },
      './onboarding-actions': { advanceGuide: advance, finishGuide: finish },
      './ConfirmedGuideLink': { ConfirmedGuideLink: link },
    },
    {},
  );
  const component =
    exports.OnboardingAdvance as typeof import('./OnboardingAdvance').OnboardingAdvance;
  const render = () =>
    component({ step: 'done', label: 'Go to feed', className: 'nx-btn-primary' }) as ReactElement<{
      destination?: string;
    }>;
  expect(render().type).toBe('form');
  state = { ok: false, error: 'Unavailable' };
  expect(render().type).toBe('form');
  state = { ok: true, next: '/feed' };
  const confirmed = render();
  expect(confirmed.type).toBe(link);
  expect(confirmed.props.destination).toBe('/feed');
  expect(advance).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});
