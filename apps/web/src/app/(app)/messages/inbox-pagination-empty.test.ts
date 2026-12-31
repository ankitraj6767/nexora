import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import { isIncomingRequest } from '@/lib/conversations';
import * as inboxNavigation from '@/lib/inbox-navigation';
import { ApiError } from '@/lib/api';
import type { ConversationView } from '@/lib/types';

type Page = typeof import('./page').default;
const before = '2026-11-01T00:30:00Z';
const older = '2026-11-01T00:10:00Z';
const lastAt = (index: number) => (index === 19 ? older : before);

function direct(index: number, incoming: boolean): ConversationView {
  return {
    id: 'fixture-conversation-' + index,
    type: 'DIRECT',
    participants: [],
    unreadCount: 0,
    unreadCapped: false,
    muted: false,
    ownRole: 'MEMBER',
    notificationLevel: 'ALL',
    request: { requestId: 'fixture-request-' + index, incoming, state: 'PENDING' },
    lastMessageAt: lastAt(index),
    createdAt: older,
  };
}

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: { default: Page },
  require: (specifier: string) => unknown,
) => void;

const inboxSource = ts.transpileModule(
  readFileSync(new URL('../../../lib/inbox-page.ts', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
);
const loadInbox = compileFunction(inboxSource.outputText, ['exports', 'require']) as (
  target: typeof import('@/lib/inbox-page'),
  require: (specifier: string) => unknown,
) => void;
const nextSigned = 'next_signed_inbox';
async function render(
  rows: ConversationView[],
  cursor?: string,
  locale: 'en' | 'hi' = 'en',
  count: unknown = { pending: 1 },
  signedCursor?: string,
  nextCursor: string | null = rows.length === 20 ? nextSigned : null,
  failure?: ApiError,
  unread?: string | string[],
) {
  const t = createTranslator(locale, locale === 'en' ? en : hi);
  const query = new URLSearchParams({ limit: '20' });
  if (cursor) query.set('before', cursor);
  if (signedCursor) query.set('cursor', signedCursor);
  const listPath = cursor
    ? `/api/v1/conversations?${query}`
    : `/api/v1/conversations/page?${query}`;
  const read = vi.fn((path: string) => {
    if (path === listPath)
      return failure
        ? Promise.reject(failure)
        : Promise.resolve(cursor ? rows : { items: rows, nextCursor, totalCount: null });
    if (path === '/api/v1/message-requests/count') {
      return count instanceof Error ? Promise.reject(count) : Promise.resolve(count);
    }
    if (path === '/api/v1/users/me') return Promise.resolve({ userId: 'fixture-viewer' });
    throw new Error('Unexpected inbox read');
  });
  const inboxModule = {} as typeof import('@/lib/inbox-page');
  loadInbox(inboxModule, (specifier) => {
    if (specifier === '@/lib/api') return { api: read, ApiError };
    if (specifier === './inbox-navigation') return inboxNavigation;
    throw new Error('Unexpected inbox pager dependency');
  });
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({ children, prefetch, ...props }: { children?: ReactNode; prefetch?: boolean }) =>
        createElement('a', { ...props, 'data-prefetch': prefetch?.toString() }, children),
    },
    '@/lib/inbox-navigation': inboxNavigation,
    '@/lib/api': { api: read, ApiError },
    '@/lib/inbox-page': inboxModule,
    '@/lib/conversations': { isIncomingRequest },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    './InboxList': {
      InboxList: (props: {
        conversations: ConversationView[];
        viewerId: string;
        inboxBefore?: string;
        inboxCursor?: string;
        unreadOnly?: boolean;
      }) =>
        createElement(
          'output',
          {
            'data-fixture-viewer': props.viewerId,
            'data-fixture-before': props.inboxBefore,
            'data-fixture-cursor': props.inboxCursor,
            'data-fixture-unread': props.unreadOnly ? 'true' : undefined,
          },
          props.conversations.map((row) => row.id).join(','),
        ),
    },
  };
  const page = {} as { default: Page };
  load(page, (specifier) => {
    if (!(specifier in dependencies)) throw new Error('Unexpected inbox dependency');
    return dependencies[specifier];
  });
  const html = renderToStaticMarkup(
    await page.default({
      searchParams: Promise.resolve({ before: cursor, cursor: signedCursor, unread }),
    }),
  );
  expect(read.mock.calls).toEqual([
    [listPath],
    ['/api/v1/message-requests/count'],
    ['/api/v1/users/me'],
  ]);
  return { html, t };
}

const olderHref = `/messages?before=${encodeURIComponent(older)}`;

