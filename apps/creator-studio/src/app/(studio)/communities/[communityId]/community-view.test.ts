import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { CommunityRead } from './community-read';
import { communityDisplayName } from './presentation-receipt';
import type { PostMediaRead } from '@/lib/post-media-preview';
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
async function render(result: CommunityRead, joinCursor?: string) {
  const read = vi.fn().mockResolvedValue(result);
  const links: { href: string; prefetch?: boolean }[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({
        href,
        children,
        prefetch,
      }: {
        href: string;
        children: ReactNode;
        prefetch?: boolean;
      }) => {
        links.push({ href, prefetch });
        return createElement('a', { href }, children);
      },
    },
    './community-read': { readCommunity: read },
    './presentation-receipt': { communityDisplayName },
    './CommunityPresentationForm': {
      CommunityPresentationForm: ({ community }: { community: { values: { name: string } } }) =>
        createElement('p', null, `Owner edit: ${community.values.name}`),
    },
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
    },
    '@/components/PostMediaPreview': {
      PostMediaPreview: ({ media }: { media: PostMediaRead }) =>
        createElement(
          'p',
          { 'data-media': media.status },
          media.status === 'ready'
            ? media.items.map((item) => item.id).join(',')
            : 'Unconfirmed media fixture',
        ),
    },
    './ModerationControls': {
      JoinRequestControls: ({
        communityId,
        requestId,
      }: {
        communityId: string;
        requestId: string;
      }) => createElement('button', null, 'Join ' + communityId + ' ' + requestId),
      PendingPostControls: ({ communityId, postId }: { communityId: string; postId: string }) =>
        createElement('button', null, 'Held ' + communityId + ' ' + postId),
    },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    read,
    links,
    html: renderToStaticMarkup(
      await out.default({
        params: Promise.resolve({ communityId: id }),
        searchParams: Promise.resolve({ joinCursor }),
      }),
    ),
  };
}

const id = '00000000-0000-4000-8000-000000000002';
const owner = '00000000-0000-4000-8000-000000000001';
const request = '00000000-0000-4000-8000-000000000003';
const post = '00000000-0000-4000-8000-000000000004';
const date = '2026-12-26T00:00:00Z';
const community = {
  id,
  name: 'Synthetic community',
  slug: 'synthetic-community',
  visibility: 'PRIVATE' as const,
  viewerRole: 'OWNER' as const,
  memberCount: 1,
  postCount: 0,
  approvalRequired: true,
  postApprovalRequired: true,
};
it('exact own moderator queue cards keep route-community and exact request/post controls', async () => {
  const result = await render({
    status: 'ready',
    community,
    requests: {
      status: 'ready',
      value: {
        items: [{ id: request, userId: owner, createdAt: date, message: 'Synthetic request' }],
        nextCursor: null,
      },
    },
    pending: {
      status: 'ready',
      value: [
        {
          id: post,
          authorId: owner,
          createdAt: date,
          body: 'Synthetic held',
          attachments: { status: 'ready', items: [] },
        },
      ],
    },
  });
  expect(result.read).toHaveBeenCalledExactlyOnceWith(id, undefined);
  expect(result.html).toContain('Synthetic request');
  expect(result.html).toContain('Synthetic held');
  expect(result.html).toContain('Join ' + id + ' ' + request);
  expect(result.html).toContain('Held ' + id + ' ' + post);
  expect(result.html).toContain('/communities/' + id + '/activity');
  expect(result.html).toContain('Members and activity');
});
it('unavailable or denied queue independent and does not render mutation controls/empty success', async () => {
  const result = await render({
    status: 'ready',
    community,
    requests: { status: 'unavailable' },
    pending: { status: 'denied' },
  });
  expect(result.html).toContain('join requests could not be confirmed');
  expect(result.html).toContain('Denied: this community');
  expect(result.html).not.toContain('Join ' + id);
  expect(result.html).not.toContain('Held ' + id);
  expect(result.html).not.toContain('Nobody is waiting to join');
});
it('filtered empty page with continuation describes more; no false success', async () => {
  const result = await render({
    status: 'ready',
    community,
    requests: { status: 'ready', value: { items: [], nextCursor: 'next_cursor' } },
    pending: { status: 'ready', value: [] },
  });
  expect(result.html).toContain('More may be available on the next page');
  expect(result.html).toContain('joinCursor=next_cursor');
  expect(result.html).toContain('Later requests');
});
it('denied/unconfirmed community never renders either queue; missing still notFound', async () => {
  for (const status of ['denied', 'unavailable'] as const) {
    const result = await render({ status });
    expect(result.html).toContain(
      status === 'denied'
        ? 'Denied: community moderation'
        : 'This community could not be confirmed',
    );
    expect(result.html).not.toContain('Join ' + id);
  }
  await expect(render({ status: 'missing' })).rejects.toThrow('missing fixture');
});

