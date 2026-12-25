import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import { absoluteTime, relativeTime } from '@/lib/format';
import { visibilityLabel, visibilityExplanation } from '@/lib/communities';

const t = createTranslator('en', en);
const viewerId = '0191bedb-95c0-7000-8000-000000000001';
const request = {
  id: '0191bedb-95c0-7000-8000-000000000005',
  communityId: '0191bedb-95c0-7000-8000-000000000002',
  userId: viewerId,
  state: 'PENDING',
  message: 'Synthetic own request',
  createdAt: '2026-11-01T00:00:00Z',
};
const invite = {
  id: '0191bedb-95c0-7000-8000-000000000004',
  communityId: request.communityId,
  communitySlug: 'private-community',
  communityName: 'Synthetic authorized private invite',
  communityVisibility: 'PRIVATE',
  communityMemberCount: 1,
  inviterId: '0191bedb-95c0-7000-8000-000000000003',
  state: 'PENDING',
  createdAt: '2026-11-01T00:00:00Z',
};
const inert = () => null;
const read = vi.fn();
const deps: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'next/link': {
    default: ({ children, ...rest }: { children: ReactNode }) => createElement('a', rest, children),
  },
  './invite-tray': { readCommunityInviteTray: read },
  '@/lib/format': { absoluteTime, relativeTime },
  '@/lib/communities': { visibilityLabel, visibilityExplanation },
  '@/i18n/server': { getT: () => Promise.resolve(t) },
  '../../Avatar': { Avatar: inert },
  './InviteActions': { InviteActions: () => createElement('button', {}, 'Synthetic accept') },
  './WithdrawRequestButton': {
    WithdrawRequestButton: () => createElement('button', {}, 'Synthetic withdraw'),
  },
};
type Page = typeof import('./page').default;
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const compiled = {} as { default: Page };
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: typeof compiled,
  require: (specifier: string) => unknown,
) => void;
load(compiled, (scope) => {
  if (!(scope in deps)) throw new Error('unexpected synthetic dependency');
  return deps[scope];
});

it('incoming unavailable section preserves actual own outgoing request content and withdraw control', async () => {
  read.mockResolvedValueOnce({ invites: null, requests: [request], viewerId });
  const html = renderToStaticMarkup(await compiled.default());
  expect(html).toContain(t('communities.invites.incomingUnavailable'));
  expect(html).toContain('href="/communities/invites"');
  expect(html).not.toContain(t('communities.invites.none'));
  expect(html).toContain(request.message);
  expect(html).toContain('Synthetic withdraw');
});
it('outgoing failure preserves legitimate private incoming invitation and owner action', async () => {
  read.mockResolvedValueOnce({ invites: [invite], requests: null, viewerId });
  const html = renderToStaticMarkup(await compiled.default());
  expect(html).toContain(invite.communityName);
  expect(html).toContain('Synthetic accept');
  expect(html).toContain(t('communities.invites.sentError'));
  expect(html).not.toContain(t('communities.invites.sentNone'));
});
it('missing own current identity cannot expose a decision button', async () => {
  read.mockResolvedValueOnce({ invites: [invite], requests: null, viewerId: null });
  const html = renderToStaticMarkup(await compiled.default());
  expect(html).toContain(invite.communityName);
  expect(html).not.toContain('Synthetic accept');
  expect(html).not.toContain('Synthetic withdraw');
});
it('confirmed empty arrays show the actual empty copy rather than uncertainty', async () => {
  read.mockResolvedValueOnce({ invites: [], requests: [], viewerId });
  const html = renderToStaticMarkup(await compiled.default());
  expect(html).toContain(t('communities.invites.none'));
  expect(html).toContain(t('communities.invites.sentNone'));
  expect(html).not.toContain(t('communities.invites.incomingUnavailable'));
});
