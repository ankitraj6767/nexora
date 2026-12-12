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
  const t = createTranslator(locale, locale === 'en' ? en : hi);
  const params = opts.noQuery ? {} : { q, cursor: opts.head ? undefined : current };
  const api = vi.fn(() => {
    if (opts.unavailable) return Promise.reject(new FixtureApiError('Search unavailable'));
    return Promise.resolve({ items: opts.items ?? [], nextCursor: opts.nextCursor });
  });
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({ children, prefetch, ...props }: { children?: ReactNode; prefetch?: boolean }) =>
        createElement('a', { ...props, 'data-prefetch': String(prefetch) }, children),
    },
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
  const html = renderToStaticMarkup(await page.default({ searchParams: Promise.resolve(params) }));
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
