import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { param, queryOf } from '@/lib/read';
import { checkedAccountDetail, checkedSelfId } from './account-detail-read';
import { activeStaffRoles } from '../../staff/standing';

const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Page = typeof import('./page').default;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { default: Page },
  require: (name: string) => unknown,
) => void;
const userId = '00000000-0000-4000-8000-000000000001',
  otherId = '00000000-0000-4000-8000-000000000002';
const account = {
  userId,
  handle: 'synthetic_account',
  displayName: 'Synthetic account',
  state: 'ACTIVE',
  ageBand: 'ADULT_18_PLUS',
  accountType: 'PERSONAL',
  region: 'ROW',
  locale: 'en-IN',
  staff: true,
  restrictedProcessing: false,
  createdAt: '2026-12-27T12:00:00Z',
};
const nativeDetail = { account, roles: [], sessions: [] };
type Fixture =
  | { status: 'ok'; raw: unknown }
  | { status: 'forbidden' }
  | { status: 'not-found' }
  | { status: 'error'; message: string };
function setup(detail: Fixture, self: Fixture) {
  const checked = (fixture: Fixture, parse: (raw: unknown) => unknown) => {
    if (fixture.status !== 'ok') return fixture;
    const data = parse(fixture.raw);
    return data === null
      ? { status: 'error', message: 'Unconfirmed selected account receipt' }
      : { status: 'ok', data };
  };
  const readAccountDetail = vi.fn((selected: string) =>
    Promise.resolve(checked(detail, (raw) => checkedAccountDetail(raw, selected))),
  );
  const readAccountSelf = vi.fn(() => Promise.resolve(checked(self, checkedSelfId)));
  const apiOrForbidden = vi.fn().mockResolvedValue(null);
  const read = vi.fn().mockResolvedValue({ status: 'forbidden' });
  const target = (name: string) =>
    function Target({ userId }: { userId: string }) {
      return createElement('p', { 'data-control': name, 'data-target': userId });
    };
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    'next/navigation': {
      notFound: () => {
        throw Error('NATIVE_404');
      },
    },
    '@/lib/api': { apiOrForbidden },
    '@/lib/format': format,
    '@/lib/read': { param, queryOf, read },
    './account-detail-read': { readAccountDetail, readAccountSelf },
    '../../Panel': {
      Panel: ({ title, children }: { title: string; children: ReactNode }) =>
        createElement('section', null, createElement('h2', null, title), children),
      NoAccess: () => createElement('p', null, 'Denied fixture'),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      ErrorState: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      ReadFailure: ({ result }: { result: { status: string; message?: string } }) =>
        createElement('p', { role: 'alert' }, result.message ?? result.status),
      CursorPager: () => null,
    },
    '../../staff/standing': { activeStaffRoles },
    '../../staff/StaffAccessControls': {
      StaffAccessControls: ({ userId, self }: { userId: string; self: boolean }) =>
        createElement('p', {
          'data-control': 'staff',
          'data-target': userId,
          'data-self': String(self),
        }),
    },
    './AccountSessionRead': {
      AccountSessionRead: ({ children }: { children: ReactNode }) => children,
    },
    './AccountStateForm': { AccountStateForm: target('state') },
    './ContactReveal': { ContactReveal: target('contact') },
    './RolesPanel': { RolesPanel: target('role') },
    './SessionsPanel': { SessionsPanel: target('sessions') },
  };
  const out = {} as { default: Page };
  load(out, (name) => {
    if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
    return deps[name];
  });
  const render = () =>
    out
      .default({ params: Promise.resolve({ userId }), searchParams: Promise.resolve({}) })
      .then((tree) => renderToStaticMarkup(tree));
  return { render, readAccountDetail, readAccountSelf, apiOrForbidden, read };
}
it('withholds entire selected account and never reads dependent panels after mismatched native target', async () => {
  const fixture = setup(
    { status: 'ok', raw: { ...nativeDetail, account: { ...account, userId: otherId } } },
    { status: 'ok', raw: { userId, isSelf: true } },
  );
  const html = await fixture.render();
  expect(fixture.readAccountDetail).toHaveBeenCalledWith(userId);
  expect(html).toContain('Unconfirmed selected account receipt');
  expect(html).not.toContain('data-control=');
  expect(html).not.toContain('Synthetic account');
  expect(fixture.readAccountSelf).not.toHaveBeenCalled();
  expect(fixture.apiOrForbidden).not.toHaveBeenCalled();
  expect(fixture.read).not.toHaveBeenCalled();
});
it('native403/404 remain distinct and do not read dependent account data', async () => {
  const denied = setup({ status: 'forbidden' }, { status: 'forbidden' });
  expect(await denied.render()).toContain('forbidden');
  expect(denied.apiOrForbidden).not.toHaveBeenCalled();
  const missing = setup({ status: 'not-found' }, { status: 'forbidden' });
  await expect(missing.render()).rejects.toThrow('NATIVE_404');
  expect(missing.readAccountSelf).not.toHaveBeenCalled();
});
it('only enables current self-sensitive staff control after native self receipt; exact target retained for other controls', async () => {
  const unknown = setup(
    { status: 'ok', raw: nativeDetail },
    { status: 'ok', raw: { userId: otherId, isSelf: false } },
  );
  const html = await unknown.render();
  expect(html).toContain('Current reviewer identity is not confirmed');
  expect(html).not.toContain('data-control="staff"');
  expect(html).toContain('data-control="state" data-target="' + userId + '"');
  expect(html).toContain('data-control="contact" data-target="' + userId + '"');
  const own = setup(
    { status: 'ok', raw: nativeDetail },
    { status: 'ok', raw: { userId, isSelf: true } },
  );
  expect(await own.render()).toContain(
    'data-control="staff" data-target="' + userId + '" data-self="true"',
  );
  const independent = setup(
    { status: 'ok', raw: nativeDetail },
    { status: 'ok', raw: { userId: otherId, isSelf: true } },
  );
  expect(await independent.render()).toContain(
    'data-control="staff" data-target="' + userId + '" data-self="false"',
  );
});