it.each(['en', 'hi'] as const)(
  'does not announce the end when an older page filters out all rows in %s',
  async (locale) => {
    const { html, t } = await render(
      Array.from({ length: 20 }, (_, index) => direct(index, true)),
      before,
      locale,
    );
    expect(html).not.toContain(t('messages.noOlder'));
    expect(html).not.toContain(t('messages.endOfInbox'));
    expect(html).toContain(
      locale === 'hi' ? 'इस पेज पर कोई बातचीत नहीं है।' : 'No conversations on this page.',
    );
    expect(html.split(`href="${olderHref}"`)).toHaveLength(2);
    expect(html).toContain(t('messages.olderConversations'));
    expect(html).toContain('href="/messages/requests"');
    expect(html).not.toContain('fixture-conversation-');
  },
);

it('does not claim there are no conversations at all on a filtered first page', async () => {
  const { html, t } = await render(Array.from({ length: 20 }, (_, index) => direct(index, true)));
  expect(html).not.toContain(t('messages.empty'));
  expect(html).toContain('No conversations on this page.');
  expect(html.split(`href="/messages?cursor=${nextSigned}"`)).toHaveLength(2);
});

it('keeps the existing first and terminal empty states when no next cursor exists', async () => {
  const first = await render([]);
  expect(first.html).toContain(first.t('messages.empty'));
  expect(first.html).not.toContain('No conversations on this page.');
  const last = await render([direct(0, true)], before);
  expect(last.html).toContain(last.t('messages.endOfInbox'));
  expect(last.html).toContain(last.t('messages.backToTop'));
  expect(last.html).not.toContain(last.t('messages.olderConversations'));
});

it('keeps outgoing requests as ordinary inbox rows and uses the unfiltered page cursor', async () => {
  const rows = Array.from({ length: 20 }, (_, index) => direct(index, index !== 0));
  const { html } = await render(rows, before);
  expect(html).toContain(
    '<output data-fixture-viewer="fixture-viewer" data-fixture-before="' +
      before +
      '">fixture-conversation-0</output>',
  );
  expect(html).not.toContain('fixture-conversation-19');
  expect(html).not.toContain('No conversations on this page.');
  expect(html.split(`href="${olderHref}"`)).toHaveLength(2);
});

it.each(['en', 'hi'] as const)(
  'keeps the request queue reachable without an invented count in %s',
  async (locale) => {
    for (const count of [new Error('Inert count failure'), { pending: 0 }, { pending: '2' }]) {
      const { html, t } = await render([direct(0, true)], undefined, locale, count);
      expect(html.split('href="/messages/requests"')).toHaveLength(2);
      expect(html).toContain('href="/messages/requests"');
      expect(html).toContain('data-prefetch="false"');
      expect(html).toContain(t('messages.requestsTitle'));
      expect(html).not.toContain(t('messages.requestCount', { count: 0 }));
      expect(html).not.toContain(t('messages.requestCount', { count: 2 }));
      expect(html).not.toContain('fixture-conversation-');
    }
  },
);

it('preserves a genuine pending count without prefetching the request queue', async () => {
  const { html, t } = await render([], undefined, 'en', { pending: 103 });
  expect(html.split('href="/messages/requests"')).toHaveLength(2);
  expect(html).toContain('99+');
  expect(html).toContain(t('messages.requestCount', { count: 103 }));
  expect(html).toContain('data-prefetch="false"');
});

it('uses the signed continuation on an empty filtered page and keeps own request controls separate', async () => {
  const { html, t } = await render(
    [direct(0, true)],
    undefined,
    'en',
    { pending: 1 },
    'prior_signed',
    'next_signed',
  );
  expect(html).toContain(t('messages.emptyPage'));
  expect(html).not.toContain(t('messages.endOfInbox'));
  expect(html).toContain('href="/messages?cursor=next_signed"');
  expect(html).toContain('href="/messages/requests"');
  expect(html).not.toContain('fixture-conversation-');
});
it('retains signed origin on ordinary outgoing rows and never exposes the incoming request in the inbox', async () => {
  const { html } = await render(
    [direct(0, false), direct(1, true)],
    undefined,
    'en',
    { pending: 1 },
    'prior_signed',
    null,
  );
  expect(html).toContain('data-fixture-cursor="prior_signed">fixture-conversation-0</output>');
  expect(html).not.toContain('fixture-conversation-1');
  expect(html).toContain('href="/messages"');
});
it('offers explicit latest-page recovery after an invalid signed cursor without a legacy read', async () => {
  const error = new ApiError(
    400,
    { error: { code: 'INVALID_CURSOR', message: 'Invalid' } },
    'Invalid',
  );
  const { html, t } = await render(
    [],
    undefined,
    'en',
    { pending: 1 },
    'expired_signed',
    null,
    error,
  );
  expect(html).toContain(t('messages.invalidInboxCursor'));
  expect(html).toContain(t('messages.backToTop'));
  expect(html).toContain('href="/messages/requests"');
  expect(html).not.toContain(t('messages.empty'));
});

const unreadRow = (
  index: number,
  count: number,
  incoming = false,
  capped = false,
): ConversationView => ({
  ...direct(index, incoming),
  unreadCount: count,
  unreadCapped: capped,
});

