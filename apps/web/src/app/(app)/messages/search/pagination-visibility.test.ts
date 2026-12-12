import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import * as conversationSearch from '@/lib/conversation-search';
import { relativeTime } from '@/lib/format';

type SearchPage = typeof import('./page').default;
type Locale = 'en' | 'hi';
const q = 'synthetic + नोट';
const current = 'uYh81mA.e8f_D1';
const older = 'uYh65lE.f38A_2';
const escapeMarkupText = (text: string) =>
  renderToStaticMarkup(createElement(Fragment, null, text));
const row = {
  id: 'synthetic-visible-message',
  body: 'Published synthetic search row',
  conversationId: 'synthetic-visible-conversation',
  sentAt: '2026-11-01T00:10:00Z',
};
class FixtureApiError extends Error {
  status = 403;
}

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  module: { default: SearchPage },
  require: (name: string) => unknown,
) => void;

type SearchParams = Awaited<Parameters<SearchPage>[0]['searchParams']>;

async function renderRoute(params: SearchParams, locale: Locale, api: (path: string) => unknown) {
  const t = createTranslator(locale, locale === 'en' ? en : hi);
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({ children, prefetch, ...props }: { children?: ReactNode; prefetch?: boolean }) =>
        createElement('a', { ...props, 'data-prefetch': String(prefetch) }, children),
    },
    '@/lib/conversation-search': conversationSearch,
    '@/lib/api': { api, ApiError: FixtureApiError },
    '@/lib/format': { relativeTime },
    '@/lib/seo': { NOINDEX: { index: false } },
    '@/i18n/server': {
      getT: () => Promise.resolve(t),
      getFormatLocale: () => Promise.resolve(locale),
    },
  };
  const page = {} as { default: SearchPage };
  load(page, (name) => {
    if (!(name in dependencies)) throw new Error('Unexpected search dependency');
    return dependencies[name];
  });
  return {
    html: renderToStaticMarkup(await page.default({ searchParams: Promise.resolve(params) })),
    t,
  };
}

async function render(
  opts: {
    head?: boolean;
    items?: (typeof row)[];
    nextCursor?: unknown;
    locale?: Locale;
    noQuery?: boolean;
    unavailable?: boolean;
  } = {},
) {
  const locale = opts.locale ?? 'en';
  const params = opts.noQuery ? {} : { q, cursor: opts.head ? undefined : current };
  const api = vi.fn(() => {
    if (opts.unavailable) return Promise.reject(new FixtureApiError('Search unavailable'));
    return Promise.resolve({ items: opts.items ?? [], nextCursor: opts.nextCursor });
  });
  const { html, t } = await renderRoute(params, locale, api);
  const req = new URLSearchParams({ q, limit: '20' });
  if (!opts.head) req.set('cursor', current);
  expect(api.mock.calls).toEqual(opts.noQuery ? [] : [[`/api/v1/messages/search?${req}`]]);
  return { html, t };
}

function moreHref(cursor: string) {
  return `/messages/search?q=${encodeURIComponent(q)}&amp;cursor=${encodeURIComponent(cursor)}`;
}

