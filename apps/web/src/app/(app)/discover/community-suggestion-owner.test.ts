import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import {
  viewerStanding,
  memberCountLabel,
  visibilityExplanation,
  visibilityLabel,
} from '@/lib/communities';
const owner = { userId: 'owner', binding: 'session' };
const community = {
  id: 'community',
  slug: 'fixture-community',
  name: 'Fixture community',
  visibility: 'PUBLIC' as const,
  ownerId: 'owner2',
  memberCount: 1,
  postCount: 0,
  approvalRequired: false,
  postApprovalRequired: false,
  memberInviteEnabled: true,
  viewerRequestPending: false,
  viewerBanned: false,
  canRead: true,
  quarantined: false,
  createdAt: '2026-12-26T00:00:00Z',
};
const recommendation = { candidateId: 'community', domain: 'COMMUNITIES' as const, score: 1 };
type Result = { ok: boolean; state?: 'JOINED' | 'REQUESTED'; changed?: boolean; code?: string };
function mount(result: Result, proof = true) {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  let index = 0,
    work: Promise<void> | undefined;
  const join = vi.fn(() => Promise.resolve(result)),
    dismiss = vi.fn(() => Promise.resolve({ ok: true }));
  const effects = new Map<number, unknown[]>();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({ children, href }: { children: ReactNode; href: string }) =>
        createElement('a', { href }, children),
    },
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
      useEffect(run: () => unknown, deps: unknown[]) {
        const at = index++;
        const old = effects.get(at);
        if (old && deps.every((v, i) => v === old[i])) return;
        effects.set(at, deps);
        run();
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
    '@/lib/communities': {
      viewerStanding,
      memberCountLabel,
      visibilityExplanation,
      visibilityLabel,
    },
    '@/lib/recommendations': { reasonSentence: () => null },
    './discover-actions': { joinSuggestedCommunity: join, dismissSuggestedCommunity: dismiss },
    '../settings/security/step-up-actions': {
      verifyCurrentStepUpScope: () => Promise.resolve({ ok: proof }),
    },
    '../Avatar': { Avatar: () => jsx('span', { children: 'avatar' }) },
    '@/i18n/client': { useT: () => (key: string) => key },
  };
  const source = ts.transpileModule(
    readFileSync(new URL('./CommunitySuggestion.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText;
  const load = compileFunction(source, ['exports', 'require', 'window']) as (
    target: typeof exports,
    find: (name: string) => unknown,
    window: unknown,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error('Unknown dependency ' + name);
      return deps[name];
    },
    { location: { pathname: '/discover' } },
  );
  const component =
    exports.CommunitySuggestion as typeof import('./CommunitySuggestion').CommunitySuggestion;
  const render = () => {
    index = 0;
    return component({ recommendation, community, owner });
  };
  type Props = { children?: ReactNode; onClick?: () => void; 'aria-label'?: string };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  const click = (kind: 'join' | 'dismiss') =>
    elements(render())
      .find(
        (row) =>
          row.type === 'button' &&
          (kind === 'join'
            ? row.props.children === 'onboarding.join'
            : row.props['aria-label'] === 'discover.notInterestedIn'),
      )
      ?.props.onClick?.();
  return { join, dismiss, click, settle: () => work, html: () => renderToStaticMarkup(render()) };
}
it('only exact native requested receipt settles one explicit join; dismissal is independently confirmed', async () => {
  const t = mount({ ok: true, state: 'REQUESTED', changed: true });
  t.click('join');
  t.click('join');
  await t.settle();
  expect(t.join).toHaveBeenCalledExactlyOnceWith(owner, 'community');
  expect(t.html()).toContain('onboarding.requested');
  t.click('dismiss');
  t.click('dismiss');
  await t.settle();
  expect(t.dismiss).toHaveBeenCalledExactlyOnceWith(owner, 'community');
  expect(t.html()).toContain('discover.hidden');
});
it('uncertain or stale owner join suppresses identity and offers read-only review, no replay', async () => {
  for (const t of [
    mount({ ok: false, code: 'SUGGESTION_REVIEW' }),
    mount({ ok: true, state: 'JOINED', changed: true }, false),
  ]) {
    t.click('join');
    await t.settle();
    expect(t.html()).toContain('discover.reviewSuggestions');
    expect(t.html()).not.toContain('Fixture community');
    t.click('join');
    expect(t.join).toHaveBeenCalledTimes(1);
  }
});
