import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as limits from '@/lib/limits';
import { param, queryOf } from '@/lib/read';
import { checkedRoleMatrix } from '@/lib/role-matrix-read';
import { checkedSelfId, checkedRoleGrants } from '../users/[userId]/account-detail-read';
import type { RoleDescription } from '@/lib/types';
import * as standing from './standing';
import { checkedStaffRoster } from './staff-roster-read';
import { checkedStaffInvitations } from './staff-invitations-read';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Exports = { default: typeof import('./page').default };
const load = compileFunction(source, ['exports', 'require']) as (
  out: Exports,
  require: (name: string) => unknown,
) => void;
const selfId = '00000000-0000-4000-8000-000000000001',
  otherId = '00000000-0000-4000-8000-000000000002';
const grant = {
  grantId: '00000000-0000-4000-8000-000000000003',
  role: 'ADMIN',
  active: true,
  grantedAt: '2026-12-27T12:00:00Z',
};
const roster = [
  {
    userId: selfId,
    handle: 'synthetic_reviewer',
    displayName: 'Synthetic reviewer',
    state: 'ACTIVE',
    grants: [grant],
  },
];
const rows = [
  ['SERVICE_ACCOUNT', 0, 'MACHINE'],
  ['USER', 0, 'PRODUCT'],
  ['BUSINESS', 1, 'PRODUCT'],
  ['CREATOR', 1, 'PRODUCT'],
  ['SUPPORT', 10, 'STAFF'],
  ['ANALYST', 15, 'STAFF'],
  ['MODERATOR', 20, 'STAFF'],
  ['SENIOR_MODERATOR', 30, 'STAFF'],
  ['OPERATIONS_ADMIN', 35, 'STAFF'],
  ['TRUST_SAFETY_ADMIN', 40, 'STAFF'],
  ['ADMIN', 50, 'STAFF'],
  ['SUPER_ADMIN', 60, 'BREAK_GLASS'],
] as const;
const catalogue = rows.map(([role, rank, kind]) => {
  const staff = kind === 'STAFF' || kind === 'BREAK_GLASS';
  return {
    role,
    rank,
    kind,
    staff,
    requiresMfa: staff,
    requiresWebauthn: ['TRUST_SAFETY_ADMIN', 'ADMIN', 'SUPER_ADMIN'].includes(role),
    grantable: !['USER', 'SERVICE_ACCOUNT', 'SUPER_ADMIN'].includes(role),
    permissions:
      role === 'SERVICE_ACCOUNT'
        ? []
        : role === 'ADMIN'
          ? ['admin:staff:create']
          : ['native:synthetic:read'],
  };
});
type Fixture =
  | { status: 'ok'; raw: unknown }
  | { status: 'forbidden' }
  | { status: 'error'; message: string };
