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
import * as conversationSearch from '@/lib/conversation-search';
import { ApiError } from '@/lib/api';
import { conversationTitle, otherParticipants, participantName } from '@/lib/conversations';
import * as inboxNavigation from '@/lib/inbox-navigation';
import * as directPresence from '@/lib/direct-presence';
import type { ConversationView, MessageView } from '@/lib/types';

type Page = typeof import('./page').default;
const id = '0191bedb-95c0-7000-8000-000000000001';
const sentAt = '2026-11-01T00:30:00.000Z';
const selected = '2026-11-01T01:00:00.000Z';
const canonical = `/messages/${id}`;
const endpoint = `/api/v1/conversations/${id}`;
const profile = '/api/v1/users/me';
const notAvailable = new ApiError(404, undefined, 'Synthetic membership refusal');
const base: ConversationView = {
  id,
  type: 'DIRECT',
  participants: [],
  unreadCount: 0,
  unreadCapped: false,
  muted: false,
  notificationLevel: 'ALL',
  ownRole: 'MEMBER',
  createdAt: sentAt,
};
const historyRow: MessageView = {
  id: 'fixture-message',
  conversationId: id,
  senderId: 'fixture-viewer',
  body: 'Synthetic history row',
  kind: 'TEXT',
  media: [],
  reactionCount: 0,
  readBy: [],
  editedFlag: false,
  deletedForEveryone: false,
  pendingReview: false,
  sentAt,
};
const transpiled = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(transpiled.outputText, ['exports', 'require']) as (
  exports: { default: Page },
  require: (path: string) => unknown,
) => void;

const historySource = ts.transpileModule(
  readFileSync(new URL('../../../../lib/message-history.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
);
const loadHistory = compileFunction(historySource.outputText, ['exports', 'require']) as (
  target: typeof import('@/lib/message-history'),
  require: (path: string) => unknown,
) => void;

function fixture({
  before,
  cursor,
  inboxCursor,
  nextCursor = null,
  expired = false,
  locale = 'en',
  rows = [],
  readOnly = false,
  denied = false,
  firstContact,
  activePeer = false,
}: {
  before?: string;
  cursor?: string;
  inboxCursor?: string;
  nextCursor?: string | null;
  expired?: boolean;
  locale?: 'en' | 'hi';
  rows?: MessageView[];
  readOnly?: boolean;
  denied?: boolean;
  firstContact?: ConversationView['request'];
  activePeer?: boolean;
}) {
  const viewer = activePeer ? '11111111-1111-4111-8111-111111111111' : 'fixture-viewer';
  const peer = '22222222-2222-4222-8222-222222222222';
  const participants = activePeer
    ? [
        { userId: viewer, handle: 'fixture.owner', left: false, admin: false, joinedAt: sentAt },
        { userId: peer, handle: 'fixture.peer', left: false, admin: false, joinedAt: sentAt },
      ]
    : [];
  const notFound = vi.fn((): never => {
    throw new Error('Synthetic not found');
  });
  const historyPath = before
    ? `${endpoint}/messages?limit=30&before=${encodeURIComponent(before)}`
    : `${endpoint}/messages/page?limit=30${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`;
  const api = vi.fn((path: string): Promise<unknown> => {
    switch (path) {
      case endpoint:
        return denied
          ? Promise.reject(notAvailable)
          : Promise.resolve({ ...base, participants, readOnly, request: firstContact });
      case historyPath:
        if (expired)
          return Promise.reject(
            new ApiError(
              400,
              { error: { code: 'INVALID_CURSOR', message: 'Invalid cursor' } },
              'Invalid',
            ),
          );
        return Promise.resolve(before ? rows : { items: rows, nextCursor, totalCount: null });
      case endpoint + '/typing':
        return Promise.resolve({ userIds: [] });
      case profile:
        return Promise.resolve({ userId: viewer });
      default:
        throw new Error('Unexpected synthetic route read');
    }
  });
  const historyModule = {} as typeof import('@/lib/message-history');
  loadHistory(historyModule, (path) => {
    if (path === '@/lib/api') return { api, ApiError };
    if (path === '@/lib/inbox-navigation') return inboxNavigation;
    throw new Error('Unexpected history fixture dependency');
  });
  const t = createTranslator(locale, locale === 'en' ? en : hi);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({ prefetch, children, ...rest }: { prefetch?: boolean; children: ReactNode }) =>
        createElement('a', { ...rest, 'data-fixture-no-prefetch': prefetch === false }, children),
    },
    'next/navigation': { notFound },
    '@/lib/inbox-navigation': inboxNavigation,
    '@/lib/message-history': historyModule,
    '@/lib/conversation-search': conversationSearch,
    '@/lib/api': { api, ApiError },
    '@/lib/conversations': { conversationTitle, otherParticipants, participantName },
    '@/lib/meta': { getMetaConfig: () => Promise.resolve(null) },
    '@/app/(app)/report-actions': { reportReasons: () => Promise.resolve([]) },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '../../Avatar': { Avatar: () => null },
    './MessageBubble': {
      MessageBubble: ({ message }: { message: MessageView }) =>
        createElement('p', {}, message.body),
    },
    './ConfirmedMessageProjection': {
      ConfirmedMessageProvider: ({ children }: { children: ReactNode }) => children,
      ConfirmedMessageList: ({ rows, empty }: { rows: ReactNode[]; empty: ReactNode }) =>
        rows.length ? createElement('ol', {}, rows) : empty,
    },
    './MessageComposer': {
      MessageComposer: () => createElement('textarea', { id: 'fixture-composer' }),
    },
    './MarkRead': { MarkRead: () => null },
    './LiveConversation': { LiveConversation: () => null },
    './RequestDecision': { RequestDecision: () => null },
    '@/lib/direct-presence': directPresence,
    './DirectPresence': {
      DirectPresence: ({ scope }: { scope: directPresence.DirectPresenceScope }) =>
        createElement('span', { 'data-fixture-presence-peer': scope.peerId }),
    },
  };
  const page = {} as { default: Page };
  load(page, (path) => {
    if (!(path in deps)) throw new Error('Unexpected synthetic route dependency');
    return deps[path];
  });
  const render = async () =>
    renderToStaticMarkup(
      await page.default({
        params: Promise.resolve({ conversationId: id }),
        searchParams: Promise.resolve({ before, cursor, inboxCursor }),
      }),
    );
  const expectedReads = [[endpoint], [historyPath], [endpoint + '/typing'], [profile]];
  return { render, t, api, expectedReads, notFound };
}

