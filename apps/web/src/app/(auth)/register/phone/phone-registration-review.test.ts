import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as phoneReceipts from '../../phone-registration-receipts';
const number = '+10000000000';
function mount(result: {
  ok: boolean;
  phone?: string;
  destinationHint?: string;
  validForSeconds?: number;
  code?: string;
  error?: string;
}) {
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
    '@/i18n/client': {
      useT: () => (key: string, args?: { destination?: string }) => args?.destination ?? key,
    },
    '../../AuthForm': {
      AuthForm: () => jsx('div', { children: 'Synthetic registration code form' }),
    },
    '../../actions': { startPhoneRegistration: request, verifyPhoneRegistration: vi.fn() },
    '../BrowserTimezone': { BrowserTimezone: () => null },
    '../../phone-registration-receipts': phoneReceipts,
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./PhoneRegister.tsx', import.meta.url), 'utf8'),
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
    { location: { pathname: '/register/phone' } },
  );
  const component = exports.PhoneRegister as typeof import('./PhoneRegister').PhoneRegister;
  const render = () => {
    i = 0;
    return component({ countries: [] });
  };
  type Props = {
    children?: ReactNode;
    onChange?: (event: unknown) => void;
    onSubmit?: (event: unknown) => void;
  };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  const find = (type: string) => elements(render()).find((row) => row.type === type);
  find('input')?.props.onChange?.({ target: { value: number } });
  return {
    request,
    send: () => find('form')?.props.onSubmit?.({ preventDefault: () => undefined }),
    settle: () => work,
    html: () => renderToStaticMarkup(render()),
  };
}
const pending = { ok: true, phone: number, destinationHint: '+10•••••0000', validForSeconds: 300 };
it('opens only an exact masked confirmed SMS registration challenge and ignores immediate duplicates', async () => {
  const t = mount(pending);
  t.send();
  t.send();
  await t.settle();
  expect(t.request).toHaveBeenCalledExactlyOnceWith(number);
  expect(t.html()).toContain('Synthetic registration code form');
  expect(t.html()).toContain(pending.destinationHint);
  expect(t.html()).not.toContain(number);
});
it.each([
  { ok: false, code: 'PHONE_REGISTRATION_REVIEW' },
  { ...pending, phone: '+10000000001' },
  { ...pending, destinationHint: number },
  { ...pending, validForSeconds: 0 },
])(
  'retires uncertain or malformed start rather than guessing a destination or repeating',
  async (result) => {
    const t = mount(result);
    t.send();
    await t.settle();
    expect(t.html()).toContain('href="/register/phone"');
    expect(t.html()).toContain('href="/login"');
    expect(t.html()).not.toContain('Synthetic registration code form');
    t.send();
    expect(t.request).toHaveBeenCalledTimes(1);
  },
);
