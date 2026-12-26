import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { activityHref, logBoundary, olderLog, type ActivityRead } from './activity-read';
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
async function render(
  result: ActivityRead,
  params: { rosterCursor?: string; before?: string; beforeId?: string } = {},
) {
  const read = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './activity-read': { readActivity: read, activityHref, logBoundary, olderLog },
    '@/components/ui': {
      PageHeader: ({ title, action }: { title: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('h1', null, title), action),
      StatTile: ({ label, value }: { label: string; value: string | number }) =>
        createElement('p', null, label + ' ' + value),
      PageStatePill: ({ state }: { state: string }) => createElement('span', null, state),
      VerifiedBadge: () => createElement('span', null, 'Verified badge'),
      EmptyState: ({ title, body, action }: { title: string; body: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('p', null, title, body), action),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, `Denied: ${what}`),
    },
    'next/navigation': {
      notFound: () => {
        throw Error('missing fixture');
      },
    },
    '@/lib/format': {
      exactCount: (v: number) => String(v),
      relativeTime: (v: string) => v,
      shortDate: (v: string) => v,
      shortDateTime: (v: string) => v,
    },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    read,
    html: renderToStaticMarkup(
      await out.default({
        params: Promise.resolve({ communityId: id }),
        searchParams: Promise.resolve(params),
      }),
    ),
  };
}

const id = '00000000-0000-4000-8000-000000000002';
const actor = '00000000-0000-4000-8000-000000000001';
const entry = '00000000-0000-4000-8000-000000000003';
const date = '2026-12-26T00:00:00Z';
it('read-only moderator activity uses native permitted fields, explicit non-audit/noncomplete, no mutation controls or person hydration', async () => {
  const r = await render({
    status: 'ready',
    communityId: id,
    name: 'Synthetic community',
    log: {
      status: 'ready',
      value: [
        {
          id: entry,
          actorId: actor,
          action: 'JOIN_REQUEST_DENIED',
          targetType: 'JOIN_REQUEST',
          targetId: entry,
          reason: 'Synthetic <note>',
          createdAt: date,
        },
      ],
    },
    roster: {
      status: 'ready',
      value: {
        items: [{ userId: actor, role: 'OWNER', joinedAt: date, displayName: 'Synthetic member' }],
        nextCursor: 'later_cursor',
      },
    },
  });
  expect(r.html).toContain('Members and activity');
  expect(r.html).toContain('Synthetic member');
  expect(r.html).toContain('join request denied');
  expect(r.html).toContain('Synthetic &lt;note&gt;');
  expect(r.html).toContain(actor);
  expect(r.html).toContain('not the platform audit trail');
  expect(r.html).toContain('not a complete history');
  expect(r.html).toContain('Older members');
  expect(r.html).not.toContain('<button');
  expect(r.html).not.toContain('/users/');
});
it('invalid/expired paging independent unavailable and recovery, no fake empty', async () => {
  const r = await render(
    {
      status: 'ready',
      communityId: id,
      name: 'Synthetic community',
      log: { status: 'unavailable' },
      roster: { status: 'ready', value: { items: [], nextCursor: 'later_cursor' } },
    },
    { before: 'bad', beforeId: entry, rosterCursor: 'current_cursor' },
  );
  expect(r.html).toContain('The moderation log could not be confirmed.');
  expect(r.html).toContain('Back to newest activity');
  expect(r.html).toContain('No members are available on this page.');
  expect(r.html).toContain('Older members');
  expect(r.html).not.toContain('No recorded activity is available');
  expect(r.read).toHaveBeenCalledExactlyOnceWith(id, 'current_cursor', 'bad', entry);
});
it('native denied/unavailable top-level no private activity, missing notFound', async () => {
  for (const status of ['denied', 'unavailable'] as const) {
    const r = await render({ status });
    expect(r.html).not.toContain('Moderator note');
    expect(r.html).not.toContain('Visible members');
  }
  await expect(render({ status: 'missing' })).rejects.toThrow('missing fixture');
});