it.each([
  ['en', 'Back to latest messages'],
  ['hi', 'सबसे नए संदेशों पर वापस जाएँ'],
] as const)(
  'recovers from the true empty earliest page in %s without opening another thread or prefetching',
  async (locale, label) => {
    const { render, t, api, expectedReads } = fixture({ before: selected, locale, readOnly: true });
    const html = await render();
    expect(html).toContain('>' + label + '</a>');
    expect(html.split('href="' + canonical + '"')).toHaveLength(2);
    const link = new RegExp('<a[^>]*href="' + canonical + '"[^>]*>').exec(html)?.[0];
    expect(link).toBeDefined();
    expect(link).not.toContain('data-fixture-no-prefetch');
    expect(html).toContain(t('messages.noOlderMessages'));
    expect(html).not.toContain(t('messages.olderMessages'));
    expect(html).toContain(
      renderToStaticMarkup(createElement('p', {}, t('messages.readOnlyTitle'))).slice(3, -4),
    );
    expect(html).not.toContain('fixture-composer');
    expect(api.mock.calls).toEqual(expectedReads);
  },
);

it('keeps the older control and protected read semantics on a nonterminal historical page', async () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ ...historyRow, id: 'fixture-' + i }));
  const { render, t, api, expectedReads } = fixture({ before: selected, rows });
  const html = await render();
  expect(html).toContain('href="' + canonical + '?before=' + encodeURIComponent(sentAt) + '"');
  expect(html).toContain(t('messages.olderMessages'));
  expect(html).toContain('Back to latest messages');
  expect(html).toContain('Synthetic history row');
  expect(html).toContain('fixture-composer');
  expect(api.mock.calls).toEqual(expectedReads);
});

