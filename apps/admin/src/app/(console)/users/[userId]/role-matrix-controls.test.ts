import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as React from 'react';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as limits from '@/lib/limits';
import * as roleReceipt from '@/lib/role-receipt';
import type { Read } from '@/lib/read';
import type { RoleDescription, RoleGrant } from '@/lib/types';
import { checkedRoleMatrix } from '@/lib/role-matrix-read';

const source = ts.transpileModule(
  readFileSync(new URL('./RolesPanel.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'RolesPanel.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Exports = { RolesPanel: typeof import('./RolesPanel').RolesPanel };
const load = compileFunction(source, ['exports', 'require']) as (
  out: Exports,
  require: (name: string) => unknown,
) => void;
const deps: Record<string, unknown> = {
  react: React,
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  '@/lib/format': format,
  '@/lib/limits': limits,
  '@/lib/role-receipt': roleReceipt,
  '../../StepUp': { useStepUp: () => ({ guard: vi.fn(), prompt: null }) },
  './actions': { grantRole: vi.fn(), revokeRole: vi.fn() },
  '../../Confirm': {
    ConfirmButton: ({ label, disabled }: { label: string; disabled?: boolean }) =>
      createElement('button', { disabled }, label),
    Feedback: () => null,
  },
  '../../Panel': {
    Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
    ErrorState: ({ message }: { message: string }) =>
      createElement('p', { role: 'alert' }, message),
  },
};
const out = {} as Exports;
load(out, (name) => {
  if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
  return deps[name];
});
const descriptions = [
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
const raw = descriptions.map(([role, rank, kind]) => {
  const staff = kind === 'STAFF' || kind === 'BREAK_GLASS';
  return {
    role,
    rank,
    kind,
    staff,
    requiresMfa: staff,
    requiresWebauthn: ['TRUST_SAFETY_ADMIN', 'ADMIN', 'SUPER_ADMIN'].includes(role),
    grantable: !['USER', 'SERVICE_ACCOUNT', 'SUPER_ADMIN'].includes(role),
    permissions: role === 'SERVICE_ACCOUNT' ? [] : ['native:synthetic:read'],
  };
});
const userId = '00000000-0000-4000-8000-000000000001';
const grant: RoleGrant = {
  grantId: '00000000-0000-4000-8000-000000000002',
  role: 'MODERATOR',
  active: true,
  grantedAt: '2026-12-27T12:00:00Z',
};
function render(matrix: Read<RoleDescription[]>) {
  return renderToStaticMarkup(
    createElement(out.RolesPanel, {
      userId,
      handle: 'synthetic_account',
      grants: [grant],
      matrix,
    }),
  );
}
it('renders only actual native grantable roles and factor labels, existing active grant still revocable', () => {
  const data = checkedRoleMatrix(raw);
  expect(data).not.toBeNull();
  const html = render({ status: 'ok', data: data ?? [] });
  expect(html).toContain('Choose a role');
  expect(html).toContain('value="ADMIN"');
  expect(html).toContain('needs a passkey');
  expect(html).toContain('needs a second factor');
  expect(html).not.toContain('value="SUPER_ADMIN"');
  expect(html).not.toContain('value="SERVICE_ACCOUNT"');
  expect(html).not.toContain('value="USER"');
  expect(html).toContain('Revoke role');
  expect(html).toContain('Grant role');
});
it('denial and unavailable are distinct and neither offers grant, while existing revoke remains', () => {
  const denied = render({ status: 'forbidden' });
  expect(denied).toContain('admin:permission:read');
  expect(denied).not.toContain('Choose a role');
  expect(denied).not.toContain('Grant role</button>');
  expect(denied).toContain('Revoke role');
  const unavailable = render({ status: 'error', message: 'Synthetic unconfirmed matrix' });
  expect(unavailable).toContain('Synthetic unconfirmed matrix');
  expect(unavailable).not.toContain('admin:permission:read');
  expect(unavailable).not.toContain('Choose a role');
  expect(unavailable).not.toContain('Grant role</button>');
  expect(unavailable).toContain('Revoke role');
});
