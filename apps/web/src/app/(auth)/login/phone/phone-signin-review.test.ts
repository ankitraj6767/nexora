import { brand } from '@nexora/design-tokens';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as phoneRegistration from '../../phone-registration-receipts';
import * as phoneReceipts from '../../phone-signin-receipts';
const first = '+10000000000';
const other = '+10000000001';
const pending = {
  ok: true,
  phone: first,
  validFor: 'PT10M',
  notice: `If that number is on a ${brand.name} account, we've texted it a sign-in code.`,
};
type Result = {
  ok: boolean;
  phone?: string;
  notice?: string;
  validFor?: string;
  code?: string;
  error?: string;
};
function mount() {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  let i = 0,
    work: Promise<void> | undefined,
    resolve: ((result: Result) => void) | undefined;
  const request = vi.fn(
    () =>
      new Promise<Result>((done) => {
        resolve = done;
      }),
  );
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
    '../../AuthForm': {
      AuthForm: ({ children }: { children?: ReactNode }) => jsx('div', { children }),
    },
    '../../actions': { requestPhoneSignIn: request, verifyPhoneSignIn: vi.fn() },
    '../../phone-registration-receipts': phoneRegistration,
    '../../phone-signin-receipts': phoneReceipts,
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./PhoneSignIn.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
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
    { location: { pathname: '/login/phone' } },
  );
  const component = exports.PhoneSignIn as typeof import('./PhoneSignIn').PhoneSignIn;
  const render = () => {
    i = 0;
    return component({ hint: 'Synthetic country hint' });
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
  const change = find('input')?.props.onChange;
  change?.({ target: { value: first } });
  return {
    request,
    change: (value: string) => change?.({ target: { value } }),
    send: () => find('form')?.props.onSubmit?.({ preventDefault: () => undefined }),
    settle: async (result: Result) => {
      resolve?.(result);
      await work;
    },
    html: () => renderToStaticMarkup(render()),
  };
}
it('freezes the dispatched number even if old edit event fires while awaiting response, and ignores duplicate send', async () => {
  const t = mount();
  t.send();
  t.change(other);
  t.send();
  await t.settle(pending);
  expect(t.request).toHaveBeenCalledExactlyOnceWith(first);
  const html = t.html();
  expect(html).toContain('name="phone"');
  expect(html).toContain(`value="${first}"`);
  expect(html).not.toContain(other);
  expect(html).toContain('name="code"');
});
it.each([
  { ok: false, code: 'PHONE_SIGNIN_REVIEW' },
  { ...pending, phone: other },
  { ...pending, notice: 'wrong' },
  { ...pending, validFor: 'PT0S' },
])('retires uncertain or wrong-number receipt; no code form or duplicate send', async (result) => {
  const t = mount();
  t.send();
  await t.settle(result);
  expect(t.html()).toContain('href="/login/phone"');
  expect(t.html()).toContain('href="/login"');
  expect(t.html()).not.toContain('name="code"');
  t.send();
  expect(t.request).toHaveBeenCalledTimes(1);
});