it('keeps the latest page unchanged, with no self-navigation', async () => {
  const { render, t, api, expectedReads } = fixture({});
  const html = await render();
  expect(html).not.toContain('href="' + canonical + '"');
  expect(html).not.toContain('Back to latest messages');
  expect(html).toContain(t('messages.noMessages'));
  expect(api.mock.calls).toEqual(expectedReads);
});

it('keeps a refused conversation not found instead of giving it a recovery link', async () => {
  const { render, notFound, api, expectedReads } = fixture({ before: selected, denied: true });
  await expect(render()).rejects.toThrow('Synthetic not found');
  expect(notFound).toHaveBeenCalledExactlyOnceWith();
  expect(api.mock.calls).toEqual(expectedReads);
});

it('gives an existing authorized thread a non-prefetched search link without reading any messages anew', async () => {
  const f = fixture({});
  const html = await f.render();
  expect(html).toContain(
    `href="${conversationSearch.conversationSearchHref(id)}" class="nx-btn-secondary inline-flex" data-fixture-no-prefetch="true">${f.t('messages.searchInConversation')}`,
  );
  expect(f.api.mock.calls).toEqual(f.expectedReads);
});

it.each([true, false])(
  'does not expose the sender-side pending distinction (recipient=%s)',
  async (incoming) => {
    const f = fixture({
      firstContact: { requestId: 'fixture-request', incoming, state: 'PENDING' },
    });
    const html = await f.render();
    expect(html.includes(conversationSearch.conversationSearchHref(id))).toBe(!incoming);
    expect(f.api.mock.calls).toEqual(f.expectedReads);
  },
);

it('renders an opaque continuation even with zero visible rows; never claims end of history', async () => {
  const f = fixture({ cursor: 'cursor_current', nextCursor: 'cursor_next' });
  const html = await f.render();
  expect(html).toContain('href="' + canonical + '?cursor=cursor_next"');
  expect(html).toContain(f.t('messages.emptyHistoryPage'));
  expect(html).not.toContain(f.t('messages.noOlderMessages'));
  expect(html).not.toContain(f.t('messages.startOfConversation'));
  expect(html).toContain('Back to latest messages');
  expect(f.api.mock.calls).toEqual(f.expectedReads);
});

it('shows authorized expired-cursor recovery without restarting history or enabling composer', async () => {
  const f = fixture({ cursor: 'cursor_expired', expired: true });
  const html = await f.render();
  expect(html).toContain(f.t('messages.invalidHistoryCursor'));
  expect(html).toContain('href="' + canonical + '"');
  expect(html).not.toContain('fixture-composer');
  expect(f.api.mock.calls).toEqual(f.expectedReads);
});

it('retains an authenticated signed inbox origin through older and latest message history links', async () => {
  const f = fixture({
    cursor: 'current_history',
    nextCursor: 'next_history',
    inboxCursor: 'origin_inbox',
  });
  const html = await f.render();
  expect(html).toContain('href="/messages?cursor=origin_inbox"');
  expect(html).toContain('href="' + canonical + '?inboxCursor=origin_inbox"');
  expect(html).toContain(
    'href="' + canonical + '?inboxCursor=origin_inbox&amp;cursor=next_history"',
  );
  expect(html).not.toContain('lg:hidden');
  expect(f.api.mock.calls).toEqual(f.expectedReads);
});

it('only an exact current visible direct peer mounts the presence reader, not blocked or incoming pending', async () => {
  const f = fixture({ activePeer: true });
  expect(await f.render()).toContain(
    'data-fixture-presence-peer="22222222-2222-4222-8222-222222222222"',
  );
  expect(f.api.mock.calls).toEqual(f.expectedReads);
  const blocked = fixture({ activePeer: true, readOnly: true });
  expect(await blocked.render()).not.toContain('data-fixture-presence-peer');
  const pending = fixture({
    activePeer: true,
    firstContact: { requestId: 'fixture-pending', incoming: true, state: 'PENDING' },
  });
  expect(await pending.render()).not.toContain('data-fixture-presence-peer');
});
