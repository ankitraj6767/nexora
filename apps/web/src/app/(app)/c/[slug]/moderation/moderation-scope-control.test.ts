import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ModerationScope, UnbanScope } from '@/lib/community-moderation-receipt';
type Node = {
  type: unknown;
  props: {
    children?: unknown;
    role?: string;
    value?: { begin: () => boolean; release: () => void; retire: (confirmed: boolean) => void };
    onClick?: () => void;
    disabled?: boolean;
  };
};
type Module = typeof import('./ModerationScope');
type UnbanModule = typeof import('./UnbanButton');
const scope: ModerationScope = {
  communityId: 'fixture',
  slug: 'fixture',
  viewerId: 'viewer',
  viewerRole: 'MODERATOR',
};
const ban: UnbanScope = {
  ...scope,
  userId: 'banned',
  createdAt: '2026-12-26T00:00:00Z',
  expiresAt: null,
  bannedBy: 'viewer',
  reason: null,
};
function load(file: string) {
  return ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}
function nodes(v: unknown): Node[] {
  if (Array.isArray(v)) return v.flatMap(nodes);
  if (!v || typeof v !== 'object' || !('type' in v) || !('props' in v)) return [];
  const n = v as Node;
  return [n, ...nodes(n.props.children)];
}
function fixture(result: { ok: boolean; unconfirmed?: boolean }) {
  let index = 0,
    active = scope.viewerId;
  const slots: unknown[] = [],
    retire = vi.fn(),
    release = vi.fn(),
    begin = vi.fn(() => true),
    reload = vi.fn();
  const unbanMember = vi.fn<(scope: UnbanScope) => Promise<typeof result>>(() =>
    Promise.resolve(result),
  );
  const jsx = (type: unknown, props: Node['props']) => ({ type, props });
  const deps: Record<string, unknown> = {
    react: {
      createContext: () => ({ Provider: Symbol('provider') }),
      useContext: () => ({ retire, release, begin }),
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
      useEffect: (effect: () => void) => effect(),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    './ModerationScope': { useModerationScope: () => ({ retire, release, begin }) },
    '../../../communities/community-moderation-actions': { unbanMember },
  };
  function instantiate<T>(file: string, exports: T) {
    (
      compileFunction(load(file), ['exports', 'require', 'window']) as (
        mod: T,
        require: (key: string) => unknown,
        win: { location: { href: string; reload: typeof reload } },
      ) => void
    )(
      exports,
      (key) => {
        if (!(key in deps)) throw Error('Unexpected fixture ' + key);
        return deps[key];
      },
      { location: { href: 'https://example.invalid/c/fixture/moderation', reload } },
    );
    return exports;
  }
  const provider = instantiate('./ModerationScope.tsx', {} as Module),
    control = instantiate('./UnbanButton.tsx', {} as UnbanModule);
  return {
    unbanMember,
    retire,
    reload,
    swap() {
      active = 'different';
    },
    provider() {
      index = 0;
      return provider.CommunityModerationScope({
        scope,
        children: 'Private queue + ban notes',
      }) as unknown as Node;
    },
    control() {
      index = 0;
      const tree = nodes(control.UnbanButton({ scope: ban, subjectName: 'Fixture target' }));
      return {
        empty: tree.length === 0,
        click: () => tree.find((n) => n.type === 'button')?.props.onClick?.(),
        submit: async () => {
          tree.find((n) => n.type === 'button')?.props.onClick?.();
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}
it('moderation context is stable across rerenders; shared mutation lock and unknown retirement hide all old private data', () => {
  const f = fixture({ ok: true }),
    first = f.provider().props.value;
  expect(first?.begin()).toBe(true);
  expect(f.provider().props.value).toBe(first);
  expect(first?.begin()).toBe(false);
  first?.retire(false);
  const after = f.provider();
  expect(after.props.role).toBe('alert');
  expect(JSON.stringify(after)).not.toContain('Private queue + ban notes');
});
it.each([true, false])(
  'native exact unban confirmation=%s retires stale private ban list and does not retry',
  (ok) => {
    return (async () => {
      const f = fixture(ok ? { ok: true } : { ok: false, unconfirmed: true });
      f.control().click();
      expect(f.unbanMember).not.toHaveBeenCalled();
      const confirm = f.control();
      await confirm.submit();
      await confirm.submit();
      expect(f.unbanMember).toHaveBeenCalledExactlyOnceWith(ban);
      expect(f.retire).toHaveBeenCalledExactlyOnceWith(ok);
      expect(f.reload).toHaveBeenCalledTimes(ok ? 1 : 0);
    })();
  },
);
it('actor swap retires original captured unban control without sending mutation', async () => {
  const f = fixture({ ok: true });
  f.control().click();
  const confirm = f.control();
  f.swap();
  expect(f.control().empty).toBe(true);
  await confirm.submit();
  expect(f.unbanMember).not.toHaveBeenCalled();
});
