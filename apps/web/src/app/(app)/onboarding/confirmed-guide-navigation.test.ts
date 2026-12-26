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

function guideFixture(result: GuideResult, proof = true, step: 'done' | 'people' = 'done') {
  const exports: Record<string, unknown> = {};
  const link = () => null;
  const slots: unknown[] = [];
  let index = 0;
  const effects = new Set<number>();
  const advance = vi.fn(() => Promise.resolve(result)),
    finish = vi.fn(() => Promise.resolve(result));
  const track = vi.fn();
  let work: Promise<void> | undefined;
  loadFile(
    './OnboardingAdvanceClient.tsx',
    exports,
    {
      'react/jsx-runtime': { Fragment, jsx, jsxs },
      react: {
        useState(initial: unknown) {
          const at = index++;
          if (!(at in slots)) slots[at] = initial;
          return [
            slots[at],
            (value: unknown) => {
              slots[at] = value;
            },
          ];
        },
        useRef(initial: unknown) {
          const at = index++;
          if (!(at in slots)) slots[at] = { current: initial };
          return slots[at];
        },
        useEffect(run: () => unknown) {
          const at = index++;
          if (!effects.has(at)) {
            effects.add(at);
            run();
          }
        },
        useTransition() {
          return [
            false,
            (callback: () => Promise<void>) => {
              work = callback();
            },
          ];
        },
      },
      '@/i18n/client': { useT: () => (key: string) => key },
      '@/app/_analytics/AnalyticsProvider': { useAnalytics: () => ({ track }) },
      '@/lib/onboarding': { WEB_ONBOARDING: [{ key: 'welcome', href: '/onboarding', steps: [1] }] },
      '../settings/security/step-up-actions': {
        verifyCurrentStepUpScope: () => Promise.resolve({ ok: proof }),
      },
      './onboarding-actions': { advanceGuide: advance, finishGuide: finish },
      './ConfirmedGuideLink': { ConfirmedGuideLink: link },
    },
    { location: { pathname: '/onboarding/done' } },
  );
  const component =
    exports.OnboardingAdvanceClient as typeof import('./OnboardingAdvanceClient').OnboardingAdvanceClient;
  const owner = { userId: 'owner', binding: 'binding' };
  const render = (offset = 0, skipped = false) => {
    index = offset;
    return component({
      owner,
      step,
      skipped,
      label: 'Go to feed',
      className: 'nx-btn-primary',
    }) as ReactElement<{
      destination?: string;
      onSubmit?: (e: { preventDefault: () => void }) => void;
      children?: unknown;
    }>;
  };
  function submit() {
    render().props.onSubmit?.({ preventDefault: vi.fn() });
  }
  const secondSubmit = () => render(100, true).props.onSubmit?.({ preventDefault: vi.fn() });
  return { render, submit, secondSubmit, settle: () => work, link, advance, finish, track, owner };
}
it('only confirmed current own finish navigates, duplicate submit does not replay and telemetry bit tracks once', async () => {
  const test = guideFixture({ ok: true, next: '/feed', newlyCompleted: true });
  expect(test.render().type).toBe('form');
  test.submit();
  test.submit();
  await test.settle();
  const result = test.render();
  expect(result.type).toBe(test.link);
  expect(result.props.destination).toBe('/feed');
  expect(test.finish).toHaveBeenCalledExactlyOnceWith(test.owner);
  expect(test.track).toHaveBeenCalledExactlyOnceWith('onboarding_completed', {});
  expect(test.advance).not.toHaveBeenCalled();
});
it('unconfirmed or stale owner finish never mounts link or emits analytics; review does not replay', async () => {
  for (const fixture of [
    guideFixture({ ok: false, error: 'Unavailable' }),
    guideFixture({ ok: true, next: '/feed', newlyCompleted: true }, false),
  ]) {
    fixture.submit();
    await fixture.settle();
    expect(fixture.render().type).toBe('form');
    fixture.submit();
    expect(fixture.finish).toHaveBeenCalledTimes(1);
    expect(fixture.track).not.toHaveBeenCalled();
  }
});
it('already completed receipt navigates but does not invent newly-completed telemetry', async () => {
  const test = guideFixture({ ok: true, next: '/feed', newlyCompleted: false });
  test.submit();
  await test.settle();
  expect(test.render().type).toBe(test.link);
  expect(test.track).not.toHaveBeenCalled();
});

it('separate Skip and Continue controls share one owner step attempt', async () => {
  const test = guideFixture({ ok: true, next: '/onboarding/communities' }, true, 'people');
  test.submit();
  test.secondSubmit();
  await test.settle();
  expect(test.advance).toHaveBeenCalledExactlyOnceWith(test.owner, 'people', false, false);
  expect(test.finish).not.toHaveBeenCalled();
});
