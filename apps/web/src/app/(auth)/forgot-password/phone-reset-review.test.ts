import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
const phone = '+10000000000';
function mount(result: { ok: boolean; phone?: string; code?: string; error?: string }) {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  let i = 0,
    work: Promise<void> | undefined;
  const request = vi.fn(() => Promise.resolve(result));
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
      useEffect: () => undefined,
      useTransition() {
        return [
          false,
          (fn: () => Promise<void>) => {
            work = fn();
          },
        ];
      },
    },
    '@/i18n/client': { useT: () => (key: string) => key },
    '../AuthForm': { AuthForm: () => jsx('div', { children: 'Synthetic code form' }) },
    '../actions': { requestPhonePasswordReset: request },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./PhoneReset.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    },
  ).outputText;
  const load = compileFunction(code, ['exports', 'require', 'window']) as (
    target: typeof exports,
    find: (name: string) => unknown,
    window: unknown,
  ) => void;
  load(
    exports,
    (name) => {
      if (!(name in deps)) throw Error('Unknown dependency ' + name);
      return deps[name];
    },
    { location: { pathname: '/forgot-password' } },
  );
  const component = exports.PhoneReset as typeof import('./PhoneReset').PhoneReset;
  const render = () => {
    i = 0;
    return component();
  };
  type Props = {
    children?: ReactNode;
    onClick?: () => void;
    onChange?: (event: unknown) => void;
    onSubmit?: (event: unknown) => void;
  };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  const find = (type: string) => elements(render()).find((row) => row.type === type);
  find('button')?.props.onClick?.();
  find('input')?.props.onChange?.({ target: { value: phone } });
  return {
    request,
    send: () => find('form')?.props.onSubmit?.({ preventDefault: () => undefined }),
    settle: () => work,
    html: () => renderToStaticMarkup(render()),
  };
}
it('opens only the matching acknowledged phone reset step and suppresses duplicate send', async () => {
  const t = mount({ ok: true, phone });
  t.send();
  t.send();
  await t.settle();
  expect(t.request).toHaveBeenCalledExactlyOnceWith(phone);
  expect(t.html()).toContain('Synthetic code form');
});
it.each([
  { ok: false, code: 'RECOVERY_REVIEW' },
  { ok: true, phone: '+10000000001' },
])('retires unconfirmed or mismatched phone request and never opens code form', async (result) => {
  const t = mount(result);
  t.send();
  await t.settle();
  expect(t.html()).toContain('href="/forgot-password"');
  expect(t.html()).toContain('href="/login"');
  expect(t.html()).not.toContain('Synthetic code form');
  t.send();
  expect(t.request).toHaveBeenCalledTimes(1);
});
