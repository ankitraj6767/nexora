import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ActionResult } from '@/lib/action-result';
type Props = {
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
  onConfirm?: () => Promise<void>;
  onClick?: () => void;
  id?: string;
  value?: string;
  onChange?: (event: { target: { value: string } }) => void;
};
type Component = typeof import('./AccountStateForm').AccountStateForm;
const userId = '00000000-0000-4000-8000-000000000001',
  reason = 'Synthetic account state review reason';
const change = vi.fn(),
  read = vi.fn(),
  refresh = vi.fn(),
  guard = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./AccountStateForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'AccountStateForm.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { AccountStateForm: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture() {
  const hooks: unknown[] = [];
  let at = 0;
  const publish = vi.fn();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': { humanise: (value: string) => value },
    '@/lib/limits': { JUSTIFICATION_MIN: 20, REASON_MAX: 500 },
    '../../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    '../../StepUp': { useStepUp: () => ({ guard, prompt: null }) },
    'next/navigation': { useRouter: () => ({ refresh }) },
    './actions': { changeAccountState: change, reloadAccountState: read },
    './AccountSessionRead': { useAccountSessionRead: () => ({ publish }) },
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
  const exports = {} as { AccountStateForm: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    publish,
    render: () => {
      at = 0;
      const nodes = elements(
        exports.AccountStateForm({ userId, handle: 'synthetic', currentState: 'ACTIVE' }),
      );
      return {
        confirm: nodes.find((n) => n.type === 'fixture-confirm')?.props,
        radio: (state: string) =>
          nodes.find((n) => n.type === 'input' && n.props.value === state)?.props,
        read: nodes.find((n) => n.type === 'button' && n.props.children === 'Read current account')
          ?.props,
        reason: nodes.find((n) => n.props.id === 'state-reason')?.props,
      };
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  guard.mockImplementation((action: () => Promise<ActionResult>) => action());
});
function prepare(f: ReturnType<typeof fixture>) {
  f
    .render()
    .radio('SUSPENDED')
    ?.onChange?.({ target: { value: 'SUSPENDED' } });
  f.render().reason?.onChange?.({ target: { value: reason } });
}
it('ambiguous receipt preserves reason and exact displayed state; only read unlocks without replay', async () => {
  const f = fixture();
  prepare(f);
  change.mockResolvedValue({ accountStateUnconfirmed: true, error: 'Unconfirmed' });
  const confirm = f.render().confirm?.onConfirm;
  await Promise.all([confirm?.(), confirm?.()]);
  expect(change).toHaveBeenCalledExactlyOnceWith(userId, 'ACTIVE', 'SUSPENDED', reason);
  expect(f.render().confirm?.disabled).toBe(true);
  expect(f.render().reason?.value).toBe(reason);
  expect(f.publish).toHaveBeenCalledExactlyOnceWith({ userId, value: null });
  read.mockResolvedValue({ currentAccountState: { userId, state: 'ACTIVE' } });
  f.render().read?.onClick?.();
  await vi.waitFor(() => expect(f.render().confirm?.disabled).toBe(false));
  expect(change).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledExactlyOnceWith(userId);
  expect(f.render().reason?.value).toBe(reason);
});
it('native step-up guard retries only same confirmed input; successful receipt then independent read', async () => {
  const f = fixture();
  prepare(f);
  change.mockResolvedValueOnce({ needsStepUp: true }).mockResolvedValueOnce({
    success: 'Account moved to SUSPENDED.',
    confirmedAccountState: { userId, state: 'SUSPENDED' },
  });
  guard.mockImplementation(async (action: () => Promise<ActionResult>) => {
    const first = await action();
    expect(first.needsStepUp).toBe(true);
    return action();
  });
  read.mockResolvedValue({
    currentAccountState: { userId, state: 'SUSPENDED' },
    currentSessions: [],
  });
  await f.render().confirm?.onConfirm?.();
  expect(change.mock.calls).toEqual([
    [userId, 'ACTIVE', 'SUSPENDED', reason],
    [userId, 'ACTIVE', 'SUSPENDED', reason],
  ]);
  expect(read).toHaveBeenCalledExactlyOnceWith(userId);
  expect(f.render().radio('ACTIVE')).toBeDefined();
  expect(f.publish.mock.calls).toEqual([[{ userId, value: null }], [{ userId, value: [] }]]);
  expect(f.render().reason?.value).toBe('');
});
it('confirmed receipt with failed independent read does not enable another transition', async () => {
  const f = fixture();
  prepare(f);
  change.mockResolvedValue({
    success: 'Account moved to SUSPENDED.',
    confirmedAccountState: { userId, state: 'SUSPENDED' },
  });
  read.mockResolvedValue({ error: 'Read failed' });
  await f.render().confirm?.onConfirm?.();
  expect(f.render().confirm?.disabled).toBe(true);
  expect(f.render().read).toBeDefined();
  expect(f.publish).toHaveBeenCalledExactlyOnceWith({ userId, value: null });
  expect(change).toHaveBeenCalledTimes(1);
});

it('generic guarded transport uncertainty locks account actions without clearing the draft', async () => {
  const f = fixture();
  prepare(f);
  guard.mockResolvedValue({
    actionUnconfirmed: true,
    error: 'Synthetic factor or retry transport uncertainty',
  });
  await f.render().confirm?.onConfirm?.();
  expect(f.render().confirm?.disabled).toBe(true);
  expect(f.render().reason?.value).toBe(reason);
  expect(f.render().read).toBeDefined();
  expect(f.publish).toHaveBeenCalledExactlyOnceWith({ userId, value: null });
});
