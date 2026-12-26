import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';

type Props = { children?: ReactNode; role?: string; disabled?: boolean; onClick?: () => void };
const scope = { userId: '00000000-0000-4000-8000-000000000001', binding: 'a'.repeat(64) };
const begin = vi.fn(),
  finish = vi.fn(),
  assertion = vi.fn(),
  supported = vi.fn(),
  reload = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./HardwareFactorUpgrade.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'HardwareFactorUpgrade.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Component = typeof import('./HardwareFactorUpgrade').HardwareFactorUpgrade;
const load = compileFunction(source, ['exports', 'require', 'window']) as (
  exports: { HardwareFactorUpgrade: Component },
  dep: (name: string) => unknown,
  window: { location: { reload: typeof reload } },
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs },
    '@/lib/staff-webauthn': {
      staffPasskeySupported: supported,
      getStaffAssertion: assertion,
      describeStaffPasskeyError: () => 'Synthetic cancellation',
    },
    './hardware-upgrade-actions': { beginHardwareUpgrade: begin, finishHardwareUpgrade: finish },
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
  const exports = {} as { HardwareFactorUpgrade: Component };
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error(name);
      return deps[name];
    },
    { location: { reload } },
  );
  return {
    render: () => {
      at = 0;
      const nodes = elements(exports.HardwareFactorUpgrade({ scope }));
      return {
        button: nodes.find((n) => n.type === 'button' && n.props.children !== 'Reload console')
          ?.props,
        reload: nodes.find((n) => n.type === 'button' && n.props.children === 'Reload console')
          ?.props,
        alert: nodes.find((n) => n.props.role === 'alert')?.props,
      };
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  supported.mockReturnValue(true);
});
it('exact hardware confirmation refreshes same session once without token replacement or silent second action', async () => {
  const f = fixture(),
    options = { challenge: 'Synthetic public challenge' };
  begin.mockResolvedValue({ success: 'Options confirmed', options });
  assertion.mockResolvedValue('Synthetic assertion');
  finish.mockResolvedValue({ success: 'Hardware confirmed' });
  const click = f.render().button?.onClick;
  click?.();
  click?.();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(begin).toHaveBeenCalledExactlyOnceWith(scope);
  expect(finish).toHaveBeenCalledExactlyOnceWith(scope, options.challenge, 'Synthetic assertion');
});
it('uncertain hardware receipt leaves explicit console refresh, not automatic replay', async () => {
  const f = fixture(),
    options = { challenge: 'Synthetic public challenge' };
  begin.mockResolvedValue({ success: 'Options confirmed', options });
  assertion.mockResolvedValue('Synthetic assertion');
  finish.mockRejectedValue(new Error('transport'));
  const click = f.render().button?.onClick;
  click?.();
  click?.();
  await vi.waitFor(() => expect(f.render().alert?.children).toContain('could not be confirmed'));
  expect(f.render().button?.disabled).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  expect(finish).toHaveBeenCalledOnce();
  click?.();
  expect(finish).toHaveBeenCalledOnce();
  f.render().reload?.onClick?.();
  expect(reload).toHaveBeenCalledOnce();
});
it('cancelled browser ceremony sends no factor response and no automatic refresh', async () => {
  const f = fixture();
  begin.mockResolvedValue({
    success: 'Options confirmed',
    options: { challenge: 'Synthetic challenge' },
  });
  assertion.mockRejectedValue(new Error('cancelled'));
  f.render().button?.onClick?.();
  await vi.waitFor(() => expect(f.render().alert?.children).toBe('Synthetic cancellation'));
  expect(finish).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(f.render().button?.disabled).toBe(false);
});