it.each(['en', 'hi'] as const)(
  'unread current-page filter combines exact native counts with existing incoming exclusion %s',
  async (locale) => {
    const selected = [
      unreadRow(0, 0),
      unreadRow(1, 1),
      unreadRow(2, 99, false, true),
      unreadRow(3, 4, true),
      unreadRow(4, 0, false, true),
      unreadRow(5, -1),
    ];
    const { html, t } = await render(
      selected,
      undefined,
      locale,
      { pending: 2 },
      'prior_signed',
      'next_signed',
      undefined,
      '1',
    );
    expect(html).toContain(
      'data-fixture-cursor="prior_signed" data-fixture-unread="true">fixture-conversation-1,fixture-conversation-2</output>',
    );
    for (const index of [0, 3, 4, 5]) expect(html).not.toContain('fixture-conversation-' + index);
    expect(html).toContain(t('messages.inboxUnreadPage'));
    expect(html).toContain('href="/messages?cursor=prior_signed&amp;unread=1" aria-current="true"');
    expect(html).toContain('href="/messages?cursor=prior_signed"');
    expect(html).toContain('href="/messages?cursor=next_signed&amp;unread=1"');
    expect(html).toContain('href="/messages?unread=1"');
    expect(html).toContain('href="/messages/requests"');
    expect(html).toContain(t('messages.requestCount', { count: 2 }));
  },
);

it('unread legacy continuation retains the original unfiltered page timestamp even when no row matches', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => unreadRow(i, 0));
  const { html, t } = await render(
    rows,
    before,
    'en',
    { pending: 1 },
    undefined,
    null,
    undefined,
    '1',
  );
  expect(html).toContain(t('messages.inboxNoUnreadPage'));
  expect(html).not.toContain(t('messages.empty'));
  expect(html).not.toContain(t('messages.endOfInbox'));
  expect(html).toContain('href="' + olderHref + '&amp;unread=1"');
  expect(html).toContain(
    'href="/messages?before=' + encodeURIComponent(before) + '&amp;unread=1" aria-current="true"',
  );
  expect(html).toContain('href="/messages?unread=1"');
  expect(html).not.toContain('fixture-conversation-');
});

it.each([null, 'next_signed'])(
  'unread empty native signed page does not claim inbox exhausted, next=%s',
  async (next) => {
    const { html, t } = await render(
      [unreadRow(0, 10, true), unreadRow(1, 0)],
      undefined,
      'en',
      { pending: 1 },
      'prior_signed',
      next,
      undefined,
      '1',
    );
    expect(html).toContain(t('messages.inboxNoUnreadPage'));
    expect(html).not.toContain(t('messages.endOfInbox'));
    expect(html).not.toContain(t('messages.empty'));
    expect(html.includes('href="/messages?cursor=next_signed&amp;unread=1"')).toBe(next !== null);
    expect(html).toContain('href="/messages?unread=1"');
    expect(html).toContain('href="/messages/requests"');
  },
);

it.each([
  { unread: ['1', '1'] },
  { unread: ['0', '1'] },
  { unread: '' },
  { unread: 'true' },
  { unread: '0' },
])(
  'invalid unread selection explicitly retains All, no inference or extra native read %j',
  async ({ unread }) => {
    const { html, t } = await render(
      [unreadRow(0, 0), unreadRow(1, 1), unreadRow(2, 9, true)],
      undefined,
      'hi',
      { pending: 1 },
      'prior_signed',
      'next_signed',
      undefined,
      unread,
    );
    expect(html).toContain(t('messages.inboxFilterInvalid'));
    expect(html).toContain('href="/messages?cursor=prior_signed" aria-current="true"');
    expect(html).toContain('fixture-conversation-0,fixture-conversation-1');
    expect(html).not.toContain('fixture-conversation-2');
    expect(html).not.toContain('data-fixture-unread');
    expect(html).toContain('href="/messages?cursor=next_signed"');
  },
);

it.each([400, 503])(
  'unread error preserves filter while respecting invalid-cursor restart or same-position retry %s',
  async (status) => {
    const error = new ApiError(
      status,
      {
        error: {
          code: status === 400 ? 'INVALID_CURSOR' : 'DEPENDENCY_UNAVAILABLE',
          message: 'Synthetic unavailable',
        },
      },
      'Synthetic unavailable',
    );
    const { html } = await render(
      [],
      undefined,
      'en',
      { pending: 1 },
      'prior_signed',
      null,
      error,
      '1',
    );
    expect(html).toContain(
      status === 400
        ? 'href="/messages?unread=1"'
        : 'href="/messages?cursor=prior_signed&amp;unread=1"',
    );
    expect(html).toContain('href="/messages/requests"');
    expect(html).not.toContain('fixture-conversation-');
  },
);
