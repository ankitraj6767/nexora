import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as receipt from '@/lib/community-pin-receipt';
type Node = {
  type: unknown;
  props: {
    children?: unknown;
    value?: unknown;
    role?: string;
    disabled?: boolean;
    onClick?: () => void;
  };
};
type Context = {
  begin: (id: string, pinned: boolean) => boolean;
  release: () => void;
  settle: (expectation: receipt.PinExpectation | null) => void;
};
const scope: receipt.PinScope = {
  communityId: 'fixture',
  slug: 'fixture',
  viewerId: 'viewer',
  viewerRole: 'MODERATOR',
  postId: 'post',
  pinned: false,
};
function nodes(v: unknown): Node[] {
  if (Array.isArray(v)) return v.flatMap(nodes);
  if (!v || typeof v !== 'object' || !('type' in v) || !('props' in v)) return [];
  const n = v as Node;
  return [n, ...nodes(n.props.children)];
}
function source(file: string) {
  return ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}
function fixture(result: { ok: boolean; unconfirmed?: boolean; pinIds?: string[]; code?: string }) {
  let index = 0,
    actor = scope.viewerId;
  const slots: unknown[] = [],
    effects = new Map<number, unknown[]>();
  let work: (() => void)[] = [];
  const refresh = vi.fn(),
    begin = vi.fn(() => true),
    settle = vi.fn(),
    release = vi.fn();
  const pinCommunityPost = vi.fn<(scope: receipt.PinScope) => Promise<typeof result>>(() =>
    Promise.resolve(result),
  );
  const unpinCommunityPost = vi.fn<(scope: receipt.PinScope) => Promise<typeof result>>(() =>
    Promise.resolve(result),
  );
  const jsx = (type: unknown, props: Node['props']) => ({ type, props });
  const deps: Record<string, unknown> = {
    react: {
      createContext: () => ({ Provider: Symbol('provider') }),
      useContext: () => ({ begin, settle, release }),
      useState: (initial: unknown) => {
        const i = index++;
        if (!(i in slots)) slots[i] = initial;
        return [
          slots[i],
          (v: unknown) => {
            slots[i] = v;
          },
        ];
      },
      useRef: (current: unknown) => {
        const i = index++;
        if (!(i in slots)) slots[i] = { current };
        return slots[i];
      },
      useEffect: (effect: () => void, deps: unknown[]) => {
        const i = index++;
        const old = effects.get(i);
        if (!old || deps.some((v, n) => !Object.is(v, old[n]))) {
          effects.set(i, deps);
          work.push(effect);
        }
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('fragment') },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => actor },
    '@/lib/community-pin-receipt': receipt,
    './CommunityPinScope': { useCommunityPinScope: () => ({ begin, settle, release }) },
    './pin-actions': { pinCommunityPost, unpinCommunityPost },
  };
  function load<T>(file: string, exports: T): T {
    (
      compileFunction(source(file), ['exports', 'require']) as (
        mod: T,
        require: (name: string) => unknown,
      ) => void
    )(exports, (key) => {
      if (!(key in deps)) throw Error('Unexpected fixture ' + key);
      return deps[key];
    });
    return exports;
  }
  const provider = load('./CommunityPinScope.tsx', {} as typeof import('./CommunityPinScope'));
  const control = load('./PinButton.tsx', {} as typeof import('./PinButton'));
  function commit() {
    const pending = work;
    work = [];
    pending.forEach((effect) => effect());
  }
  return {
    pinCommunityPost,
    unpinCommunityPost,
    refresh,
    settle,
    swap: () => {
      actor = 'other';
    },
    provider(ids: string[] | null) {
      index = 0;
      const node = provider.CommunityPinScope({
        scope,
        pinIds: ids,
        children: 'Visible prior posts',
      }) as unknown as Node;
      commit();
      return node;
    },
    control(current = scope) {
      index = 0;
      const tree = nodes(control.PinButton({ scope: current }));
      commit();
      return {
        empty: tree.length === 0,
        submit: async () => {
          tree.find((n) => n.type === 'button')?.props.onClick?.();
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}
it('shared receipt guard holds all old controls while stale visible list stays, refresh exactly once then release after current ordered native list', () => {
  const f = fixture({ ok: true }),
    first = f.provider(['other']),
    ctx = first.props.value as Context;
  expect(ctx.begin('post', false)).toBe(true);
  expect(ctx.begin('other', true)).toBe(false);
  ctx.settle({ kind: 'pin', postId: 'post', ids: ['post', 'other'] });
  let tree = nodes(f.provider(['other']));
  expect(tree.find((n) => n.type === 'fieldset')?.props.disabled).toBe(true);
  expect(f.refresh).toHaveBeenCalledTimes(1);
  f.provider(['other', 'post']);
  expect(ctx.begin('post', true)).toBe(false);
  expect(f.refresh).toHaveBeenCalledTimes(1);
  f.provider(['post', 'other']);
  tree = nodes(f.provider(['post', 'other']));
  expect(tree.find((n) => n.type === 'fieldset')?.props.disabled).toBe(false);
  expect(ctx.begin('post', false)).toBe(false);
  expect(ctx.begin('post', true)).toBe(true);
});
it('unknown receipt freezes prior visible pins with read-only review; actor retirement hides prior protected rows', () => {
  const f = fixture({ ok: false, unconfirmed: true }),
    ctx = f.provider(['other']).props.value as Context;
  expect(ctx.begin('post', false)).toBe(true);
  ctx.settle(null);
  const tree = nodes(f.provider(['other']));
  expect(tree.find((n) => n.type === 'fieldset')?.props.disabled).toBe(true);
  expect(ctx.begin('post', false)).toBe(false);
  expect(JSON.stringify(tree)).toContain('communities.page.pinReview');
  expect(f.refresh).not.toHaveBeenCalled();
  f.swap();
  expect(JSON.stringify(f.provider(['other']))).not.toContain('Visible prior posts');
});
it('exact native visible pins receipt represented once and no duplicate mutation', async () => {
  const f = fixture({ ok: true, pinIds: ['post', 'other'] }),
    control = f.control();
  await control.submit();
  await control.submit();
  expect(f.pinCommunityPost).toHaveBeenCalledExactlyOnceWith(scope);
  expect(f.settle).toHaveBeenCalledExactlyOnceWith({
    kind: 'pin',
    postId: 'post',
    ids: ['post', 'other'],
  });
});
it('lost unpin receipt locks review and does not guess selected removal', async () => {
  const f = fixture({ ok: false, unconfirmed: true }),
    control = f.control({ ...scope, pinned: true });
  await control.submit();
  await control.submit();
  expect(f.unpinCommunityPost).toHaveBeenCalledExactlyOnceWith({ ...scope, pinned: true });
  expect(f.settle).toHaveBeenCalledExactlyOnceWith(null);
});
it('current actor retirement blocks already captured pin handler', async () => {
  const f = fixture({ ok: true, pinIds: ['post'] }),
    control = f.control();
  f.swap();
  expect(f.control().empty).toBe(true);
  await control.submit();
  expect(f.pinCommunityPost).not.toHaveBeenCalled();
});
