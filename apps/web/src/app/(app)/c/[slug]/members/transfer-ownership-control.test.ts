import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CommunityTransferScope } from '@/app/(app)/communities/community-actions';
type Module = typeof import('./TransferOwnershipControl');
type Node = {
  type: unknown;
  props: {
    children?: unknown;
    value?: {
      begin: () => boolean;
      release: () => void;
      retire: (confirmed: boolean, kind?: 'transfer' | 'member') => void;
    };
    role?: string;
    disabled?: boolean;
    onClick?: () => void;
    onChange?: (event: { target: { value: string } }) => void;
  };
};
const code = ts.transpileModule(
  readFileSync(new URL('./TransferOwnershipControl.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const scope: CommunityTransferScope = {
  communityId: 'fixture-id',
  slug: 'fixture-community',
  expectedViewerId: 'fixture-owner',
  newOwnerId: 'fixture-target',
  targetHandle: 'target-fixture',
  targetRole: 'MEMBER',
  cursor: 'opaque',
};
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== 'object' || !('type' in value) || !('props' in value)) return [];
  const n = value as Node;
  return [n, ...nodes(n.props.children)];
}
function fixture(result: { ok: boolean; error?: string; unconfirmed?: boolean }) {
  let index = 0,
    active = scope.expectedViewerId;
  const slots: unknown[] = [];
  const retire = vi.fn(),
    release = vi.fn(),
    begin = vi.fn(() => true),
    assign = vi.fn();
  const transferOwnership = vi.fn<
    (scope: CommunityTransferScope, confirmation: string) => Promise<typeof result>
  >(() => Promise.resolve(result));
  const provider = { Provider: Symbol('ownership') };
  const jsx = (type: unknown, props: Node['props']) => ({ type, props });
  const deps: Record<string, unknown> = {
    react: {
      createContext: () => provider,
      useContext: () => ({ begin, release, retire }),
      useState: (initial: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (next: unknown) => {
            slots[at] = next;
          },
        ];
      },
      useRef: (current: unknown) => {
        const at = index++;
        if (!(at in slots)) slots[at] = { current };
        return slots[at];
      },
      useEffect: (effect: () => void) => effect(),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('fragment') },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '../../../communities/community-actions': { transferOwnership },
  };
  const exports = {} as Module;
  (
    compileFunction(code, ['exports', 'require', 'window']) as (
      mod: Module,
      require: (key: string) => unknown,
      win: { location: { assign: typeof assign } },
    ) => void
  )(
    exports,
    (key) => {
      if (!(key in deps)) throw Error('Unexpected ownership fixture ' + key);
      return deps[key];
    },
    { location: { assign } },
  );
  return {
    transferOwnership,
    begin,
    release,
    retire,
    assign,
    swap: () => {
      active = 'different-owner';
    },
    provider: (moderator = false) => {
      index = 0;
      return exports.CommunityOwnershipScope({
        communityId: scope.communityId,
        slug: scope.slug,
        ...(moderator
          ? { moderatorViewerId: scope.expectedViewerId }
          : { ownerViewerId: scope.expectedViewerId }),
        children: 'Old private owner roster and controls',
      }) as unknown as Node;
    },
    control: (current = scope) => {
      index = 0;
      const tree = nodes(
        exports.TransferOwnershipControl({ scope: current, memberName: 'Target Fixture' }),
      );
      return {
        open: () => tree.find((n) => n.type === 'button')?.props.onClick?.(),
        type: (value: string) =>
          tree.find((n) => n.type === 'input')?.props.onChange?.({ target: { value } }),
        disabled: tree.find((n) => n.type === 'button')?.props.disabled ?? true,
        submit: async () => {
          tree.find((n) => n.type === 'button')?.props.onClick?.();
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}
it('provider permits only one concurrent transfer and retires all old owner controls immediately on known or unknown receipt', () => {
  for (const confirmed of [true, false]) {
    const f = fixture({ ok: true });
    const first = f.provider();
    expect(JSON.stringify(first)).toContain('Old private owner roster and controls');
    expect(first.props.value?.begin()).toBe(true);
    expect(first.props.value?.begin()).toBe(false);
    f.provider().props.value?.retire(confirmed);
    const after = f.provider();
    expect(JSON.stringify(after)).not.toContain('Old private owner roster and controls');
    expect(JSON.stringify(after)).toContain(
      confirmed
        ? 'communityModeration.members.transferConfirmed'
        : 'communityModeration.members.transferUnconfirmed',
    );
    expect(after.props.role).toBe(confirmed ? 'status' : 'alert');
  }
  const f = fixture({ ok: true });
  f.provider();
  f.swap();
  expect(JSON.stringify(f.provider())).not.toContain('Old private owner roster and controls');
});
it('typed exact target is required; known native receipt retires authority and navigates, unknown retires without claiming success or replay', async () => {
  const f = fixture({ ok: true });
  f.control().open();
  f.control().type('@wrong');
  expect(f.control().disabled).toBe(true);
  await f.control().submit();
  expect(f.transferOwnership).not.toHaveBeenCalled();
  f.control().type('@target-fixture');
  const before = f.control();
  await before.submit();
  await before.submit();
  expect(f.transferOwnership).toHaveBeenCalledExactlyOnceWith(scope, '@target-fixture');
  expect(f.retire).toHaveBeenCalledExactlyOnceWith(true);
  expect(f.assign).toHaveBeenCalledExactlyOnceWith('/c/fixture-community/members');
  const g = fixture({ ok: false, unconfirmed: true });
  g.control().open();
  g.control().type('@target-fixture');
  const unknown = g.control();
  await unknown.submit();
  await unknown.submit();
  expect(g.transferOwnership).toHaveBeenCalledTimes(1);
  expect(g.retire).toHaveBeenCalledExactlyOnceWith(false);
  expect(g.assign).not.toHaveBeenCalled();
});
it('retired owner or changed target cannot invoke old displayed transfer', async () => {
  const f = fixture({ ok: true });
  f.control().open();
  f.control().type('@target-fixture');
  const stale = f.control();
  f.swap();
  expect(f.control().disabled).toBe(true);
  await stale.submit();
  expect(f.transferOwnership).not.toHaveBeenCalled();
  const g = fixture({ ok: true });
  g.control().open();
  g.control().type('@target-fixture');
  const earlier = g.control();
  expect(g.control({ ...scope, targetHandle: 'changed' }).disabled).toBe(true);
  await earlier.submit();
  expect(g.transferOwnership).not.toHaveBeenCalled();
});

it('a current moderator shares the same synchronous roster lock and retires every stale protected row after unknown member change', () => {
  const f = fixture({ ok: true });
  const scope = f.provider(true);
  expect(scope.props.value?.begin()).toBe(true);
  expect(scope.props.value?.begin()).toBe(false);
  scope.props.value?.retire(false, 'member');
  const after = f.provider(true);
  expect(after.props.role).toBe('alert');
  expect(JSON.stringify(after)).toContain('communityModeration.members.memberUnconfirmed');
  expect(JSON.stringify(after)).not.toContain('Old private owner roster and controls');
});
