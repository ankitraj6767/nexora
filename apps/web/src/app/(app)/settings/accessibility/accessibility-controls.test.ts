import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

function mount() {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  const effects: (() => (() => void) | undefined)[] = [];
  const cleanup: (() => void)[] = [];
  let i = 0;
  const attrs = new Map<string, string>();
  const completions = new Map<string, (value: boolean) => void>();
  const save = vi.fn(
    (key: string, _value: string) =>
      new Promise<boolean>((resolve) => {
        completions.set(key, resolve);
      }),
  );
  const html = {
    getAttribute: (name: string) => attrs.get(name) ?? null,
    setAttribute: (name: string, value: string) => {
      attrs.set(name, value);
    },
    removeAttribute: (name: string) => {
      attrs.delete(name);
    },
  };
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      useState(initial: unknown) {
        const at = i++;
        if (!(at in slots)) slots[at] = initial;
        return [
          slots[at],
          (value: unknown) => {
            slots[at] =
              typeof value === 'function' ? (value as (old: unknown) => unknown)(slots[at]) : value;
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
    '@/lib/device-preference-client': { saveAccessibilityPreference: save },
    '@/i18n/client': { useT: () => (key: string) => key },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./AccessibilityForm.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const load = compileFunction(code, ['exports', 'require', 'document', 'window']) as (
    target: typeof exports,
    find: (name: string) => unknown,
    document: unknown,
    window: unknown,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error('Unknown dependency ' + name);
      return deps[name];
    },
    { documentElement: html },
    { location: { reload: vi.fn() } },
  );
  const render = (): ReactNode => {
    i = 0;
    return (exports.AccessibilityForm as typeof import('./AccessibilityForm').AccessibilityForm)({
      initial: { motion: 'system', textSize: 'default', contrast: 'system' },
    });
  };
  type Props = {
    name?: string;
    value?: string;
    disabled?: boolean;
    checked?: boolean;
    children?: ReactNode;
    onChange?: () => void;
  };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  const radio = (key: string, value: string) =>
    elements(render()).find(
      (row) => row.type === 'input' && row.props.name === key && row.props.value === value,
    );
  const fieldset = (key: string) =>
    elements(render()).find(
      (row) =>
        row.type === 'fieldset' &&
        elements(row).some((child) => child.type === 'input' && child.props.name === key),
    );
  return {
    attrs,
    save,
    radio,
    disabled: (key: string) => Boolean(fieldset(key)?.props.disabled),
    hydrate: () => {
      effects.splice(0).forEach((effect) => {
        const fn = effect();
        if (fn) cleanup.push(fn);
      });
    },
    unmount: () => cleanup.splice(0).forEach((fn) => fn()),
    choose: (key: string, value: string) => radio(key, value)?.props.onChange?.(),
    complete: async (key: string, value: boolean) => {
      completions.get(key)?.(value);
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

it('SSR disables all three groups until mount; pending choices are independent and same-key duplicate is ignored', async () => {
  const t = mount();
  for (const key of ['motion', 'textSize', 'contrast']) expect(t.disabled(key)).toBe(true);
  t.choose('motion', 'reduce');
  expect(t.save).not.toHaveBeenCalled();
  t.hydrate();
  for (const key of ['motion', 'textSize', 'contrast']) expect(t.disabled(key)).toBe(false);
  t.choose('textSize', 'larger');
  t.choose('textSize', 'large');
  t.choose('contrast', 'more');
  expect(t.save.mock.calls).toEqual([
    ['textSize', 'larger'],
    ['contrast', 'more'],
  ]);
  expect(t.attrs.get('data-text-size')).toBe('larger');
  expect(t.disabled('textSize')).toBe(true);
  expect(t.disabled('motion')).toBe(false);
  await t.complete('contrast', true);
  expect(t.disabled('contrast')).toBe(false);
  expect(t.attrs.get('data-contrast')).toBe('more');
  await t.complete('textSize', false);
  expect(t.radio('textSize', 'default')?.props.checked).toBe(true);
  expect(t.attrs.has('data-text-size')).toBe(false);
  expect(t.attrs.get('data-contrast')).toBe('more');
  expect(t.disabled('textSize')).toBe(true);
  t.choose('textSize', 'large');
  expect(t.save).toHaveBeenCalledTimes(2);
  t.choose('motion', 'reduce');
  expect(t.save).toHaveBeenCalledTimes(3);
});

it('unmount restores only still-owned unconfirmed trials, retains independent confirmed controls and ignores late receipt', async () => {
  const t = mount();
  t.radio('motion', 'reduce');
  t.hydrate();
  t.choose('motion', 'reduce');
  await t.complete('motion', true);
  t.choose('textSize', 'larger');
  t.choose('contrast', 'more');
  // The next document/UI already changed contrast; do not overwrite it as part of retirement.
  t.attrs.set('data-contrast', 'later-choice');
  t.unmount();
  expect(t.attrs.get('data-motion')).toBe('reduce');
  expect(t.attrs.get('data-contrast')).toBe('later-choice');
  expect(t.attrs.has('data-text-size')).toBe(false);
  await t.complete('textSize', true);
  expect(t.attrs.has('data-text-size')).toBe(false);
});
