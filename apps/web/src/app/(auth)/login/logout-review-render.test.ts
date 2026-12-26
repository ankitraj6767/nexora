import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { parseLogoutReview } from '@/lib/logout-status';
const redirect = new Error('synthetic redirect');
function loadPage(localCleared: boolean, hasSession: boolean) {
  const exports: Record<string, unknown> = {};
  const capabilities = vi.fn(() =>
    Promise.resolve({ phone: false, passkey: false, google: false, apple: false }),
  );
  const go = vi.fn(() => {
    throw redirect;
  });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: React.ReactNode }) =>
        jsx('a', { href, children }),
    },
    'next/navigation': { redirect: go },
    '@/lib/session': { hasSession: () => Promise.resolve(hasSession) },
    '@/lib/logout-status': {
      parseLogoutReview,
      localLogoutVerified: () => Promise.resolve(localCleared),
    },
    '../AuthForm': { AuthForm: () => jsx('div', { children: 'Synthetic sign-in credentials' }) },
    '../actions': { signIn: vi.fn() },
    '@/lib/capabilities': { signInCapabilities: capabilities },
    '@/lib/oauth': { oauthErrorMessage: () => undefined },
    '../ProviderButtons': { ProviderButtons: () => null },
    './PasskeyLogin': { PasskeyLogin: () => null },
    '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
  };
  const code = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const load = compileFunction(code, ['exports', 'require']) as (
    target: typeof exports,
    find: (name: string) => unknown,
  ) => void;
  load(exports, (name) => {
    if (!(name in deps)) throw Error('Unknown dependency ' + name);
    return deps[name];
  });
  const page = exports.default as typeof import('./page').default;
  return {
    capabilities,
    go,
    render: async (logout?: string) =>
      renderToStaticMarkup(await page({ searchParams: Promise.resolve({ logout }) })),
  };
}
it('local cookie failure displays only read-only review, not login form or provider request', async () => {
  const t = loadPage(false, true);
  const html = await t.render('local');
  expect(html).toContain('auth.logoutReviewTitle');
  expect(html).toContain('auth.logoutLocalUnconfirmed');
  expect(html).toContain('href="/settings/security"');
  expect(html).not.toContain('Synthetic sign-in credentials');
  expect(t.capabilities).not.toHaveBeenCalled();
  expect(t.go).not.toHaveBeenCalled();
});
it('remote unconfirmed with local absence gives truthful notice and normal sign-in; local failure resolved does not claim remote uncertainty', async () => {
  const a = loadPage(true, false);
  const remote = await a.render('remote');
  expect(remote).toContain('auth.logoutRemoteUnconfirmed');
  expect(remote).toContain('Synthetic sign-in credentials');
  const both = await a.render('both');
  expect(both).toContain('auth.logoutRemoteUnconfirmed');
  const local = await a.render('local');
  expect(local).not.toContain('auth.logoutRemoteUnconfirmed');
  expect(local).toContain('Synthetic sign-in credentials');
});
it('ordinary login still redirects a signed-in user; remote review cannot silently ignore remaining cookie', async () => {
  const t = loadPage(false, true);
  await expect(t.render()).rejects.toBe(redirect);
  expect(t.go).toHaveBeenCalledExactlyOnceWith('/feed');
  const both = await t.render('remote');
  expect(both).toContain('auth.logoutLocalUnconfirmed');
  expect(both).toContain('auth.logoutBothUnconfirmed');
  expect(both).not.toContain('Synthetic sign-in credentials');
});