describe('message search visible results and continuation', () => {
  it.each([
    ['en', true],
    ['en', false],
    ['hi', true],
    ['hi', false],
  ] as const)(
    'keeps the exact continuation even with no visible rows (%s, first=%s)',
    async (locale, head) => {
      const { html, t } = await render({ locale, head, nextCursor: older });
      expect(html).toContain(t('messages.searchEmptyPage'));
      expect(html).not.toContain(t('messages.searchNoMore'));
      expect(html).toContain(`aria-label="${t('messages.pagination')}"`);
      expect(html).toContain(`href="${moreHref(older)}"`);
      expect(html).toContain(`data-prefetch="false">${t('messages.searchMore')}</a>`);
      expect(html).not.toContain('<li');
    },
  );

  it('retains a visible result, its existing thread link, and its valid next page', async () => {
    const { html, t } = await render({ items: [row], nextCursor: older });
    expect(html).toContain(row.body);
    expect(html).toContain(`href="/messages/${row.conversationId}"`);
    expect(html).toContain(`href="${moreHref(older)}"`);
    expect(html).not.toContain(t('messages.searchEmptyPage'));
  });

  it('distinguishes an actual terminal older search from an actually empty first search', async () => {
    const olderPage = await render({ nextCursor: null });
    expect(olderPage.html).toContain(olderPage.t('messages.searchNoMore'));
    expect(olderPage.html).not.toContain(olderPage.t('messages.searchMore'));
    const home = await render({ head: true, nextCursor: null });
    expect(home.html).toContain(home.t('messages.searchEmpty', { query: q }));
    expect(home.html).not.toContain(home.t('messages.searchMore'));
  });

  it.each([current, '', ' ', 88])(
    'does not link an unusable continuation: %s',
    async (nextCursor) => {
      const { html, t } = await render({ nextCursor });
      expect(html).toContain(escapeMarkupText(t('messages.searchError')));
      expect(html).not.toContain(t('messages.searchNoMore'));
      expect(html).not.toContain(t('messages.searchMore'));
      expect(html).not.toContain('aria-label="Pagination"');
    },
  );

  it('leaves authorization and search activation unchanged', async () => {
    const rejected = await render({ unavailable: true });
    expect(rejected.html).toContain('role="alert"');
    expect(rejected.html).not.toContain(rejected.t('messages.searchMore'));
    expect(rejected.html).not.toContain(row.body);
    const idle = await render({ noQuery: true });
    expect(idle.html).toContain(escapeMarkupText(idle.t('messages.searchHint')));
    expect(idle.html).not.toContain(idle.t('messages.searchMore'));
  });
});

const verifiedId = '0191bedb-95c0-7000-8000-000000000021';
const verifiedRead = `/api/v1/conversations/${verifiedId}`;
const verifiedContext = { id: verifiedId, title: 'Synthetic private context title' };
const scopedHref = (query?: string, cursor?: string) =>
  conversationSearch.conversationSearchHref(verifiedId, query, cursor).replaceAll('&', '&amp;');
const exactSearch = (cursor?: string) => {
  const params = new URLSearchParams({ q, limit: '20', conversationId: verifiedId });
  if (cursor) params.set('cursor', cursor);
  return `/api/v1/messages/search?${params}`;
};

it.each(['en', 'hi'] as const)(
  'keeps the blank scoped form generic and makes no data reads (%s)',
  async (locale) => {
    const read = vi.fn();
    const { html, t } = await renderRoute({ conversationId: verifiedId }, locale, read);
    expect(html).toContain(t('messages.searchInConversation'));
    expect(html).toContain(t('messages.searchConversationHint'));
    expect(html).toContain(`name="conversationId" value="${verifiedId}"`);
    expect(html).not.toContain(t('messages.backToConversation'));
    expect(html).not.toContain('name="cursor"');
    expect(read).not.toHaveBeenCalled();
  },
);

it('authorizes the exact scope, shows only its matching message and keeps its query and next cursor', async () => {
  const read = vi.fn((path: string) => {
    if (path === verifiedRead) return Promise.resolve(verifiedContext);
    if (path === exactSearch(current))
      return Promise.resolve({
        items: [{ ...row, conversationId: verifiedId }],
        nextCursor: older,
      });
    throw new Error('Unexpected scoped fixture query');
  });
  const { html, t } = await renderRoute(
    { conversationId: verifiedId, q, cursor: current },
    'en',
    read,
  );
  expect(read.mock.calls).toEqual([[verifiedRead], [exactSearch(current)]]);
  expect(html).toContain(row.body);
  expect(html).toContain(scopedHref(q, older));
  expect(html).toContain(`aria-label="${t('messages.backToConversation')}"`);
  expect(html).toContain(`href="/messages/${verifiedId}"`);
  expect(html).toContain(`data-prefetch="false">${t('messages.searchMore')}</a>`);
  expect(html).not.toContain(verifiedContext.title);
  expect(html).not.toContain('name="cursor"');
});

