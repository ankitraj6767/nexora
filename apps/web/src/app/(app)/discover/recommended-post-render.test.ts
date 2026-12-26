import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { PostView } from '@/lib/types';
const owner = { userId: 'owner', binding: 'session' };
const post = { id: 'fixture-post' } as PostView;
function mount(result: { ok: boolean }, proof = true) {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  let i = 0,
    work: Promise<void> | undefined;
  const signal = vi.fn(() => Promise.resolve(result));
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const at = i++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] = value;
          },
        ];
      },
      useRef(initial: unknown) {
        const at = i++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useEffect: () => undefined,
      useTransition() {
        return [
          false,
          (fn: () => Promise<void>) => {
            work = fn();
          },
        ];
      },
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../PostCard': { PostCard: () => jsx('div', { children: 'Authorized post body' }) },
    './discover-actions': { notInterestedInPost: signal },
    '../settings/security/step-up-actions': {
      verifyCurrentStepUpScope: () => Promise.resolve({ ok: proof }),
    },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./RecommendedPost.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText;
  const load = compileFunction(code, ['exports', 'require', 'window']) as (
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
  const component = exports.RecommendedPost as typeof import('./RecommendedPost').RecommendedPost;
  const render = () => {
    i = 0;
    return component({ post, owner });
  };
  type Props = { children?: ReactNode; onClick?: () => void };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  return {
    signal,
    click: () =>
      elements(render())
        .find((row) => row.type === 'button')
        ?.props.onClick?.(),
    settle: () => work,
    html: () => renderToStaticMarkup(render()),
  };
}
it('keeps post until native current-owner receipt and ignores immediate duplicate click', async () => {
  const t = mount({ ok: true });
  t.click();
  t.click();
  expect(t.html()).toContain('Authorized post body');
  await t.settle();
  expect(t.signal).toHaveBeenCalledExactlyOnceWith(owner, 'fixture-post');
  expect(t.html()).toContain('discover.postNotInterestedDone');
  expect(t.html()).not.toContain('Authorized post body');
});
it('ambiguous or stale owner signal offers read-only review and does not invent suppression or replay', async () => {
  for (const t of [mount({ ok: false }), mount({ ok: true }, false)]) {
    t.click();
    await t.settle();
    expect(t.html()).toContain('discover.reviewSuggestions');
    expect(t.html()).not.toContain('discover.postNotInterestedDone');
    expect(t.html()).not.toContain('Authorized post body');
    t.click();
    expect(t.signal).toHaveBeenCalledTimes(1);
  }
});
