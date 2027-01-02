import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { resolveReactionProjection } from '../messages/[conversationId]/message-reaction-projection';

type Control = typeof import('./ReelReaction').ReelReaction;
type Action = typeof import('@/app/_post/post-actions').setReaction;
type Props = {
  children?: ReactNode;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-pressed'?: boolean;
  href?: string;
  onClick?: () => void;
  role?: string;
};
const viewer = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const postId = '33333333-3333-4333-8333-333333333333';
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const output = ts.transpileModule(
  readFileSync(new URL('./ReelReaction.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
).outputText;
function nodes(node: ReactNode): ReactElement<Props>[] {
  return isValidElement<Props>(node)
    ? [node, ...Children.toArray(node.props.children).flatMap(nodes)]
    : [];
}
function text(node: ReactNode): string {
  return typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : isValidElement<Props>(node)
      ? Children.toArray(node.props.children).map(text).join('')
      : '';
}
function fixture() {
  const slots: unknown[] = [];
  let index = 0,
    activeViewer: string | undefined = viewer;
  let cleanup: (() => void) | undefined;
  const action = vi.fn<Action>();
  const types = ['LIKE', 'LOVE'];
  const t = (key: string) => key;
  const deps: Record<string, unknown> = {
    react: {
      useState(initial: unknown) {
        const i = index++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (v: unknown) => {
            slots[i] = v;
          },
        ];
      },
      useRef(initial: unknown) {
        const i = index++;
        if (!(i in slots)) slots[i] = { current: initial };
        return slots[i];
      },
      useLayoutEffect(effect: () => void | (() => void)) {
        const result = effect();
        if (typeof result === 'function' && !cleanup) cleanup = result;
      },
    },
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/client': { useT: () => t },
    '@/lib/format': { compactCount: String },
    '@/app/_post/post-actions': { setReaction: action },
    '@/app/_post/reactions': {
      useReactionTypes: () => types,
      useReactionViewer: () => activeViewer,
      reactionLabel: (_t: unknown, key: string) => key,
      reactionGlyph: (_t: unknown, key: string) => key,
    },
    '../messages/[conversationId]/message-reaction-projection': { resolveReactionProjection },
  };
  const mod = {} as { ReelReaction: Control };
  (
    compileFunction(output, ['exports', 'require']) as (
      m: typeof mod,
      r: (path: string) => unknown,
    ) => void
  )(mod, (path) => {
    if (!(path in deps)) throw Error('Unexpected reaction dependency');
    return deps[path];
  });
  return {
    action,
    types,
    owner(value: string | undefined) {
      activeViewer = value;
    },
    unmount() {
      cleanup?.();
    },
    render(count = 2, own?: string, expected: string | undefined = viewer) {
      index = 0;
      const tree = nodes(mod.ReelReaction({ postId, viewerId: expected, count, own }));
      return {
        button: tree.find((n) => n.type === 'button')?.props,
        text: tree.map(text).join(' '),
        errors: tree.filter((n) => n.props.role === 'alert').map(text),
        review: tree.find((n) => n.type === 'a')?.props.href,
      };
    },
  };
}
const likeReceipt = {
  ok: true,
  state: { total: 3, breakdown: { LIKE: 3 }, ownReaction: 'LIKE' },
} as const;
const removeReceipt = { ok: true, state: { total: 2, breakdown: { LIKE: 2 } } } as const;

it('explicit Like/unlike uses exact current companion owner, confirmed count and own projection only', async () => {
  const f = fixture();
  f.action.mockResolvedValueOnce(likeReceipt);
  const initial = f.render();
  expect(initial.button?.['aria-label']).toBe('post.like');
  initial.button?.onClick?.();
  initial.button?.onClick?.();
  expect(f.action.mock.calls).toEqual([[postId, 'LIKE', viewer]]);
  expect(f.render().button?.disabled).toBe(true);
  expect(f.render().text).toContain('2 reels.reactions');
  await flush();
  initial.button?.onClick?.(); // A stale DOM handler cannot repeat the prior action before commit.
  expect(f.action.mock.calls).toHaveLength(1);
  const confirmed = f.render();
  expect(confirmed.text).toContain('3 reels.reactions');
  expect(confirmed.button?.['aria-pressed']).toBe(true);
  expect(confirmed.button?.['aria-label']).toBe('post.removeReaction');
  f.action.mockResolvedValueOnce(removeReceipt);
  confirmed.button?.onClick?.();
  await flush();
  expect(f.action.mock.calls).toEqual([
    [postId, 'LIKE', viewer],
    [postId, null, viewer],
  ]);
  expect(f.render(3, 'LIKE').button?.['aria-pressed']).toBe(false);
  expect(f.render(3, 'LIKE').text).toContain('2 reels.reactions');
});
it('non-LIKE current reaction is shown as its own type and explicitly removed, never silently converted', async () => {
  const f = fixture();
  f.action.mockResolvedValueOnce(removeReceipt);
  const before = f.render(3, 'LOVE');
  expect(before.button?.['aria-label']).toBe('post.removeReaction');
  expect(before.text).toContain('LOVE');
  expect(before.button?.['aria-pressed']).toBe(true);
  before.button?.onClick?.();
  await flush();
  expect(f.action.mock.calls).toEqual([[postId, null, viewer]]);
  expect(f.render(3, 'LOVE').button?.['aria-pressed']).toBe(false);
});
it.each(['unknown', 'wrong', 'throw'] as const)(
  'ambiguous receipt %s stays locked with exact read-only post review, no replay',
  async (mode) => {
    const f = fixture();
    if (mode === 'unknown')
      f.action.mockResolvedValueOnce({ ok: false, code: 'POST_REACTION_UNCONFIRMED' });
    else if (mode === 'wrong')
      f.action.mockResolvedValueOnce({
        ok: true,
        state: { total: 2, breakdown: { LOVE: 2 }, ownReaction: 'LOVE' },
      });
    else f.action.mockRejectedValueOnce(new Error('private fixture'));
    const before = f.render();
    before.button?.onClick?.();
    await flush();
    before.button?.onClick?.();
    const uncertain = f.render();
    expect(uncertain.button?.disabled).toBe(true);
    expect(uncertain.button?.['aria-pressed']).toBe(false);
    expect(uncertain.errors).toEqual(['post.reactionUnconfirmed']);
    expect(uncertain.review).toBe('/p/' + postId);
    expect(f.action.mock.calls).toEqual([[postId, 'LIKE', viewer]]);
  },
);
it('retired viewer and stale receipt cannot apply to a changed visible scope', async () => {
  const f = fixture();
  let resolve!: (value: Awaited<ReturnType<Action>>) => void;
  f.action.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  f.render().button?.onClick?.();
  f.owner(other);
  expect(f.render().button).toBeUndefined();
  resolve(likeReceipt);
  await flush();
  expect(f.render().text).toContain('2 reels.reactions');
  expect(f.render().button).toBeUndefined();
  f.owner(viewer);
  expect(f.render().button).toBeUndefined();
  expect(f.action.mock.calls).toEqual([[postId, 'LIKE', viewer]]);
});
it('definite refusal preserves projection then permits explicit retry, and configured absence disables Like', async () => {
  const f = fixture();
  f.action.mockResolvedValueOnce({ ok: false, error: 'Known refusal' });
  f.render().button?.onClick?.();
  await flush();
  expect(f.render().errors).toEqual(['Known refusal']);
  expect(f.render().button?.disabled).toBe(false);
  f.action.mockResolvedValueOnce(likeReceipt);
  f.render().button?.onClick?.();
  await flush();
  expect(f.action.mock.calls).toHaveLength(2);
  expect(f.render().text).toContain('3 reels.reactions');
  const noLike = fixture();
  noLike.types.splice(0, 1);
  expect(noLike.render().button?.disabled).toBe(true);
  noLike.render().button?.onClick?.();
  expect(noLike.action).not.toHaveBeenCalled();
});

it('unmounted companion scope ignores a late receipt', async () => {
  const f = fixture();
  let resolve!: (value: Awaited<ReturnType<Action>>) => void;
  f.action.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const first = f.render();
  first.button?.onClick?.();
  f.unmount();
  resolve(likeReceipt);
  await flush();
  expect(f.action.mock.calls).toEqual([[postId, 'LIKE', viewer]]);
  // A new mount owns no stale receipt.
  expect(fixture().render().text).toContain('2 reels.reactions');
});
