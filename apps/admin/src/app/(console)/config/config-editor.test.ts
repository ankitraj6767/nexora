import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import type { RuntimeSetting } from '@/lib/types';
import type { ConfigActionResult } from './actions';

type Component = typeof import('./ConfigEditor').ConfigEditor;
type Props = {
  children?: ReactNode;
  id?: string;
  label?: string;
  type?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  onChange?: (event: { target: { value: string; checked: boolean } }) => void;
  onConfirm?: () => Promise<void>;
  onClick?: () => Promise<void>;
  result?: ConfigActionResult | null;
};
const original: RuntimeSetting = {
  key: 'limits.synthetic-test',
  type: 'INTEGER',
  description: 'Synthetic',
  min: '1',
  max: '100',
  effectiveValue: '5',
  defaultValue: '5',
  version: 0,
  rateLimit: false,
};
const newer = { ...original, override: '12', effectiveValue: '12', version: 1 };
const note = 'Synthetic audit justification for setting';
const write = vi.fn(),
  read = vi.fn();
const source = ts.transpileModule(
  readFileSync(new URL('./ConfigEditor.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ConfigEditor.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { ConfigEditor: Component },
  dependency: (name: string) => unknown,
) => void;
function elements(node: ReactNode): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  return [node, ...Children.toArray(node.props.children).flatMap(elements)];
}
function fixture(setting: RuntimeSetting = original) {
  const hooks: unknown[] = [];
  let at = 0;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/limits': { JUSTIFICATION_MIN: 20, REASON_MAX: 500 },
    '../Confirm': { ConfirmButton: 'fixture-confirm', Feedback: 'fixture-feedback' },
    '../StepUp': {
      useStepUp: () => ({
        guard: (action: () => Promise<ConfigActionResult>) => action(),
        prompt: null,
      }),
    },
    './actions': { writeSetting: write, reloadSetting: read },
    react: {
      useId: () => 'cfg',
      useState: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = initial;
        return [
          hooks[slot],
          (value: unknown) => {
            hooks[slot] = value;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const slot = at++;
        if (!(slot in hooks)) hooks[slot] = { current: initial };
        return hooks[slot];
      },
    },
  };
  const exports = {} as { ConfigEditor: Component };
  load(exports, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  function render() {
    at = 0;
    const nodes = elements(exports.ConfigEditor({ setting }));
    const byId = (id: string) => nodes.find((n) => n.props.id === `cfg-${id}`);
    const confirm = nodes.find((n) => n.type === 'fixture-confirm');
    const reload = nodes.find(
      (n) => n.type === 'button' && n.props.children === 'Reload the current value',
    );
    return {
      value: byId('value')?.props.value,
      note: byId('note')?.props.value,
      type: (field: string, value: string) =>
        byId(field)?.props.onChange?.({ target: { value, checked: false } }),
      toggleRevert: () =>
        nodes
          .find((n) => n.type === 'input' && n.props.type === 'checkbox')
          ?.props.onChange?.({ target: { value: '', checked: true } }),
      confirm: () => {
        if (!confirm?.props.onConfirm) throw Error('Missing confirm');
        return confirm.props.onConfirm();
      },
      disabled: confirm?.props.disabled,
      hasReload: Boolean(reload),
      reload: () => {
        if (!reload?.props.onClick) throw Error('Missing reload');
        return reload.props.onClick();
      },
      result: nodes.find((n) => n.type === 'fixture-feedback')?.props.result,
    };
  }
  return { render };
}
beforeEach(() => vi.resetAllMocks());
it('explicit duplicate confirmation calls once and only confirmed receipt clears draft', async () => {
  const view = fixture();
  view.render().type('value', '10');
  view.render().type('note', note);
  const same = view.render();
  expect(same.disabled).toBe(false);
  write.mockResolvedValue({
    setting: { ...newer, override: '10', effectiveValue: '10' },
    success: 'Confirmed',
  });
  await Promise.all([same.confirm(), same.confirm()]);
  expect(write).toHaveBeenCalledExactlyOnceWith(original, '10', note);
  expect(view.render().value).toBe('10');
  expect(view.render().note).toBe('');
  expect(view.render().result?.success).toBe('Confirmed');
});
it('transport ambiguity preserves draft and blocks all writes until explicit fresh read', async () => {
  const view = fixture();
  view.render().type('value', '15');
  view.render().type('note', note);
  write.mockRejectedValue(Error('transport'));
  await view.render().confirm();
  expect(view.render().disabled).toBe(true);
  expect(view.render().hasReload).toBe(true);
  expect(view.render().value).toBe('15');
  expect(view.render().note).toBe(note);
  await view.render().confirm();
  expect(write).toHaveBeenCalledTimes(1);
  read.mockResolvedValue({ setting: newer });
  await view.render().reload();
  expect(read).toHaveBeenCalledExactlyOnceWith(original);
  expect(write).toHaveBeenCalledTimes(1);
  expect(view.render().value).toBe('15');
  expect(view.render().note).toBe(note);
  expect(view.render().disabled).toBe(false);
  write.mockResolvedValue({
    setting: { ...newer, override: '15', effectiveValue: '15', version: 2 },
    success: 'Confirmed',
  });
  await view.render().confirm();
  expect(write).toHaveBeenNthCalledWith(2, newer, '15', note);
});
it('409 recovery rejects a stale same version snapshot, then permits explicit new confirmation only', async () => {
  const view = fixture();
  view.render().type('value', '15');
  view.render().type('note', note);
  write.mockResolvedValue({ check: true, code: 'CONFLICT', error: 'Conflict' });
  await view.render().confirm();
  read.mockResolvedValueOnce({ setting: original }).mockResolvedValueOnce({ setting: newer });
  await view.render().reload();
  expect(view.render().disabled).toBe(true);
  expect(view.render().result?.error).toContain('newer version');
  await view.render().reload();
  expect(view.render().disabled).toBe(false);
  expect(view.render().value).toBe('15');
  expect(view.render().note).toBe(note);
  expect(write).toHaveBeenCalledTimes(1);
});
it('confirmed default on read does not reinterpret uncertain revert as a new override', async () => {
  const view = fixture(newer);
  view.render().toggleRevert();
  view.render().type('note', note);
  write.mockResolvedValue({ check: true, error: 'Unknown' });
  await view.render().confirm();
  expect(write).toHaveBeenCalledExactlyOnceWith(newer, null, note);
  read.mockResolvedValue({ setting: { ...original, version: 2 } });
  await view.render().reload();
  expect(view.render().value).toBe('5');
  expect(view.render().note).toBe(note);
  expect(view.render().disabled).toBe(true);
  expect(write).toHaveBeenCalledTimes(1);
});