it('stale query shows first page recovery; safe held queue remains visible', async () => {
  const result = await render(
    {
      status: 'ready',
      community,
      requests: { status: 'unavailable' },
      pending: {
        status: 'ready',
        value: [
          {
            id: post,
            authorId: owner,
            createdAt: date,
            body: 'Synthetic held',
            attachments: { status: 'ready', items: [] },
          },
        ],
      },
    },
    'stale_cursor',
  );
  expect(result.read).toHaveBeenCalledExactlyOnceWith(id, 'stale_cursor');
  expect(result.html).toContain('Back to the first page');
  expect(result.html).toContain('Held ' + id + ' ' + post);
});

it('held media-only post carries exact attachment into preview without changing existing moderation authority', async () => {
  const result = await render({
    status: 'ready',
    community,
    requests: { status: 'ready', value: { items: [], nextCursor: null } },
    pending: {
      status: 'ready',
      value: [
        {
          id: post,
          authorId: owner,
          createdAt: date,
          body: '',
          attachments: {
            status: 'ready',
            items: [{ id: request, kind: 'VIDEO', status: 'READY' }],
          },
        },
      ],
    },
  });
  expect(result.html).toContain('data-media="ready"');
  expect(result.html).toContain(request);
  expect(result.html).toContain('(no caption)');
  expect(result.html).toContain('Held ' + id + ' ' + post);
});

it('only the exact owner presentation receipt enables the new editor; queues remain separate', async () => {
  const ready = {
    status: 'ready' as const,
    community,
    requests: { status: 'ready' as const, value: { items: [], nextCursor: null } },
    pending: { status: 'ready' as const, value: [] },
  };
  const presentation = {
    id,
    ownerId: owner,
    slug: community.slug,
    values: { name: community.name, description: '', category: '' },
  };
  const owned = await render({ ...ready, community: { ...community, presentation } });
  expect(owned.html).toContain('Owner edit: Synthetic community');
  expect(owned.html).toContain('No join requests are available to review.');
  const invalid = await render(ready);
  expect(invalid.html).toContain(
    'The current community details could not be confirmed for editing.',
  );
  expect(invalid.html).not.toContain('Owner edit:');
  const moderator = await render({
    ...ready,
    community: { ...community, viewerRole: 'MODERATOR', presentation },
  });
  expect(moderator.html).not.toContain('Owner edit:');
});

it('visually blank native community name has a display-only slug heading', async () => {
  const name = '\u00A0';
  const presentation = {
    id,
    ownerId: owner,
    slug: community.slug,
    values: { name, description: '', category: '' },
  };
  const result = await render({
    status: 'ready',
    community: { ...community, name, presentation },
    requests: { status: 'ready', value: { items: [], nextCursor: null } },
    pending: { status: 'ready', value: [] },
  });
  expect(result.html).toContain(`<h1>c/${community.slug}</h1>`);
  expect(result.html).toContain('Owner edit: ' + name);
});

it('current management page exposes explicit no-prefetch rules/announcements context without invoking context reads', async () => {
  const result = await render({
    status: 'ready',
    community,
    requests: { status: 'ready', value: { items: [], nextCursor: null } },
    pending: { status: 'ready', value: [] },
  });
  expect(result.html).toContain('Rules and announcements');
  expect(result.links).toContainEqual({ href: `/communities/${id}/context`, prefetch: false });
  expect(result.links).toContainEqual({ href: `/communities/${id}/events`, prefetch: false });
  expect(result.links).toContainEqual({ href: `/communities/${id}/posts`, prefetch: false });
  expect(result.html).toContain('Published posts');
  expect(result.html).toContain('Upcoming events');
  expect(result.read).toHaveBeenCalledExactlyOnceWith(id, undefined);
  const denied = await render({ status: 'denied' });
  expect(denied.html).not.toContain('Rules and announcements');
});