const checked = (fixture: Fixture, parse: (raw: unknown) => unknown) => {
  if (fixture.status !== 'ok') return fixture;
  const data = parse(fixture.raw);
  return data === null
    ? { status: 'error', message: 'Synthetic unconfirmed current receipt' }
    : { status: 'ok', data };
};
function setup(
  self: Fixture,
  matrix: Fixture,
  grants: Fixture,
  rosterFixture: Fixture = { status: 'ok', raw: roster },
  invitationsFixture: Fixture = { status: 'ok', raw: [] },
) {
  const readAccountSelf = vi.fn(() => Promise.resolve(checked(self, checkedSelfId)));
  const readRoleMatrix = vi.fn(() => Promise.resolve(checked(matrix, checkedRoleMatrix)));
  const readOwnRoleGrants = vi.fn((current: { status: string; data?: string }) =>
    Promise.resolve(current.status === 'ok' ? checked(grants, checkedRoleGrants) : current),
  );
  const readStaffRoster = vi.fn(() => Promise.resolve(checked(rosterFixture, checkedStaffRoster)));
  const readStaffInvitations = vi.fn((filter?: 'PENDING' | 'ACCEPTED' | 'REVOKED') =>
    Promise.resolve(checked(invitationsFixture, (raw) => checkedStaffInvitations(raw, filter))),
  );
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './staff-roster-read': { readStaffRoster },
    '@/lib/format': format,
    '@/lib/limits': limits,
    '@/lib/read': { param, queryOf },
    './staff-invitations-read': { readStaffInvitations },
    '@/lib/role-matrix-read': { readRoleMatrix },
    '../users/[userId]/account-detail-read': { readAccountSelf, readOwnRoleGrants },
    './standing': standing,
    '../Panel': {
      Panel: ({
        title,
        description,
        children,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
      }) => createElement('section', null, createElement('h2', null, title), description, children),
      NoAccess: ({ permission }: { permission: string }) =>
        createElement('p', null, 'Denied ' + permission),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      ErrorState: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      ReadFailure: ({
        result,
        permission,
      }: {
        result: { status: string; message?: string };
        permission: string;
      }) =>
        createElement(
          'p',
          null,
          result.status === 'forbidden'
            ? 'Denied ' + permission
            : (result.message ?? 'Unavailable fixture'),
        ),
    },
    './InviteForm': {
      InviteForm: ({ invitable }: { invitable: RoleDescription[] }) =>
        createElement('p', { 'data-invite': 'yes' }, invitable.map((role) => role.role).join(',')),
    },
    './InvitationList': {
      InvitationList: ({
        meId,
        rows,
      }: {
        meId?: string;
        rows: { emailHint: string; status: string }[];
      }) =>
        createElement(
          'p',
          { 'data-invitations': meId ?? 'unknown' },
          rows.map((row) => row.emailHint + ':' + row.status).join(','),
        ),
    },
    './StaffAccessControls': {
      StaffAccessControls: ({ userId, self }: { userId: string; self: boolean }) =>
        createElement('p', { 'data-access': userId, 'data-self': String(self) }),
    },
  };
  const out = {} as Exports;
  load(out, (name) => {
    if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
    return deps[name];
  });
  const render = (searchParams: Record<string, string> = {}) =>
    out
      .default({ searchParams: Promise.resolve(searchParams) })
      .then((tree) => renderToStaticMarkup(tree));
  return {
    render,
    readAccountSelf,
    readOwnRoleGrants,
    readRoleMatrix,
    readStaffRoster,
    readStaffInvitations,
  };
}
const confirmed = { status: 'ok', raw: { userId: selfId, isSelf: true } } as const;
const validMatrix = { status: 'ok', raw: catalogue } as const;
const own = { status: 'ok', raw: [grant] } as const;
it('confirmed current self and native own grants plus exact matrix allow only documented invite suggestions below current rank', async () => {
  const fixture = setup(confirmed, validMatrix, own);
  const html = await fixture.render();
  expect(fixture.readOwnRoleGrants).toHaveBeenCalledWith({ status: 'ok', data: selfId });
  expect(fixture.readRoleMatrix).toHaveBeenCalledTimes(1);
  expect(html).toContain(
    'data-invite="yes">SUPPORT,ANALYST,MODERATOR,SENIOR_MODERATOR,OPERATIONS_ADMIN,TRUST_SAFETY_ADMIN',
  );
  expect(html).not.toContain('data-invite="yes">ADMIN');
  expect(html).toContain('data-access="' + selfId + '" data-self="true"');
});
it('unconfirmed self retires invitation and staff self-sensitive access controls, not a guessed other actor', async () => {
  const fixture = setup(
    { status: 'ok', raw: { userId: otherId, isSelf: false } },
    validMatrix,
    own,
  );
  const html = await fixture.render();
  expect(fixture.readOwnRoleGrants).toHaveBeenCalledWith({
    status: 'error',
    message: 'Synthetic unconfirmed current receipt',
  });
  expect(html).not.toContain('data-invite="yes"');
  expect(html).not.toContain('data-access=');
  expect(html).toContain('Current reviewer identity is not confirmed');
});
it('denied or malformed matrix/grants hide invitations independently and keep current native self access semantics', async () => {
  for (const [matrix, grants] of [
    [{ status: 'forbidden' }, own],
    [{ status: 'ok', raw: [] }, own],
    [validMatrix, { status: 'forbidden' }],
    [validMatrix, { status: 'ok', raw: [{ ...grant, active: 'true' }] }],
  ] as const) {
    const fixture = setup(confirmed, matrix, grants);
    const html = await fixture.render();
    expect(html).not.toContain('data-invite="yes"');
    expect(html).toContain('data-access="' + selfId + '" data-self="true"');
  }
});

