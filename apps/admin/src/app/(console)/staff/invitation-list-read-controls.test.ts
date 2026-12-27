import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as React from 'react';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import * as format from '@/lib/format';
import * as receipts from '@/lib/invitation-receipt';
import type { StaffInvitation, StaffInvitationStatus } from '@/lib/types';
import { checkedStaffInvitations } from './staff-invitations-read';
const source = ts.transpileModule(
  readFileSync(new URL('./InvitationList.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'InvitationList.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Exports = { InvitationList: typeof import('./InvitationList').InvitationList };
const load = compileFunction(source, ['exports', 'require']) as (
  out: Exports,
  require: (name: string) => unknown,
) => void;
const deps: Record<string, unknown> = {
  react: React,
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'next/link': {
    default: ({ href, children }: { href: string; children: ReactNode }) =>
      createElement('a', { href }, children),
  },
  '@/lib/format': format,
  '@/lib/invitation-receipt': receipts,
  '../Panel': {
    Empty: ({ hint, children }: { hint?: string; children: ReactNode }) =>
      createElement('p', null, children, ' ', hint),
  },
  '../Confirm': { Feedback: () => null },
  './RevokeInvitation': {
    RevokeInvitation: () => createElement('p', null, 'Synthetic revoke control'),
  },
};
const out = {} as Exports;
load(out, (name) => {
  if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
  return deps[name];
});
const actor = '00000000-0000-4000-8000-000000000001',
  recipient = '00000000-0000-4000-8000-000000000002';
const approval = {
  id: '00000000-0000-4000-8000-000000000003',
  emailHint: 's•••@example.invalid',
  role: 'TRUST_SAFETY_ADMIN',
  invitedBy: actor,
  justification: 'Synthetic reason',
  status: 'ACCEPTED',
  createdAt: '2026-12-20T12:00:00Z',
  expiresAt: '2026-12-27T12:00:00Z',
  acceptedAt: '2026-12-21T12:00:00Z',
  acceptedUserId: recipient,
  approvalId: '00000000-0000-4000-8000-000000000004',
};
function render(rows: StaffInvitation[], filter?: StaffInvitationStatus) {
  return renderToStaticMarkup(
    createElement(out.InvitationList, {
      rows: rows.map((row) => ({
        ...row,
        dates: {
          created: format.timestamp(row.createdAt),
          expiry: format.timestamp(row.expiresAt),
          roleExpiry: format.timestamp(row.grantExpiresAt),
          accepted: format.timestamp(row.acceptedAt),
          revoked: format.timestamp(row.revokedAt),
        },
      })),
      filter,
      meId: actor,
    }),
  );
}
it('bounded filtered empty is not a global no-invitations claim', () => {
  const html = render([], 'EXPIRED');
  expect(html).toContain('No expired invitations among the returned entries.');
  expect(html).toContain('at most 100 from the selected server list, not a full history.');
  expect(html).not.toContain('No expired invitations.');
});
it('accepted approval record links to request without asserting approval is still pending', () => {
  const rows = checkedStaffInvitations([approval]);
  expect(rows).not.toBeNull();
  const html = render(rows ?? [], 'ACCEPTED');
  expect(html).toContain('Approval request:');
  expect(html).not.toContain('Waiting on approval');
  expect(html).toContain('s•••@example.invalid');
  expect(html).not.toContain('Synthetic revoke control');
});
