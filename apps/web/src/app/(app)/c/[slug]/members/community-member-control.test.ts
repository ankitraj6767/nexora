import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { MemberScope, MemberCommand } from '@/lib/community-member-receipt';
type Module = typeof import('./MemberActions');
type Node = {
  type: unknown;
  props: {
    children?: unknown;
    disabled?: boolean;
    'aria-label'?: string;
    onClick?: () => void;
    onChange?: (event: { target: { value: string } }) => void;
  };
};
const code = ts.transpileModule(
  readFileSync(new URL('./MemberActions.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const scope: MemberScope = {
  viewerId: '11111111-1111-4111-8111-111111111111',
  communityId: '22222222-2222-4222-8222-222222222222',
  slug: 'fixture-roster',
  viewerRole: 'OWNER',
  memberId: '33333333-3333-4333-8333-333333333333',
  memberRole: 'MEMBER',
  memberHandle: 'fixture-target',
  joinedAt: '2026-12-26T12:00:00Z',
};
function nodes(v: unknown): Node[] {
  if (Array.isArray(v)) return v.flatMap(nodes);
  if (!v || typeof v !== 'object' || !('type' in v) || !('props' in v)) return [];
  const n = v as Node;
  return [n, ...nodes(n.props.children)];
}
function fixture(result: { ok: boolean; unconfirmed?: boolean; error?: string }) {
  let index = 0,
    active = scope.viewerId;
  const slots: unknown[] = [],
    retire = vi.fn(),
    release = vi.fn(),
    begin = vi.fn(() => true),
    assign = vi.fn();
  const mutateCommunityMember = vi.fn<
    (scope: MemberScope, command: MemberCommand) => Promise<typeof result>
  >(() => Promise.resolve(result));
  const jsx = (type: unknown, props: Node['props']) => ({ type, props });
  const deps: Record<string, unknown> = {
    react: {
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
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('fragment') },
    '@/i18n/client': { useT: () => String },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    './TransferOwnershipControl': { useCommunityRosterScope: () => ({ retire, release, begin }) },
    '../../../communities/community-member-actions': { mutateCommunityMember },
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
      if (!(key in deps)) throw Error('Unexpected member fixture ' + key);
      return deps[key];
    },
    { location: { assign } },
  );
  return {
    mutateCommunityMember,
    retire,
    release,
    assign,
    swap: () => {
      active = 'retired';
    },
    render(current = scope) {
      index = 0;
      const tree = nodes(exports.MemberActions({ scope: current, memberName: 'Fixture target' }));
      return {
        button: (key: string) =>
          tree
            .find(
              (n) =>
                n.type === 'button' && (n.props.children === key || n.props['aria-label'] === key),
            )
            ?.props.onClick?.(),
        type: (value: string) =>
          tree.find((n) => n.type === 'input')?.props.onChange?.({ target: { value } }),
        empty: tree.length === 0,
        submit: async () => {
          tree.find((n) => n.type === 'button')?.props.onClick?.();
          for (let i = 0; i < 8; i++) await Promise.resolve();
        },
      };
    },
  };
}
it('role change needs explicit second action and exact native receipt, then retire old roster', async () => {
  const f = fixture({ ok: true });
  f.render().button('communityModeration.members.makeModerator');
  expect(f.mutateCommunityMember).not.toHaveBeenCalled();
  const confirm = f.render();
  await confirm.submit();
  await confirm.submit();
  expect(f.mutateCommunityMember).toHaveBeenCalledExactlyOnceWith(scope, {
    kind: 'role',
    role: 'MODERATOR',
  });
  expect(f.retire).toHaveBeenCalledExactlyOnceWith(true, 'member');
  expect(f.assign).toHaveBeenCalledExactlyOnceWith('/c/fixture-roster/members');
});
it('lost ban receipt retires old protected roster with no replay or success navigation', async () => {
  const f = fixture({ ok: false, unconfirmed: true });
  f.render().button('communityModeration.members.banLabel');
  f.render().type('Synthetic reason');
  const confirm = f.render();
  await confirm.submit();
  await confirm.submit();
  expect(f.mutateCommunityMember).toHaveBeenCalledExactlyOnceWith(scope, {
    kind: 'ban',
    reason: 'Synthetic reason',
  });
  expect(f.retire).toHaveBeenCalledExactlyOnceWith(false, 'member');
  expect(f.assign).not.toHaveBeenCalled();
});
it('actor swap retires even an already captured remove confirmation', async () => {
  const f = fixture({ ok: true });
  f.render().button('communityModeration.members.removeLabel');
  const confirm = f.render();
  f.swap();
  expect(f.render().empty).toBe(true);
  await confirm.submit();
  expect(f.mutateCommunityMember).not.toHaveBeenCalled();
});