it.each([
  {},
  { id: verifiedId, request: { incoming: true, state: 'PENDING' } },
  { id: verifiedId, request: { incoming: 'unknown', state: 'PENDING' } },
  new FixtureApiError('Synthetic denied detail'),
])(
  'fails closed on unconfirmed membership or an incoming request without disclosing it',
  async (context) => {
    const read = vi.fn((path: string) => {
      if (path !== verifiedRead) throw new Error('Only context may be read');
      return context instanceof Error ? Promise.reject(context) : Promise.resolve(context);
    });
    const { html, t } = await renderRoute({ conversationId: verifiedId, q }, 'en', read);
    expect(read.mock.calls).toEqual([[verifiedRead]]);
    expect(html).toContain(t('messages.searchConversationUnavailable'));
    expect(html).not.toContain(t('messages.backToConversation'));
    expect(html).not.toContain('Synthetic denied detail');
    expect(html).not.toContain('role="search"');
    expect(html).not.toContain(row.body);
  },
);

it.each([
  { conversationId: '' },
  { conversationId: [verifiedId, verifiedId] },
  { conversationId: verifiedId, q: [q, q] },
  { conversationId: verifiedId, cursor: [current, current] },
])(
  'never falls back to a global read for a malformed or repeated scoped request',
  async (params) => {
    const read = vi.fn();
    const { html, t } = await renderRoute({ q, ...params }, 'en', read);
    expect(read).not.toHaveBeenCalled();
    expect(html).toContain(t('messages.searchConversationUnavailable'));
    expect(html).not.toContain('role="search"');
  },
);

it.each(['PENDING', 'ACCEPTED'] as const)(
  'does not distinguish sender-facing %s contact state',
  async (state) => {
    const read = vi.fn((path: string) => {
      if (path === verifiedRead)
        return Promise.resolve({
          ...verifiedContext,
          request: { incoming: false, state },
        });
      if (path === exactSearch()) return Promise.resolve({ items: [], nextCursor: null });
      throw new Error('Unexpected scoped fixture query');
    });
    const { html, t } = await renderRoute({ conversationId: verifiedId, q }, 'en', read);
    expect(read.mock.calls).toEqual([[verifiedRead], [exactSearch()]]);
    expect(html).toContain(t('messages.searchEmpty', { query: q }));
    expect(html).not.toContain(t('messages.searchConversationUnavailable'));
    expect(html).not.toContain(state);
  },
);

it('leaves cross-scope cursor rejection to the native read, with only a scoped restart link', async () => {
  const outOfScopeFixture = 'fixture-bound-to-another-conversation';
  const read = vi.fn((path: string) => {
    if (path === verifiedRead) return Promise.resolve(verifiedContext);
    if (path === exactSearch(outOfScopeFixture)) {
      const error = new FixtureApiError('Synthetic opaque server rejection detail');
      error.status = 400;
      return Promise.reject(error);
    }
    throw new Error('Unexpected scoped fixture query');
  });
  const { html, t } = await renderRoute(
    {
      conversationId: verifiedId,
      q,
      cursor: outOfScopeFixture,
    },
    'en',
    read,
  );
  expect(read.mock.calls).toEqual([[verifiedRead], [exactSearch(outOfScopeFixture)]]);
  expect(html).toContain(scopedHref(q));
  expect(html).toContain(escapeMarkupText(t('messages.searchError')));
  expect(html).not.toContain(outOfScopeFixture);
  expect(html).not.toContain('Synthetic opaque server rejection detail');
  expect(html).not.toContain(t('messages.searchMore'));
});

it.each([403, 404])(
  'does not render previously matched context after final search refusal (%s)',
  async (status) => {
    const read = vi.fn((path: string) => {
      if (path === verifiedRead) return Promise.resolve(verifiedContext);
      if (path === exactSearch()) {
        const error = new FixtureApiError('Synthetic opaque server rejection detail');
        error.status = status;
        return Promise.reject(error);
      }
      throw new Error('Unexpected scoped fixture query');
    });
    const { html, t } = await renderRoute({ conversationId: verifiedId, q }, 'en', read);
    expect(read.mock.calls).toEqual([[verifiedRead], [exactSearch()]]);
    expect(html).toContain(t('messages.searchConversationUnavailable'));
    expect(html).not.toContain(verifiedContext.title);
    expect(html).not.toContain(t('messages.backToConversation'));
    expect(html).not.toContain('role="search"');
  },
);
