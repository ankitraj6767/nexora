import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { tagPath } from '@/lib/hashtags';
import { FOLLOWED_TAGS_HREF } from '@/lib/followed-tag-navigation';
const viewerId = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222',
  tag = 'fixturetag';
const selection = {
  viewerId,
  tag,
  followedAt: '2026-12-28T00:00:00.123456Z',
  cursor: 'opaque_cursor',
};
const source = ts.transpileModule(
  readFileSync(new URL('./FollowedTagRows.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Props = { children?: ReactNode; onClick?: () => void; disabled?: boolean };
function find(node: ReactNode, key: string): ReactElement<Props> | undefined {
  if (Array.isArray(node))
    return (node as ReactNode[]).map((child) => find(child, key)).find(Boolean);
  if (!isValidElement<Props>(node)) return;
  if (
    node.type === 'button' &&
    typeof node.props.children === 'string' &&
    node.props.children.startsWith(key)
  )
    return node;
  return find(node.props.children, key);
}
function fixture(kind: 'row' | 'scope' = 'row') {
  let active = viewerId,
    cursor = 0,
    cleanup: (() => void) | undefined;
  const slots: unknown[] = [],
    effects: (() => void)[] = [];
  const open = vi.fn<typeof import('./followed-tag-actions').openFollowedTag>(),
    unfollow = vi.fn<typeof import('./followed-tag-actions').unfollowOwnTag>(),
    navigate = vi.fn();
  const translate = (key: string, values?: Record<string, unknown>) =>
    values ? key + ' ' + JSON.stringify(values) : key;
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
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/i18n/client': {
      useLocale: () => ({ t: translate, formatLocale: 'en' }),
      useT: () => translate,
    },
    '@/lib/format': { absoluteTime: (value: string) => value },
    '@/lib/hashtags': { tagPath },
    '@/lib/followed-tag-navigation': { FOLLOWED_TAGS_HREF },
    './followed-tag-actions': { openFollowedTag: open, unfollowOwnTag: unfollow },
  };
  const out = {} as typeof import('./FollowedTagRows');
  (
    compileFunction(source, ['exports', 'require', 'window']) as (
      mod: typeof out,
      req: (name: string) => unknown,
      win: unknown,
    ) => void
  )(
    out,
    (name) => {
      if (!(name in dependencies)) throw Error('Unexpected followed tag UI dependency');
      return dependencies[name];
    },
    { location: { assign: navigate } },
  );
  function render() {
    cursor = 0;
    const tree =
      kind === 'row'
        ? out.FollowedTagRow({ selection })
        : out.FollowedTagScope({
            viewerId,
            children: jsx('p', { children: 'PRIVATE OWN TAG FIXTURE' }),
          });
    effects.splice(0).forEach((run) => run());
    return tree;
  }
  return {
    render,
    open,
    unfollow,
    navigate,
    actor: (id: string) => {
      active = id;
    },
    unmount: () => cleanup?.(),
    html: () => renderToStaticMarkup(render()),
    button: (key: string) => find(render(), key)?.props,
  };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
it('unavailable public tag gives no link or navigation but keeps known own selected removal', async () => {
  const f = fixture();
  expect(f.button('tags.followed.open')?.disabled).toBe(true);
  f.open.mockResolvedValueOnce({ kind: 'unavailable' });
  const open = f.button('tags.followed.open');
  open?.onClick?.();
  open?.onClick?.();
  await settle();
  expect(f.open).toHaveBeenCalledExactlyOnceWith(selection);
  expect(f.navigate).not.toHaveBeenCalled();
  expect(f.html()).toContain('tags.followed.openUnavailable');
  expect(f.html()).not.toContain('href="/tags/');
  expect(f.button('tags.followed.unfollow')?.disabled).toBe(false);
  f.unfollow.mockResolvedValueOnce({ kind: 'confirmed', tag });
  const remove = f.button('tags.followed.unfollow');
  remove?.onClick?.();
  remove?.onClick?.();
  await settle();
  expect(f.unfollow).toHaveBeenCalledExactlyOnceWith(selection);
  expect(f.html()).toContain('tags.followed.removed');
  expect(f.button('tags.followed.open')).toBeUndefined();
  expect(f.button('tags.followed.unfollow')).toBeUndefined();
  remove?.onClick?.();
  expect(f.unfollow).toHaveBeenCalledTimes(1);
});
it('only same selected exact native open result navigates, no stale overlapping mutation', async () => {
  const f = fixture();
  void f.render();
  f.open.mockResolvedValueOnce({ kind: 'open', tag: 'othertag' });
  f.button('tags.followed.open')?.onClick?.();
  await settle();
  expect(f.navigate).not.toHaveBeenCalled();
  const remove = f.button('tags.followed.unfollow');
  f.open.mockResolvedValueOnce({ kind: 'open', tag });
  f.button('tags.followed.open')?.onClick?.();
  remove?.onClick?.();
  await settle();
  expect(f.navigate).toHaveBeenCalledExactlyOnceWith('/tags/' + tag);
  expect(f.unfollow).not.toHaveBeenCalled();
});
it('unknown receipt retains own selected label/time, retires both actions, explicit own list review only', async () => {
  const f = fixture();
  void f.render();
  f.unfollow.mockRejectedValueOnce(Error('lost'));
  const remove = f.button('tags.followed.unfollow'),
    open = f.button('tags.followed.open');
  remove?.onClick?.();
  await settle();
  const html = f.html();
  expect(html).toContain('#' + tag);
  expect(html).toContain(selection.followedAt);
  expect(html).toContain('tags.followed.unconfirmed');
  expect(html).toContain('href="' + FOLLOWED_TAGS_HREF + '"');
  expect(html).not.toContain('tags.followed.removed');
  expect(f.button('tags.followed.unfollow')).toBeUndefined();
  expect(f.button('tags.followed.open')).toBeUndefined();
  remove?.onClick?.();
  open?.onClick?.();
  expect(f.unfollow).toHaveBeenCalledTimes(1);
  expect(f.open).not.toHaveBeenCalled();
});
it('retired owner cannot show settled old row or execute stale callback', async () => {
  const f = fixture();
  void f.render();
  let complete: (value: Awaited<ReturnType<typeof f.unfollow>>) => void = () => {};
  f.unfollow.mockReturnValueOnce(
    new Promise((done) => {
      complete = done;
    }),
  );
  const remove = f.button('tags.followed.unfollow');
  remove?.onClick?.();
  f.actor(other);
  expect(f.html()).not.toContain('#' + tag);
  complete({ kind: 'confirmed', tag });
  await settle();
  f.actor(viewerId);
  remove?.onClick?.();
  expect(f.html()).toContain('tags.followed.unavailable');
  expect(f.html()).not.toContain('tags.followed.removed');
  expect(f.unfollow).toHaveBeenCalledTimes(1);
});
it('old own-list parent scope never revives private rows after account switch', () => {
  const f = fixture('scope');
  expect(f.html()).toContain('PRIVATE OWN TAG FIXTURE');
  f.actor(other);
  expect(f.html()).not.toContain('PRIVATE OWN TAG FIXTURE');
  f.actor(viewerId);
  expect(f.html()).not.toContain('PRIVATE OWN TAG FIXTURE');
});
