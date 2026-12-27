import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { isPageFollowId, type PageFollowReceipt } from '@/lib/page-follow-receipt';
type Component = typeof import('./FollowPageButton');
type Value = {
  state: PageFollowReceipt;
  canAct: boolean;
  pending: boolean;
  unconfirmed: boolean;
  scopeChanged: boolean;
  toggle: () => void;
};
type Outcome = { ok: boolean; code?: string; receipt?: PageFollowReceipt };
type Node = { props: { value?: Value; children?: unknown } };
const pageId = '11111111-1111-4111-8111-111111111111',
  viewerId = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const initial = { pageId, following: false, followerCount: 4 },
  confirmed = { pageId, following: true, followerCount: 7 };
function deferred<T>() {
  let resolve: (value: T) => void = () => {},
    reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
async function settle() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}
const compiled = ts.transpileModule(
  readFileSync(new URL('./FollowPageButton.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function fixture() {
  let active: string | undefined = viewerId,
    index = 0,
    current: Value | null = null;
  const slots: unknown[] = [];
  const follow = vi.fn<(...args: unknown[]) => Promise<Outcome>>(),
    unfollow = vi.fn<(...args: unknown[]) => Promise<Outcome>>();
  const react = {
    createContext: () => ({ Provider: Symbol('provider') }),
    useContext: () => current,
    useState(initial: unknown) {
      const i = index++;
      if (!(i in slots)) slots[i] = initial;
      return [
        slots[i],
        (next: unknown) => {
          slots[i] =
            typeof next === 'function' ? (next as (p: unknown) => unknown)(slots[i]) : next;
        },
      ];
    },
    useRef(initial: unknown) {
      const i = index++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useEffect(effect: () => unknown) {
      effect();
    },
  };
  const jsx = (type: unknown, props: unknown) => ({ type, props });
  const deps: Record<string, unknown> = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('fragment') },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/lib/page-follow-receipt': { isPageFollowId },
    '../pages-actions': { followPage: follow, unfollowPage: unfollow },
  };
  const exports = {} as Component;
  const load = compileFunction(compiled, ['exports', 'require']) as (
    out: Component,
    req: (key: string) => unknown,
  ) => void;
  load(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected page follow dependency ' + key);
    return deps[key];
  });
  function render() {
    index = 0;
    const node = exports.PageFollowScope({
      pageId,
      viewerId,
      following: false,
      followerCount: 4,
      children: null,
    }) as unknown as Node;
    if (!node.props.value) throw Error('Missing page follow scope');
    current = node.props.value;
    return current;
  }
  return {
    follow,
    unfollow,
    render,
    retire() {
      active = other;
    },
    count() {
      return exports.PageFollowerCount();
    },
    control() {
      return exports.FollowPageButton();
    },
  };
}
it('current exact desired receipt drives button and count, not optimistic +1 or duplicate write', async () => {
  const f = fixture(),
    result = deferred<Outcome>();
  f.follow.mockReturnValueOnce(result.promise);
  const toggle = f.render().toggle;
  toggle();
  toggle();
  expect(f.follow).toHaveBeenCalledExactlyOnceWith(pageId, viewerId);
  expect(f.render().state).toEqual(initial);
  expect(f.render().pending).toBe(true);
  result.resolve({ ok: true, receipt: confirmed });
  await settle();
  expect(f.render().state).toEqual(confirmed);
  expect(f.render().pending).toBe(false);
});
it('lost receipt disables action and hides stale count, never replays', async () => {
  const f = fixture(),
    result = deferred<Outcome>();
  f.follow.mockReturnValueOnce(result.promise);
  f.render().toggle();
  result.reject(new Error('lost'));
  await settle();
  expect(f.render().unconfirmed).toBe(true);
  expect(f.count()).toBeNull();
  f.render().toggle();
  expect(f.follow).toHaveBeenCalledTimes(1);
});
it('owner switch retires current controls and ignores late receipt', async () => {
  const f = fixture(),
    result = deferred<Outcome>();
  f.follow.mockReturnValueOnce(result.promise);
  f.render().toggle();
  f.retire();
  expect(f.render().canAct).toBe(false);
  result.resolve({ ok: true, receipt: confirmed });
  await settle();
  expect(f.render().state).toEqual(initial);
  expect(f.control()).toBeNull();
});
it('mismatched desired receipt requires review instead of false success', async () => {
  const f = fixture();
  f.follow.mockResolvedValueOnce({ ok: true, receipt: { ...confirmed, following: false } });
  f.render().toggle();
  await settle();
  expect(f.render().unconfirmed).toBe(true);
  expect(f.render().state).toEqual(initial);
  expect(f.count()).toBeNull();
});
