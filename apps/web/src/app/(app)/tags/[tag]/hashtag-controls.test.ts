import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { tagPath } from '@/lib/hashtags';
import type { HashtagFollowResult } from './hashtag-actions';
const viewerId = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  tag = 'fixturetag';
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  'aria-pressed'?: boolean;
};
function find(node: ReactNode): ReactElement<Props> | undefined {
  if (Array.isArray(node)) return (node as ReactNode[]).map(find).find(Boolean);
  if (!isValidElement<Props>(node)) return;
  return node.type === 'button' ? node : find(node.props.children);
}
function fixture(kind: 'button' | 'owner') {
  let active = viewerId,
    cursor = 0,
    initial = false;
  let cleanup: (() => void) | undefined;
  const slots: unknown[] = [];
  const effects: (() => void)[] = [];
  const action = vi.fn<typeof import('./hashtag-actions').setHashtagFollow>();
  const path = kind === 'button' ? './HashtagFollowButton.tsx' : './TagOwnerScope.tsx';
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useRef(value: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: value };
        return slots[i];
      },
      useState(value: unknown) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = value;
        return [
          slots[i],
          (next: unknown) => {
            slots[i] = next;
          },
        ];
      },
      useLayoutEffect(run: () => void | (() => void)) {
        const i = cursor++;
        if (i in slots) return;
        slots[i] = true;
        effects.push(() => {
          const result = run();
          cleanup = typeof result === 'function' ? result : undefined;
        });
      },
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/lib/hashtags': { tagPath },
    './hashtag-actions': { setHashtagFollow: action },
  };
  type Actual = {
    HashtagFollowButton?: typeof import('./HashtagFollowButton').HashtagFollowButton;
    TagOwnerScope?: typeof import('./TagOwnerScope').TagOwnerScope;
  };
  const out = {} as Actual;
  (
    compileFunction(outputText, ['exports', 'require']) as (
      out: Actual,
      req: (name: string) => unknown,
    ) => void
  )(out, (name) => {
    if (!(name in dependencies)) throw Error('Unexpected hashtag fixture dependency');
    return dependencies[name];
  });
  function render() {
    cursor = 0;
    const tree =
      kind === 'button'
        ? out.HashtagFollowButton?.({ viewerId, tag, initialFollowing: initial })
        : out.TagOwnerScope?.({
            viewerId,
            tag,
            children: jsx('p', { children: 'PRIVATE TAG ROW FIXTURE' }),
          });
    effects.splice(0).forEach((run) => run());
    return tree;
  }
  return {
    render,
    action,
    actor: (id: string) => {
      active = id;
    },
    source: (value: boolean) => {
      initial = value;
    },
    unmount: () => cleanup?.(),
    button: () => find(render())?.props,
    html: () => renderToStaticMarkup(render()),
  };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
it('mounted current exact desired state, same-render click lock and stale callback after receipt', async () => {
  const f = fixture('button');
  expect(f.button()?.disabled).toBe(true);
  expect(f.button()?.['aria-pressed']).toBe(false);
  let complete: (value: HashtagFollowResult) => void = () => {};
  f.action.mockReturnValueOnce(
    new Promise((done) => {
      complete = done;
    }),
  );
  const old = f.button();
  old?.onClick?.();
  old?.onClick?.();
  expect(f.action).toHaveBeenCalledExactlyOnceWith(tag, true, viewerId);
  expect(f.button()?.['aria-pressed']).toBe(false);
  expect(f.button()?.disabled).toBe(true);
  complete({ ok: true, tag, following: true });
  await settle();
  // Stale old rendered callback cannot make another write in the same receipt handoff.
  old?.onClick?.();
  expect(f.action).toHaveBeenCalledTimes(1);
  expect(f.button()?.['aria-pressed']).toBe(true);
  expect(f.html()).toContain('tags.youFollow');
  f.source(false);
  expect(f.button()?.['aria-pressed']).toBe(true);
  f.source(true);
  expect(f.button()?.['aria-pressed']).toBe(true);
  f.action.mockResolvedValueOnce({ ok: true, tag, following: false });
  f.button()?.onClick?.();
  await settle();
  expect(f.action).toHaveBeenNthCalledWith(2, tag, false, viewerId);
  expect(f.button()?.['aria-pressed']).toBe(false);
});
it('lost or mismatched exact result removes false pressed state, explicit same-tag fresh review only', async () => {
  const f = fixture('button');
  void f.render();
  f.action.mockResolvedValueOnce({ ok: true, tag: 'othertag', following: true });
  const old = f.button();
  old?.onClick?.();
  await settle();
  expect(f.button()?.['aria-pressed']).toBeUndefined();
  expect(f.button()?.disabled).toBe(true);
  expect(f.html()).toContain('tags.followUnconfirmed');
  expect(f.html()).toContain('href="/tags/fixturetag"');
  old?.onClick?.();
  f.button()?.onClick?.();
  expect(f.action).toHaveBeenCalledTimes(1);
});
it('current owner retired during operation ignores late response and cannot revive old handler', async () => {
  const f = fixture('button');
  void f.render();
  let complete: (value: HashtagFollowResult) => void = () => {};
  f.action.mockReturnValueOnce(
    new Promise((done) => {
      complete = done;
    }),
  );
  const old = f.button();
  old?.onClick?.();
  f.actor(other);
  expect(f.button()?.disabled).toBe(true);
  complete({ ok: true, tag, following: true });
  await settle();
  f.actor(viewerId);
  old?.onClick?.();
  expect(f.button()?.['aria-pressed']).toBeUndefined();
  expect(f.html()).toContain('tags.statusUnavailable');
  expect(f.action).toHaveBeenCalledTimes(1);
});
it('unmounted prior tag control cannot write through a retained callback', () => {
  const f = fixture('button');
  void f.render();
  const old = f.button();
  f.unmount();
  old?.onClick?.();
  expect(f.action).not.toHaveBeenCalled();
});
it('tag owner scope removes prior viewer-specific rows and never revives them on account swap', () => {
  const f = fixture('owner');
  expect(f.html()).toContain('PRIVATE TAG ROW FIXTURE');
  f.actor(other);
  expect(f.html()).not.toContain('PRIVATE TAG ROW FIXTURE');
  f.actor(viewerId);
  expect(f.html()).toContain('tags.statusUnavailable');
  expect(f.html()).not.toContain('PRIVATE TAG ROW FIXTURE');
});
