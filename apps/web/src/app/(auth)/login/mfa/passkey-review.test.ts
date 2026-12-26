import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
function mount(result: { error: string; code: string }) {
  const exports: Record<string, unknown> = {};
  const slots: unknown[] = [];
  let i = 0,
    work: Promise<void> | undefined;
  const begin = vi.fn(() => Promise.resolve({ ok: true, options: 'synthetic-options' }));
  const finish = vi.fn(() => Promise.resolve(result));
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
    '../../actions': { beginPasskeySignIn: begin, finishPasskeySignIn: finish },
    '@/lib/webauthn-client': {
      getAssertion: () => Promise.resolve('synthetic-assertion'),
      webauthnSupported: () => true,
      describeWebauthnError: () => 'synthetic error',
    },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./PasskeyButton.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText;
  const load = compileFunction(code, ['exports', 'require']) as (
    target: typeof exports,
    find: (name: string) => unknown,
  ) => void;
  load(exports, (name) => {
    if (!(name in deps)) throw Error('Unknown dependency ' + name);
    return deps[name];
  });
  const component = exports.PasskeyButton as typeof import('./PasskeyButton').PasskeyButton;
  const render = () => {
    i = 0;
    return component({ primary: true });
  };
  type Props = { children?: ReactNode; onClick?: () => void };
  function elements(node: ReactNode): ReactElement<Props>[] {
    if (!isValidElement<Props>(node)) return [];
    return [node, ...Children.toArray(node.props.children).flatMap(elements)];
  }
  return {
    begin,
    finish,
    click: () =>
      elements(render())
        .find((row) => row.type === 'button')
        ?.props.onClick?.(),
    settle: () => work,
    html: () => renderToStaticMarkup(render()),
  };
}
it('retires an ambiguous consumed passkey assertion and fences immediate duplicate ceremony starts', async () => {
  const t = mount({ error: 'Could not confirm', code: 'LOGIN_REVIEW' });
  t.click();
  t.click();
  await t.settle();
  expect(t.begin).toHaveBeenCalledTimes(1);
  expect(t.finish).toHaveBeenCalledExactlyOnceWith('synthetic-assertion');
  expect(t.html()).toContain('href="/login"');
  expect(t.html()).not.toContain('auth.mfa.usePasskey');
  t.click();
  expect(t.finish).toHaveBeenCalledTimes(1);
});
it('keeps an explicitly refused passkey available for a new deliberate ceremony', async () => {
  const t = mount({ error: 'Not accepted', code: 'PASSKEY_NOT_ACCEPTED' });
  t.click();
  await t.settle();
  expect(t.html()).toContain('auth.mfa.usePasskey');
  expect(t.html()).not.toContain('href="/login"');
});
