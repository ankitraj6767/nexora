import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

function mount(mode: 'theme' | 'dataSaver') {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  const effects: (() => (() => void) | undefined)[] = [];
  const cleanup: (() => void)[] = [];
  let i = 0;
  let attribute: string | null = 'light';
  let resolve: (value: boolean) => void = () => {};
  const save = vi.fn(
    () =>
      new Promise<boolean>((done) => {
        resolve = done;
      }),
  );
  const reload = vi.fn();
  const html = {
    getAttribute: () => attribute,
    setAttribute: (_name: string, value: string) => {
      attribute = value;
    },
    removeAttribute: () => {
      attribute = null;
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
    '@/lib/device-preference-client': { saveDevicePreference: save },
    '@/i18n/client': { useT: () => (key: string) => key },
  };
  const source = mode === 'theme' ? './ThemePicker.tsx' : '../data-saver/DataSaverForm.tsx';
  const code = ts.transpileModule(readFileSync(new URL(source, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const load = compileFunction(code, ['exports', 'require', 'document', 'window']) as (
    target: typeof exports,
    find: (name: string) => unknown,
    document: unknown,
    window: unknown,
  ) => void;
  load(
    exports,
    (name: string) => {
      if (!(name in deps)) throw Error('Unknown dependency ' + name);
      return deps[name];
    },
    { documentElement: html },
    { location: { pathname: '/settings/' + mode, reload } },
  );
  const render = (): ReactNode => {
    i = 0;
    return mode === 'theme'
      ? (exports.ThemePicker as typeof import('./ThemePicker').ThemePicker)({ initial: 'light' })
      : (exports.DataSaverForm as typeof import('../data-saver/DataSaverForm').DataSaverForm)({
          initial: 'system',
          browserAsks: false,
        });
  };
  type Props = {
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
  const radio = (value: string) =>
    elements(render()).find((row) => row.type === 'input' && row.props.value === value);
  return {
    save,
    reload,
    html,
    radio,
    disabled: () => elements(render()).find((row) => row.type === 'fieldset')?.props.disabled,
    hydrate: () => {
      effects.splice(0).forEach((effect) => {
        const fn = effect();
        if (fn) cleanup.push(fn);
      });
    },
    unmount: () => cleanup.splice(0).forEach((fn) => fn()),
    choose: (value: string) => radio(value)?.props.onChange?.(),
    attr: () => attribute,
    complete: async (value: boolean) => {
      resolve(value);
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

it('theme is SSR-disabled, one mounted immediate trial rolls back exact DOM and radio on unconfirmed result', async () => {
  const t = mount('theme');
  expect(t.disabled()).toBe(true);
  t.choose('dark');
  expect(t.save).not.toHaveBeenCalled();
  t.hydrate();
  expect(t.disabled()).toBe(false);
  t.choose('dark');
  t.choose('system');
  expect(t.save).toHaveBeenCalledExactlyOnceWith('theme', 'dark');
  expect(t.attr()).toBe('dark');
  expect(t.disabled()).toBe(true);
  await t.complete(false);
  expect(t.attr()).toBe('light');
  expect(t.radio('light')?.props.checked).toBe(true);
  t.choose('dark');
  expect(t.save).toHaveBeenCalledTimes(1);
  expect(t.disabled()).toBe(true);
});

it('theme confirmed choice remains applied including system removal; pending unmount retires only its own trial', async () => {
  const t = mount('theme');
  t.radio('system');
  t.hydrate();
  t.choose('system');
  expect(t.attr()).toBeNull();
  await t.complete(true);
  expect(t.disabled()).toBe(false);
  t.choose('dark');
  expect(t.attr()).toBe('dark');
  t.unmount();
  expect(t.attr()).toBeNull();
  await t.complete(true);
  expect(t.attr()).toBeNull();
});

it('data saver awaits one exact cookie confirmation before native reload; unknown rolls back and retires', async () => {
  const t = mount('dataSaver');
  expect(t.disabled()).toBe(true);
  t.choose('on');
  expect(t.save).not.toHaveBeenCalled();
  t.hydrate();
  expect(t.disabled()).toBe(false);
  t.choose('on');
  t.choose('off');
  expect(t.save).toHaveBeenCalledExactlyOnceWith('dataSaver', 'on');
  expect(t.reload).not.toHaveBeenCalled();
  await t.complete(false);
  expect(t.radio('system')?.props.checked).toBe(true);
  expect(t.reload).not.toHaveBeenCalled();
  t.choose('off');
  expect(t.save).toHaveBeenCalledTimes(1);
});

it('data saver confirmed active mount reloads once, but retired mount cannot reload a later page', async () => {
  const t = mount('dataSaver');
  t.radio('on');
  t.hydrate();
  t.choose('on');
  await t.complete(true);
  expect(t.reload).toHaveBeenCalledTimes(1);
  expect(t.radio('on')?.props.checked).toBe(true);
  const stale = mount('dataSaver');
  stale.radio('on');
  stale.hydrate();
  stale.choose('on');
  stale.unmount();
  await stale.complete(true);
  expect(stale.reload).not.toHaveBeenCalled();
});
