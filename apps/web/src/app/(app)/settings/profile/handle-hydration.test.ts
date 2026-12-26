import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { handleShape, normaliseHandle } from './handle-receipts';

function fixture() {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  const effects: (() => (() => void) | undefined)[] = [];
  let i = 0;
  const check = vi.fn(() =>
    Promise.resolve({
      kind: 'checked',
      availability: {
        available: true,
        handle: 'other_handle',
        reason: null,
        suggestions: [],
        nextChangeAt: null,
      },
    }),
  );
  const save = vi.fn(() =>
    Promise.resolve({
      kind: 'changed',
      receipt: {
        handle: 'other_handle',
        previousHandle: 'fixture_handle',
        nextChangeAt: '2030-01-01T00:00:00Z',
      },
    }),
  );
  const refresh = vi.fn();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useId: () => 'fixture-id-' + i++,
      useState(initial: unknown) {
        const at = i++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] = value;
          },
        ];
      },
      useRef(initial: unknown) {
        const at = i++;
        if (!(at in slots)) slots[at] = { current: initial };
        return slots[at];
      },
      useEffect(fn: () => (() => void) | undefined) {
        effects.push(fn);
      },
    },
    'next/navigation': { useRouter: () => ({ refresh }) },
    '@/i18n/client': {
      useT: () => (key: string) => key,
      useLocale: () => ({ formatLocale: 'en-IN' }),
    },
    './handle-actions': { checkHandle: check, changeHandle: save },
    './handle-receipts': { handleShape, normaliseHandle },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./HandleEditor.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const load = compileFunction(code, ['exports', 'require']) as (
    target: typeof exports,
    find: (name: string) => unknown,
  ) => void;
  load(exports, (name) => {
    if (!(name in deps)) throw Error('Unknown dependency ' + name);
    return deps[name];
  });
  const render = () => {
    i = 0;
    return (exports.HandleEditor as typeof import('./HandleEditor').HandleEditor)({
      userId: 'fixture-owner',
      currentHandle: 'fixture_handle',
    });
  };
  type Props = {
    children?: ReactNode;
    disabled?: boolean;
    value?: string;
    onClick?: () => Promise<void>;
    onChange?: (event: { currentTarget: { value: string } }) => void;
  };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  const input = () => elements(render()).find((row) => row.type === 'input');
  const button = (copy: string) =>
    elements(render()).find((row) => row.type === 'button' && row.props.children === copy);
  return {
    check,
    save,
    refresh,
    input,
    button,
    hydrate: () => effects.splice(0).forEach((fn) => fn()),
    edit: (value: string) => input()?.props.onChange?.({ currentTarget: { value } }),
  };
}
it('SSR is inert, then mounted availability and cooldown-bound save remain one deliberate receipt', async () => {
  const t = fixture();
  expect(t.input()?.props.disabled).toBe(true);
  t.edit('other_handle');
  expect(t.input()?.props.value).toBe('fixture_handle');
  await t.button('settings.handleEditor.check')?.props.onClick?.();
  expect(t.check).not.toHaveBeenCalled();
  expect(t.save).not.toHaveBeenCalled();
  t.hydrate();
  expect(t.input()?.props.disabled).toBe(false);
  t.edit('other_handle');
  expect(t.input()?.props.value).toBe('other_handle');
  expect(t.button('settings.handleEditor.save')?.props.disabled).toBe(true);
  await t.button('settings.handleEditor.check')?.props.onClick?.();
  expect(t.check).toHaveBeenCalledExactlyOnceWith(
    'fixture-owner',
    'fixture_handle',
    'other_handle',
  );
  expect(t.button('settings.handleEditor.save')?.props.disabled).toBe(false);
  await t.button('settings.handleEditor.save')?.props.onClick?.();
  expect(t.save).toHaveBeenCalledExactlyOnceWith('fixture-owner', 'fixture_handle', 'other_handle');
  expect(t.refresh).toHaveBeenCalledTimes(1);
  expect(t.button('settings.handleEditor.save')?.props.disabled).toBe(true);
});
