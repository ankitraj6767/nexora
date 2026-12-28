import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { safeReturnPath } from '@/lib/validate';
import type { StaffFactor } from '@/lib/staff-mfa';

type Props = {
  children?: ReactNode;
  disabled?: boolean;
  role?: string;
  id?: string;
  onClick?: () => void;
  onSubmit?: (e: { preventDefault: () => void; currentTarget: object }) => void;
};
const begin = vi.fn(),
  finish = vi.fn(),
  code = vi.fn(),
  cancel = vi.fn(),
  assertion = vi.fn(),
  supported = vi.fn(),
  assign = vi.fn();
const options = { challenge: 'synthetic options' };
const data = new FormData();
data.set('code', '123456');
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(methods: StaffFactor[], passkeysAvailable = true) {
  let at = 0;
  const hooks: unknown[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/validate': { safeReturnPath },
    '@/lib/staff-webauthn': {
      staffPasskeySupported: supported,
      getStaffAssertion: assertion,
      describeStaffPasskeyError: () => 'Synthetic passkey cancellation',
    },
    './actions': {
      beginStaffPasskeySignIn: begin,
      finishStaffPasskeySignIn: finish,
      completeMfa: code,
      cancelStaffMfa: cancel,
    },
    react: {
      useRef: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = { current: v };
        return hooks[i];
      },
      useState: (v: unknown) => {
        const i = at++;
        if (!(i in hooks)) hooks[i] = v;
        return [
          hooks[i],
          (next: unknown) => {
            hooks[i] = next;
          },
        ];
      },
    },
  };
  const source = ts.transpileModule(
    readFileSync(new URL('./StaffMfaForm.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'StaffMfaForm.tsx',
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  type Component = typeof import('./StaffMfaForm').StaffMfaForm;
  const exports = {} as { StaffMfaForm: Component };
  const load = compileFunction(source, ['exports', 'require', 'window', 'FormData']) as (
    exports: { StaffMfaForm: Component },
    dep: (name: string) => unknown,
    window: { location: { assign: typeof assign } },
    formData: () => FormData,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error(name);
      return deps[name];
    },
    { location: { assign } },
    function () {
      return data;
    },
  );
  return {
    render: () => {
      at = 0;
      const nodes = elements(
        exports.StaffMfaForm({ methods, passkeysAvailable, returnTo: '/users' }),
      );
      return {
        passkey: nodes.find(
          (n) =>
            n.type === 'button' &&
            (n.props.children === 'Use passkey' || n.props.children === 'Checking passkey…'),
        )?.props,
        form: nodes.find((n) => n.type === 'form')?.props,
        verify: nodes.find(
          (n) =>
            n.type === 'button' &&
            (n.props.children === 'Verify' || n.props.children === 'Verifying…'),
        )?.props,
        restart: nodes.find((n) => n.type === 'button' && n.props.children === 'Start again')
          ?.props,
        alert: nodes.find((n) => n.props.role === 'alert')?.props,
        input: nodes.find((n) => n.props.id === 'code')?.props,
        text: nodes.filter((n) => n.type === 'p').map((n) => n.props.children),
      };
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  supported.mockReturnValue(true);
});
it('passkey-only factor uses actual explicit button and one native navigation, no invented code form', async () => {
  const f = fixture(['webauthn']);
  expect(f.render().form).toBeUndefined();
  begin.mockResolvedValue({ ok: true, options });
  assertion.mockResolvedValue('synthetic assertion');
  finish.mockResolvedValue({ authenticated: true, redirectTo: '/users' });
  const click = f.render().passkey?.onClick;
  click?.();
  click?.();
  await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('/users'));
  expect(begin).toHaveBeenCalledOnce();
  expect(assertion).toHaveBeenCalledExactlyOnceWith(options);
  expect(finish).toHaveBeenCalledExactlyOnceWith('synthetic assertion');
  expect(code).not.toHaveBeenCalled();
});
it('code and passkey cannot race, code can still complete with exact native receipt', async () => {
  const f = fixture(['webauthn', 'totp', 'recovery-code']);
  code.mockResolvedValue({ authenticated: true, redirectTo: '/users' });
  const controls = f.render();
  controls.form?.onSubmit?.({ preventDefault: vi.fn(), currentTarget: {} });
  controls.passkey?.onClick?.();
  await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('/users'));
  expect(code).toHaveBeenCalledExactlyOnceWith({}, data);
  expect(begin).not.toHaveBeenCalled();
});
it('factor capability absent leaves actual offered code path but no passkey button', () => {
  const f = fixture(['webauthn', 'recovery-code'], false);
  expect(f.render().passkey).toBeUndefined();
  expect(f.render().form).toBeDefined();
  expect(f.render().input).toBeDefined();
});
it('browser cancellation never submits an assertion, allows a later explicit retry', async () => {
  const f = fixture(['webauthn']);
  begin.mockResolvedValue({ ok: true, options });
  assertion.mockRejectedValue(new Error('synthetic cancellation'));
  f.render().passkey?.onClick?.();
  await vi.waitFor(() => expect(f.render().alert?.children).toBe('Synthetic passkey cancellation'));
  expect(finish).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
  expect(f.render().passkey?.disabled).toBe(false);
});
it('lost assertion receipt blocks code and passkey until explicit restart; never retries automatically', async () => {
  const f = fixture(['webauthn', 'totp']);
  begin.mockResolvedValue({ ok: true, options });
  assertion.mockResolvedValue('synthetic assertion');
  finish.mockRejectedValue(new Error('transport'));
  f.render().passkey?.onClick?.();
  await vi.waitFor(() => expect(f.render().alert?.children).toContain('could not be confirmed'));
  expect(f.render().passkey?.disabled).toBe(true);
  expect(f.render().verify?.disabled).toBe(true);
  expect(finish).toHaveBeenCalledOnce();
  expect(assign).not.toHaveBeenCalled();
  cancel.mockResolvedValue({ redirectTo: '/login?next=%2Fusers' });
  f.render().restart?.onClick?.();
  await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('/login?next=%2Fusers'));
  expect(cancel).toHaveBeenCalledExactlyOnceWith('/users');
});

it('recovery guidance does not create a replacement factor or request', () => {
  const form = fixture(['webauthn'], false).render();
  expect(
    form.text.filter((value): value is string => typeof value === 'string').join(' '),
  ).toContain('Password recovery does not replace your required second factor.');
  expect(form.form).toBeUndefined();
  expect(form.passkey).toBeUndefined();
  expect(begin).not.toHaveBeenCalled();
  expect(code).not.toHaveBeenCalled();
});
