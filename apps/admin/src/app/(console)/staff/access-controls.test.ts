import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ActionResult } from '@/lib/action-result';
import type { Role } from '@/lib/types';
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  run?: (note: string) => Promise<ActionResult>;
  onSettled?: (result: ActionResult) => void;
  onClick?: () => void;
};
type Component = typeof import('./StaffAccessControls').StaffAccessControls;
const userId = '00000000-0000-4000-8000-000000000001',
  reason = 'Synthetic staff access reason';
const disable = vi.fn(),
  enable = vi.fn(),
  read = vi.fn(),
  refresh = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./StaffAccessControls.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'StaffAccessControls.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { StaffAccessControls: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(roles: Role[] = ['SUPPORT']) {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': { humanise: (v: string) => v, shortId: (v: string) => v },
    '@/lib/limits': { JUSTIFICATION_MIN: 20, REASON_MAX: 500 },
    '../Confirm': { Feedback: 'fixture-feedback' },
    '../NoteAction': { NoteAction: 'fixture-note' },
    'next/link': { default: 'fixture-link' },
    'next/navigation': { useRouter: () => ({ refresh }) },
    './actions': { disableStaff: disable, enableStaff: enable, reloadStaffRoles: read },
    react: {
      useRef: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: value };
        return hooks[i];
      },
      useState: (value: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = value;
        return [
          hooks[i],
          (v: unknown) => {
            hooks[i] = v;
          },
        ];
      },
    },
  };
  const exports = {} as { StaffAccessControls: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    render: () => {
      at = 0;
      const nodes = elements(
        exports.StaffAccessControls({
          userId,
          handle: 'synthetic',
          self: false,
          activeStaffRoles: roles,
        }),
      );
      return {
        action: nodes.find((n) => n.type === 'fixture-note')?.props,
        read: nodes.find((n) => n.type === 'button' && n.props.children === 'Read current grants')
          ?.props,
      };
    },
  };
}
beforeEach(() => vi.resetAllMocks());
it('ambiguous staff access receipt blocks same action and only explicit read restores current grants controls', async () => {
  const f = fixture();
  disable.mockRejectedValue(new Error('transport'));
  const action = f.render().action;
  const first = await action?.run?.(reason);
  action?.onSettled?.(first ?? {});
  expect(disable).toHaveBeenCalledExactlyOnceWith(userId, ['SUPPORT'], reason);
  expect(f.render().action?.disabled).toBe(true);
  await f.render().action?.run?.(reason);
  expect(disable).toHaveBeenCalledTimes(1);
  read.mockResolvedValue({ roles: ['SUPPORT'] });
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(f.render().action?.disabled).toBe(false));
  expect(read).toHaveBeenCalledExactlyOnceWith(userId);
});
it('generic factor transport uncertainty observer blocks both access decisions even without entering mutation callback', () => {
  const f = fixture([]);
  f.render().action?.onSettled?.({ actionUnconfirmed: true, error: 'Unconfirmed factor' });
  expect(f.render().action?.disabled).toBe(true);
  expect(enable).not.toHaveBeenCalled();
  expect(f.render().read).toBeDefined();
});
it('confirmed disable receipt reads actual grant state before enabling opposite control', async () => {
  const f = fixture();
  disable.mockResolvedValue({
    success: 'Disabled',
    disabled: { userId, rolesRemoved: ['SUPPORT'], sessionsRevoked: 1 },
  });
  read.mockResolvedValue({ roles: [] });
  const action = f.render().action;
  const result = await action?.run?.(reason);
  action?.onSettled?.(result ?? {});
  await vi.waitFor(() => expect(f.render().action?.label).toBe('Re-enable staff access'));
  expect(read).toHaveBeenCalledExactlyOnceWith(userId);
  expect(enable).not.toHaveBeenCalled();
});
