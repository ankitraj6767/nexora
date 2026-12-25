import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, Fragment, type ReactNode } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Page = () => Promise<ReactNode>;
const account = 'fixture-owner';
function load(own: unknown, headers: Headers, binding: string | null) {
  const exports = {} as { default: Page };
  const currentPasskeyBinding = vi.fn(() => Promise.resolve(binding));
  const api = vi.fn((_route: string, options: { onHeaders: (headers: Headers) => void }) => {
    return Promise.resolve().then(() => {
      options.onHeaders(headers);
      return own;
    });
  });
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/api': { api },
    '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
    '../../settings/security/passkey-session': { currentPasskeyBinding },
    '../../settings/profile/ProfileImages': {
      ProfileImageSlot: (props: {
        expectedUserId: string;
        binding: string;
        expectedMediaId: string | null;
      }) =>
        createElement('div', {
          'data-photo-owner': props.expectedUserId,
          'data-photo-binding': props.binding,
          'data-photo-asset': props.expectedMediaId,
        }),
    },
    '../OnboardingShell': {
      OnboardingShell: ({ children }: { children: ReactNode }) =>
        createElement(Fragment, null, children),
    },
    '../OnboardingAdvance': { OnboardingAdvance: () => createElement('button', null, 'Continue') },
  };
  const run = compileFunction(source, ['exports', 'require']) as (
    exports: { default: Page },
    require: (name: string) => unknown,
  ) => void;
  run(exports, (id) => {
    if (!(id in dependencies)) throw Error('Unexpected dependency ' + id);
    return dependencies[id];
  });
  return {
    render: async () => renderToStaticMarkup(await exports.default()),
    api,
    currentPasskeyBinding,
  };
}
const full = new Headers({ 'content-type': 'application/json' });
it('only renders the upload slot with the exact current own account and image association', async () => {
  const fixture = load(
    { userId: account, isSelf: true, avatarMediaId: 'fixture-asset' },
    full,
    'bound-session',
  );
  const html = await fixture.render();
  expect(html).toContain('data-photo-owner="fixture-owner"');
  expect(html).toContain('data-photo-binding="bound-session"');
  expect(html).toContain('data-photo-asset="fixture-asset"');
  expect(fixture.currentPasskeyBinding).toHaveBeenCalledExactlyOnceWith(account);
});
it.each([
  { own: null, headers: full, binding: null },
  { own: { userId: account, isSelf: false }, headers: full, binding: 'bound-session' },
  {
    own: { userId: account, isSelf: true },
    headers: new Headers({ 'content-type': 'application/json', 'content-range': 'bytes 0-1/20' }),
    binding: 'bound-session',
  },
  { own: { userId: account, isSelf: true }, headers: full, binding: null },
])(
  'does not expose an unbound or partial own photo upload slot, while retaining optional continuation',
  async ({ own, headers, binding }) => {
    const html = await load(own, headers, binding).render();
    expect(html).not.toContain('data-photo-owner');
    expect(html).toContain('settings.profilePage.reviewPhoto');
    expect(html).toContain('Continue');
  },
);
