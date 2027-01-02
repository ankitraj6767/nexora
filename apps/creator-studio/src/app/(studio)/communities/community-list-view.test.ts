import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CommunityListRead } from './community-list-read';
import { communityDisplayName } from './[communityId]/presentation-receipt';
type Page = typeof import('./page').default;
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { default: Page },
  dep: (name: string) => unknown,
) => void;
async function render(result: CommunityListRead, cursor?: string | string[]) {
  const read = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './community-list-read': { readCommunityList: read },
    './[communityId]/presentation-receipt': { communityDisplayName },
    '@/components/ui': {
      PageHeader: ({ title, action }: { title: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('h1', null, title), action),
      StatTile: ({ label, value }: { label: string; value: unknown }) =>
        createElement('p', null, label + ': ' + String(value)),
      PageStatePill: ({ state }: { state: string }) => createElement('span', null, state),
      VerifiedBadge: () => createElement('span', null, 'Verified badge'),
      EmptyState: ({ title, body, action }: { title: string; body: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('p', null, title, body), action),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, `Denied: ${what}`),
    },
    '@/lib/format': { exactCount: (v: number) => String(v), relativeTime: (s: string) => s },
    '@/lib/audience-summary': { MANAGED_PAGE_LIMIT: 50 },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    read,
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve({ cursor }) })),
  };
}

const id = '00000000-0000-4000-8000-000000000002';
const community = {
  id,
  name: 'Synthetic community',
  slug: 'synthetic',
  visibility: 'PRIVATE' as const,
  viewerRole: 'OWNER' as const,
  memberCount: 1,
  postCount: 0,
  approvalRequired: true,
  postApprovalRequired: true,
  quarantined: false,
};
it('bounded visible counts only, unavailable/denied separate and correct management target', async () => {
  const result = await render({
    status: 'ready',
    rows: [
      {
        community,
        requests: { status: 'ready', visible: 0, more: true },
        pending: { status: 'unavailable' },
      },
    ],
    listed: 2,
    memberOnly: 1,
    memberSum: 1,
    nextCursor: null,
  });
  expect(result.html).toContain('up to 50');
  expect(result.html).toContain('/communities/' + id);
  expect(result.html).toContain('0 visible (bounded)');
  expect(result.html).toContain('unavailable');
  expect(result.html).toContain('Listed communities you run: 1');
  expect(result.html).toContain('1 community(ies) where you are only a member');
  expect(result.html).not.toContain('cursor=');
});
it('native denied/unavailable no fake empty; member-only bounded list honest', async () => {
  for (const status of ['denied', 'unavailable'] as const) {
    const result = await render({ status });
    expect(result.html).not.toContain('No moderated communities');
    expect(result.html).toContain(
      status === 'denied' ? 'Denied: your communities' : 'Your communities could not be confirmed',
    );
  }
  const empty = await render({
    status: 'ready',
    rows: [],
    listed: 1,
    memberOnly: 1,
    memberSum: 0,
    nextCursor: null,
  });
  expect(empty.html).toContain('No moderated communities in this list');
});

it('member-only current page retains more communities and explicit first-page recovery', async () => {
  const result = await render(
    {
      status: 'ready',
      rows: [],
      listed: 1,
      memberOnly: 1,
      memberSum: 0,
      nextCursor: 'opaque_next',
    },
    'opaque_current',
  );
  expect(result.read).toHaveBeenCalledExactlyOnceWith('opaque_current');
  expect(result.html).toContain('No moderated communities in this list');
  expect(result.html).toContain('/communities?cursor=opaque_next');
  expect(result.html).toContain('More communities');
  expect(result.html).toContain('Back to the first page');
  const invalid = await render({ status: 'invalid' }, 'stale_opaque');
  expect(invalid.html).toContain('This communities list page is no longer available.');
  expect(invalid.html).toContain('Back to the first page');
  expect(invalid.html).not.toContain('No moderated communities');
});

it('visually blank valid native community name keeps a usable exact slug management link', async () => {
  const result = await render({
    status: 'ready',
    rows: [
      {
        community: { ...community, name: '\u00A0' },
        requests: { status: 'ready', visible: 0, more: false },
        pending: { status: 'ready', visible: 0, more: false },
      },
    ],
    listed: 1,
    memberOnly: 0,
    memberSum: 1,
    nextCursor: null,
  });
  expect(result.html).toContain(`href="/communities/${id}">c/${community.slug}</a>`);
});

it('ordinary current listing exposes explicit creation even when there are no moderated communities', async () => {
  const result = await render({
    status: 'ready',
    rows: [],
    listed: 0,
    memberOnly: 0,
    memberSum: 0,
    nextCursor: null,
  });
  expect(result.html).toContain('href="/communities/new"');
  expect(result.html).toContain('Create community');
  expect((await render({ status: 'denied' })).html).not.toContain('href="/communities/new"');
});