it('native roster truthfully includes product-only non-USER grants without claiming current staff or disablement', async () => {
  const product = [
    {
      ...roster[0],
      userId: otherId,
      handle: 'synthetic_creator',
      grants: [{ ...grant, role: 'CREATOR' }],
    },
  ];
  const fixture = setup(confirmed, validMatrix, own, { status: 'ok', raw: product });
  const html = await fixture.render();
  expect(fixture.readStaffRoster).toHaveBeenCalledTimes(1);
  expect(html).toContain('including product roles and lapsed grants');
  expect(html).toContain('This is not a count of active staff.');
  expect(html).toContain('synthetic_creator');
  expect(html).toContain('Review staff access');
  expect(html).toContain(
    'No live staff grants shown. The server checks whether a previous disablement can be restored.',
  );
});
it('roster true empty, malformed and native denial remain independent of existing confirmed invitation standing', async () => {
  const empty = setup(confirmed, validMatrix, own, { status: 'ok', raw: [] });
  expect(await empty.render()).toContain('No accounts with a non-USER role grant.');
  const malformed = setup(confirmed, validMatrix, own, {
    status: 'ok',
    raw: [{ ...roster[0], grants: [] }],
  });
  const html = await malformed.render();
  expect(html).toContain('Synthetic unconfirmed current receipt');
  expect(html).not.toContain('data-access=');
  expect(html).not.toContain('No accounts with a non-USER role grant.');
  expect(html).toContain('data-invite="yes"');
  const denied = setup(confirmed, validMatrix, own, { status: 'forbidden' });
  expect(await denied.render()).toContain('Denied admin:staff:read');
});

const invite = {
  id: '00000000-0000-4000-8000-000000000005',
  emailHint: 's•••@example.invalid',
  role: 'MODERATOR',
  invitedBy: selfId,
  justification: 'Synthetic invitation',
  status: 'PENDING',
  createdAt: '2026-12-20T12:00:00Z',
  expiresAt: '2026-12-27T12:00:00Z',
};
it('server PENDING filter retains derived expired rows then exact UI filter, no whole-history claim', async () => {
  const expired = {
    ...invite,
    id: '00000000-0000-4000-8000-000000000004',
    emailHint: 'e•••@example.invalid',
    status: 'EXPIRED',
  };
  const fixture = setup(
    confirmed,
    validMatrix,
    own,
    { status: 'ok', raw: roster },
    { status: 'ok', raw: [invite, expired] },
  );
  const html = await fixture.render({ status: 'EXPIRED' });
  expect(fixture.readStaffInvitations).toHaveBeenCalledWith('PENDING');
  expect(html).toContain('e•••@example.invalid:EXPIRED');
  expect(html).not.toContain('s•••@example.invalid:PENDING');
  expect(html).toContain('up to 100 from the selected server list');
});
it('unmasked or malformed list never enters invitation controls and preserves independent confirmed roster/standing', async () => {
  const fixture = setup(
    confirmed,
    validMatrix,
    own,
    { status: 'ok', raw: roster },
    { status: 'ok', raw: [{ ...invite, emailHint: 'synthetic_full@example.invalid' }] },
  );
  const html = await fixture.render();
  expect(html).toContain('Synthetic unconfirmed current receipt');
  expect(html).not.toContain('synthetic_full@example.invalid');
  expect(html).not.toContain('data-invitations=');
  expect(html).toContain('data-access=');
  expect(html).toContain('data-invite="yes"');
});
