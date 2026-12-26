import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ActionResult } from '@/lib/action-result';
import type { RoleDescription } from '@/lib/types';
import { isUuid } from '@/lib/validate';
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  onConfirm?: () => Promise<void>;
  id?: string;
  value?: string;
  href?: string;
  onChange?: (event: { target: { value: string } }) => void;
};
type Component = typeof import('./InviteForm').InviteForm;
const email = 'synthetic.invitee@example.invalid',
  reason = 'Synthetic invitation draft reason';
const invitable: RoleDescription[] = [
  {
    role: 'SUPPORT',
    permissions: [],
    rank: 10,
    kind: 'STAFF',
    staff: true,
    requiresMfa: true,
    requiresWebauthn: false,
    grantable: true,
  },
];
const invite = vi.fn(),
  guard = vi.fn(),
  refresh = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./InviteForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'InviteForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { InviteForm: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': { humanise: (value: string) => value },
    '@/lib/limits': {
      JUSTIFICATION_MIN: 20,
      REASON_MAX: 500,
      INVITATION_EMAIL_MAX: 254,
      GRANT_MAX_DAYS: 365,
      INVITATION_TTL_DAYS: 7,
    },
    '@/lib/validate': { isUuid },
    '../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    '../StepUp': { useStepUp: () => ({ guard, prompt: null }) },
    'next/navigation': { useRouter: () => ({ refresh }) },
    './actions': { inviteStaff: invite },
    react: {
      useId: () => 'fixture',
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
  const exports = {} as { InviteForm: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    render: () => {
      at = 0;
      const nodes = elements(exports.InviteForm({ invitable }));
      return {
        field: (name: string) =>
          nodes.find((n) => n.props.id === `fixture-${name}` && n.props.onChange)?.props,
        confirm: nodes.find((n) => n.type === 'fixture-confirm')?.props,
        link: nodes.find((n) => n.type === 'a' && n.props.href === '/staff')?.props,
      };
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  guard.mockImplementation((action: () => Promise<ActionResult>) => action());
});
function fill(f: ReturnType<typeof fixture>) {
  f
    .render()
    .field('email')
    ?.onChange?.({ target: { value: email } });
  f
    .render()
    .field('role')
    ?.onChange?.({ target: { value: 'SUPPORT' } });
  f
    .render()
    .field('justification')
    ?.onChange?.({ target: { value: reason } });
}
it('ambiguous invite preserves address, role and reason, locks duplicate send and exposes read-only list link', async () => {
  const f = fixture();
  fill(f);
  invite.mockResolvedValue({ actionUnconfirmed: true, error: 'Unconfirmed' });
  const send = f.render().confirm?.onConfirm;
  await Promise.all([send?.(), send?.()]);
  expect(invite).toHaveBeenCalledExactlyOnceWith(email, 'SUPPORT', '', reason);
  expect(f.render().confirm?.disabled).toBe(true);
  expect(f.render().field('email')?.value).toBe(email);
  expect(f.render().field('justification')?.value).toBe(reason);
  expect(f.render().link).toBeDefined();
  await f.render().confirm?.onConfirm?.();
  expect(invite).toHaveBeenCalledTimes(1);
});
it('shared factor transition uncertainty also blocks a new invitation while retaining draft', async () => {
  const f = fixture();
  fill(f);
  guard.mockResolvedValue({ actionUnconfirmed: true, error: 'Synthetic factor/retry ambiguity' });
  await f.render().confirm?.onConfirm?.();
  expect(f.render().confirm?.disabled).toBe(true);
  expect(f.render().field('email')?.value).toBe(email);
  expect(invite).not.toHaveBeenCalled();
});
it('exact confirmed receipt clears private address and refreshes actual masked invitation list', async () => {
  const f = fixture();
  fill(f);
  invite.mockResolvedValue({
    success: 'Synthetic confirmed',
    invitation: { id: '00000000-0000-4000-8000-000000000001' },
  });
  await f.render().confirm?.onConfirm?.();
  expect(f.render().field('email')?.value).toBe('');
  expect(f.render().field('justification')?.value).toBe('');
  expect(refresh).toHaveBeenCalledTimes(1);
});
