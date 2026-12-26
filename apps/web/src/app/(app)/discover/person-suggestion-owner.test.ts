import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

const owner = { userId: 'owner', binding: 'session' };
const person = {
  userId: 'target',
  handle: 'fixture-person',
  displayName: 'Fixture person',
  verified: false,
};
const recommendation = { candidateId: 'target', domain: 'PEOPLE' as const, score: 1 };
type Result = { ok: boolean; pending?: boolean; changed?: boolean; code?: string };
function mount(result: Result, ownerProof = true) {
  const exports: Record<string, unknown> = {};
  const follow = vi.fn(() => Promise.resolve(result)),
    dismiss = vi.fn(() => Promise.resolve({ ok: true })),
    track = vi.fn();
  const slots: unknown[] = [];
  let index = 0;
  const effects = new Set<number>();
  let work: Promise<void> | undefined;
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({ children, href }: { children: ReactNode; href: string }) =>
        createElement('a', { href }, children),
    },
    react: {
      useState(initial: unknown) {
        const k = index++;
        if (!(k in slots)) slots[k] = initial;
        return [
          slots[k],
          (value: unknown) => {
            slots[k] = value;
          },
        ];
      },
      useRef(initial: unknown) {
        const k = index++;
        if (!(k in slots)) slots[k] = { current: initial };
        return slots[k];
      },
      useEffect(run: () => unknown) {
        const k = index++;
        if (!effects.has(k)) {
          effects.add(k);
          run();
        }
      },
      useTransition() {
        return [
          false,
          (fn: () => Promise<void>) => {
            work = fn();
          },
        ];
      },
    },
    '@/lib/recommendations': { reasonSentence: () => null },
    './discover-actions': { followFromSuggestion: follow, dismissPerson: dismiss },
    '../settings/security/step-up-actions': {
      verifyCurrentStepUpScope: () => Promise.resolve({ ok: ownerProof }),
    },
    '../Avatar': { Avatar: () => jsx('span', { children: 'avatar' }) },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../../_analytics/AnalyticsProvider': { useAnalytics: () => ({ track }) },
  };
  const output = ts.transpileModule(
    readFileSync(new URL('./PersonSuggestion.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText;
  const load = compileFunction(output, ['exports', 'require', 'window']) as (
    target: typeof exports,
    find: (name: string) => unknown,
    window: unknown,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in dependencies)) throw Error('Unknown dependency ' + name);
      return dependencies[name];
    },
    { location: { pathname: '/discover' } },
  );
  const Component =
    exports.PersonSuggestion as typeof import('./PersonSuggestion').PersonSuggestion;
  const render = () => {
    index = 0;
    return Component({ recommendation, person, domain: 'PEOPLE', owner });
  };
  type Props = { children?: ReactNode; onClick?: () => void; 'aria-label'?: string };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  const click = (kind: 'follow' | 'dismiss') => {
    const button = elements(render()).find(
      (row) =>
        row.type === 'button' &&
        (kind === 'follow'
          ? row.props.children === 'tags.follow'
          : row.props['aria-label'] === 'discover.notInterestedIn'),
    );
    button?.props.onClick?.();
  };
  return {
    follow,
    dismiss,
    track,
    click,
    settle: () => work,
    html: () => renderToStaticMarkup(render()),
  };
}
it('one exact pending transition changes row and tracks only confirmed action, dismissal remains separately explicit', async () => {
  const t = mount({ ok: true, pending: true, changed: true });
  t.click('follow');
  t.click('follow');
  await t.settle();
  expect(t.follow).toHaveBeenCalledExactlyOnceWith(owner, 'PEOPLE', 'target');
  expect(t.html()).toContain('onboarding.requested');
  expect(t.track).toHaveBeenCalledExactlyOnceWith('follow_created', {
    targetUserId: 'target',
    source: 'suggestion',
    requiredApproval: true,
  });
  t.click('dismiss');
  t.click('dismiss');
  await t.settle();
  expect(t.dismiss).toHaveBeenCalledExactlyOnceWith(owner, 'PEOPLE', 'target');
  expect(t.html()).toContain('discover.hidden');
});
it('already requested current owner shows receipt without inventing follow-created analytics', async () => {
  const t = mount({ ok: true, pending: true, changed: false });
  t.click('follow');
  await t.settle();
  expect(t.html()).toContain('onboarding.requested');
  expect(t.track).not.toHaveBeenCalled();
});
it('uncertain or stale owner result hides row and offers read-only review without repeating or analytics', async () => {
  for (const t of [
    mount({ ok: false, code: 'SUGGESTION_REVIEW' }),
    mount({ ok: true, pending: false, changed: true }, false),
  ]) {
    t.click('follow');
    await t.settle();
    expect(t.html()).toContain('discover.reviewSuggestions');
    expect(t.html()).not.toContain('Fixture person');
    expect(t.track).not.toHaveBeenCalled();
    t.click('follow');
    expect(t.follow).toHaveBeenCalledTimes(1);
  }
});
