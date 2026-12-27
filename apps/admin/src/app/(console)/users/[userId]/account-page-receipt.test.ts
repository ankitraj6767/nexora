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
import { checkedReports } from '../../reports/report-read';
import { checkedAccountAudit } from './account-audit-read';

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
function setup(
  detail: Fixture,
  self: Fixture,
  report: Fixture = { status: 'forbidden' },
  audit: Fixture = { status: 'forbidden' },
) {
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
  const readRoleMatrix = vi.fn().mockResolvedValue({ status: 'forbidden' });
  const readAccountAudit = vi.fn((selected: string) =>
    Promise.resolve(checked(audit, (raw) => checkedAccountAudit(raw, selected))),
  );
  const readAccountReports = vi.fn((selected: string, cursor?: string) =>
    Promise.resolve(
      checked(report, (raw) => checkedReports(raw, { subjectUserId: selected }, cursor, 25)),
    ),
  );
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
    '@/lib/role-matrix-read': { readRoleMatrix },
    '@/lib/format': format,
    '@/lib/read': { param, queryOf },
    '../../reports/report-read': { readAccountReports },
    './account-detail-read': { readAccountDetail, readAccountSelf },
    './account-audit-read': { readAccountAudit },
    '../../Panel': {
      Panel: ({
        title,
        description,
        children,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
      }) => createElement('section', null, createElement('h2', null, title), description, children),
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
  const render = (searchParams: Record<string, string> = {}) =>
    out
      .default({ params: Promise.resolve({ userId }), searchParams: Promise.resolve(searchParams) })
      .then((tree) => renderToStaticMarkup(tree));
  return {
    render,
    readAccountDetail,
    readAccountSelf,
    readRoleMatrix,
    readAccountReports,
    readAccountAudit,
  };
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
  expect(fixture.readRoleMatrix).not.toHaveBeenCalled();
  expect(fixture.readAccountReports).not.toHaveBeenCalled();
  expect(fixture.readAccountAudit).not.toHaveBeenCalled();
});
it('native403/404 remain distinct and do not read dependent account data', async () => {
  const denied = setup({ status: 'forbidden' }, { status: 'forbidden' });
  expect(await denied.render()).toContain('forbidden');
  expect(denied.readRoleMatrix).not.toHaveBeenCalled();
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

const reportRow = {
  reportId: '00000000-0000-4000-8000-000000000003',
  caseId: '00000000-0000-4000-8000-000000000004',
  targetId: '00000000-0000-4000-8000-000000000005',
  subjectUserId: userId,
  reason: 'SPAM',
  targetType: 'POST',
  status: 'OPEN',
  caseStatus: 'OPEN',
  withdrawn: false,
  createdAt: '2026-12-27T12:00:00Z',
};
const currentSelf = { status: 'ok', raw: { userId: otherId, isSelf: true } } as const;
it('requires explicit report GET and scopes metadata to the exact selected account', async () => {
  const fixture = setup({ status: 'ok', raw: nativeDetail }, currentSelf, {
    status: 'ok',
    raw: {
      items: [{ ...reportRow, reporterId: otherId, detail: 'Synthetic hidden report text' }],
      nextCursor: null,
      totalCount: null,
    },
  });
  const first = await fixture.render();
  expect(first).toContain('Show reports against @synthetic_account');
  expect(fixture.readAccountReports).not.toHaveBeenCalled();
  const explicit = await fixture.render({ reports: 'show' });
  expect(fixture.readAccountReports).toHaveBeenCalledWith(userId, undefined);
  expect(explicit).toContain('available under your current reviewer scope');
  expect(explicit).toContain('Spam');
  expect(explicit).not.toContain('Synthetic hidden report text');
});
it('empty visible continuation remains explicit audited document controls, no false all-account empty', async () => {
  const fixture = setup({ status: 'ok', raw: nativeDetail }, currentSelf, {
    status: 'ok',
    raw: { items: [], nextCursor: 'next_123', totalCount: null },
  });
  const html = await fixture.render({ reports: 'show', reportsCursor: 'prior_123' });
  expect(fixture.readAccountReports).toHaveBeenCalledWith(userId, 'prior_123');
  expect(html).toContain('No reports available to you on this page.');
  expect(html).not.toContain('No reports against this account.');
  expect(html).toContain('Back to the first page');
  expect(html).toContain('Next page');
  expect(html).toContain('name="reportsCursor" value="next_123"');
  expect(html).toContain('action="/users/' + userId + '" method="get"');
  expect(html).not.toContain('href="/users/' + userId + '?reports=show');
});
it('mismatched report subject or stale cursor is unavailable with explicit back recovery, not an invented end', async () => {
  const fixture = setup({ status: 'ok', raw: nativeDetail }, currentSelf, {
    status: 'ok',
    raw: { items: [{ ...reportRow, subjectUserId: otherId }], nextCursor: null, totalCount: null },
  });
  const html = await fixture.render({ reports: 'show', reportsCursor: 'stale' });
  expect(html).toContain('Unconfirmed selected account receipt');
  expect(html).toContain('Back to the first page');
  expect(html).not.toContain('End of the available list.');
  expect(html).not.toContain('No reports available to you');
  expect(html).not.toContain('Next page');
});

const auditRow = {
  id: '00000000-0000-4000-8000-000000000006',
  actorId: otherId,
  targetUserId: userId,
  action: 'admin.staff.disabled',
  outcome: 'DENIED',
  occurredAt: '2026-12-27T12:00:02Z',
  justification: 'Synthetic restriction was denied',
};
it('renders native outcomes separately and only ALLOWED staff action informs last state hint', async () => {
  const allowed = {
    ...auditRow,
    id: '00000000-0000-4000-8000-000000000007',
    action: 'admin.staff.enabled',
    outcome: 'ALLOWED',
    occurredAt: '2026-12-27T12:00:01Z',
    justification: 'Synthetic allowed',
  };
  const failed = {
    ...auditRow,
    id: '00000000-0000-4000-8000-000000000008',
    outcome: 'FAILED',
    occurredAt: '2026-12-27T12:00:00Z',
  };
  const fixture = setup(
    { status: 'ok', raw: nativeDetail },
    currentSelf,
    { status: 'forbidden' },
    {
      status: 'ok',
      raw: [
        { ...auditRow, beforeState: { contact: 'withheld private synthetic' } },
        allowed,
        failed,
      ],
    },
  );
  const html = await fixture.render();
  expect(fixture.readAccountAudit).toHaveBeenCalledWith(userId);
  expect(html).toContain('admin.staff.disabled');
  expect(html).toContain('Denied');
  expect(html).toContain('Allowed');
  expect(html).toContain('Failed');
  expect(html).toContain('Last change: re-enabled');
  expect(html).not.toContain('withheld private synthetic');
});
it('denied or mismatched audit preview cannot infer staff state or suppress independent current account controls', async () => {
  const denied = setup(
    { status: 'ok', raw: nativeDetail },
    currentSelf,
    { status: 'forbidden' },
    { status: 'ok', raw: [auditRow] },
  );
  const first = await denied.render();
  expect(first).not.toContain('Last change:');
  expect(first).toContain('Synthetic restriction was denied');
  const wrong = setup(
    { status: 'ok', raw: nativeDetail },
    currentSelf,
    { status: 'forbidden' },
    {
      status: 'ok',
      raw: [{ ...auditRow, targetUserId: otherId }],
    },
  );
  const html = await wrong.render();
  expect(html).toContain('Unconfirmed selected account receipt');
  expect(html).not.toContain('Synthetic restriction was denied');
  expect(html).not.toContain('Last change:');
  expect(html).toContain('data-control="state"');
});
