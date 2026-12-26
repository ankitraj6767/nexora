import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import type { FormState } from './actions';
function render(
  state: FormState,
  options?: { secondary?: boolean; pending?: boolean; blocked?: boolean },
) {
  const exports: Record<string, unknown> = {};
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: { useActionState: () => [state, () => undefined, false] },
    'react-dom': { useFormStatus: () => ({ pending: options?.pending ?? false }) },
    '@/i18n/client': { useT: () => (key: string) => key },
  };
  const code = ts.transpileModule(
    readFileSync(new URL('./AuthForm.tsx', import.meta.url), 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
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
  const component = exports.AuthForm as typeof import('./AuthForm').AuthForm;
  return renderToStaticMarkup(
    component({
      action: () => Promise.resolve({}),
      submitLabel: 'Confirm recovery',
      pendingLabel: 'Saving',
      interactionPending: options?.blocked ?? false,
      afterSubmit: options?.secondary
        ? createElement('button', { type: 'button' }, 'Synthetic resend')
        : undefined,
      children: [
        createElement('input', {
          key: 'token',
          type: 'hidden',
          name: 'token',
          value: 'synthetic-fixture',
        }),
        createElement('input', { key: 'password', type: 'password', name: 'password' }),
      ],
    }),
  );
}
it('keeps ordinary auth correction and submission available on explicit refusal', () => {
  const html = render({ code: 'VALIDATION_FAILED', error: 'Correct the form' });
  expect(html).toContain('Correct the form');
  expect(html).toContain('name="token"');
  expect(html).toContain('name="password"');
  expect(html).toContain('Confirm recovery');
});
it.each([{ error: 'Could not confirm' }, { notice: 'Password was changed' }])(
  'retires credentials after recovery uncertainty or confirmed native change with local failure',
  (result) => {
    const html = render({ code: 'RECOVERY_REVIEW', ...result });
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/forgot-password"');
    expect(html).not.toContain('name="token"');
    expect(html).not.toContain('name="password"');
    expect(html).not.toContain('Confirm recovery');
  },
);
it.each(['REGISTRATION_REVIEW', 'VERIFICATION_REVIEW'])(
  'retires the signup/code form and offers only read-only verification/sign-in navigation on %s',
  (code) => {
    const html = render({
      code,
      error: 'Could not confirm',
      next: '/verify?email=fixture%40example.invalid',
    });
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/verify?email=fixture%40example.invalid"');
    expect(html).not.toContain('href="/forgot-password"');
    expect(html).not.toContain('name="token"');
    expect(html).not.toContain('name="password"');
    expect(html).not.toContain('Confirm recovery');
  },
);
it('does not offer a fresh verification action after native verification with local session failure', () => {
  const html = render({ code: 'VERIFICATION_REVIEW', error: 'Email verified, sign in' });
  expect(html).toContain('href="/login"');
  expect(html).not.toContain('href="/verify');
  expect(html).not.toContain('Confirm recovery');
});

it('retires all phone registration secondary controls together with an uncertain or already verified form', () => {
  const uncertain = render(
    { code: 'PHONE_REGISTRATION_REVIEW', next: '/register/phone', error: 'Review' },
    { secondary: true },
  );
  expect(uncertain).toContain('href="/register/phone"');
  expect(uncertain).toContain('href="/login"');
  expect(uncertain).not.toContain('Synthetic resend');
  expect(uncertain).not.toContain('name="password"');
  const confirmed = render(
    { code: 'PHONE_REGISTRATION_REVIEW', error: 'Sign in' },
    { secondary: true },
  );
  expect(confirmed).not.toContain('href="/register/phone"');
  expect(confirmed).not.toContain('Synthetic resend');
});
it('disables secondary controls while verifying and submit while another deliberate action is pending', () => {
  const verifying = render({}, { secondary: true, pending: true });
  expect(verifying).toContain('<fieldset disabled');
  expect(verifying).toContain('Synthetic resend');
  const requesting = render({}, { secondary: true, blocked: true });
  expect(requesting).toMatch(/<button type="submit"[^>]*disabled/);
});
it('retires ambiguous phone sign-in credential and secondary actions, returning only to a fresh sign-in path', () => {
  const html = render(
    { code: 'PHONE_SIGNIN_REVIEW', next: '/login/phone', error: 'Review' },
    { secondary: true },
  );
  expect(html).toContain('href="/login/phone"');
  expect(html).toContain('href="/login"');
  expect(html).not.toContain('Synthetic resend');
  expect(html).not.toContain('name="password"');
});

it.each(['LOGIN_REVIEW', 'OAUTH_SIGNUP_REVIEW'])(
  'retires the underlying consumed credential and secondary controls on %s',
  (code) => {
    const html = render({ code, error: 'Start a fresh sign-in' }, { secondary: true });
    expect(html).toContain('href="/login"');
    expect(html).not.toContain('Confirm recovery');
    expect(html).not.toContain('Synthetic resend');
    expect(html).not.toContain('name="token"');
  },
);
