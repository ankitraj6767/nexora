import { compileFunction } from 'node:vm';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import * as search from '@/lib/conversation-search-page';
import { NOINDEX } from '@/lib/seo';

const owner = '0191bedb-95c0-7000-8000-000000000001';
const item = { id: '0191bedb-95c0-7000-8000-000000000002', title: 'Exact current group' };
const code = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Page = typeof import('./page');
async function render(
  query: { q?: string | string[]; cursor?: string | string[] },
  result: unknown,
  current: unknown = { kind: 'signed-in', me: { userId: owner } },
  locale: 'en' | 'hi' = 'en',
) {
  const load = vi.fn(() => Promise.resolve(result));
  const t = createTranslator(locale, locale === 'en' ? en : hi);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      __esModule: true,
      default: ({
        children,
        prefetch: _prefetch,
        ...props
      }: {
        children?: import('react').ReactNode;
        prefetch?: boolean;
      }) => createElement('a', props, children),
    },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '@/lib/seo': { NOINDEX },
    '@/lib/viewer': { getViewer: () => Promise.resolve(current) },
    '@/lib/conversation-search-page': { ...search, loadConversationSearch: load },
    '../ConversationRow': {
      ConversationRow: (props: {
        conversation: typeof item;
        viewerId: string;
        documentNavigation?: boolean;
      }) =>
        createElement(
          'a',
          {
            href: '/messages/' + props.conversation.id,
            'data-fixture-owner': props.viewerId,
            'data-native-nav': props.documentNavigation,
          },
          props.conversation.title,
        ),
    },
  };
  const compiled = {} as Page;
  const evaluate = compileFunction(code, ['exports', 'require']) as (
    exports: Page,
    require: (name: string) => unknown,
  ) => void;
  evaluate(compiled, (name) => {
    if (!(name in deps)) throw Error('Unexpected search page dependency');
    return deps[name];
  });
  return {
    html: renderToStaticMarkup(await compiled.default({ searchParams: Promise.resolve(query) })),
    load,
    t,
    meta: await compiled.generateMetadata(),
  };
}

it.each(['en', 'hi'] as const)(
  'distinct title/participant-only form, no search on blank, noindex %s',
  async (locale) => {
    const { html, load, t, meta } = await render({}, undefined, undefined, locale);
    expect(load).not.toHaveBeenCalled();
    expect(meta.robots).toEqual(NOINDEX);
    expect(html).toContain(t('messages.findConversations'));
    expect(html).toContain('action="/messages/conversations"');
    expect(html).toContain('href="/messages/search"');
    expect(html).toContain(t('messages.findHint'));
  },
);
it('preserves exactly current native search query and encrypted continuation even for an empty candidate window', async () => {
  const { html, load, t } = await render(
    { q: '@fixture', cursor: 'first' },
    { kind: 'page', items: [], nextCursor: 'next' },
  );
  expect(load).toHaveBeenCalledExactlyOnceWith(owner, {
    kind: 'search',
    query: '@fixture',
    cursor: 'first',
  });
  expect(html).toContain(t('messages.findEmptyContinue'));
  expect(html).not.toContain(t('messages.findNoMore'));
  expect(html).toContain('href="/messages/conversations?q=%40fixture&amp;cursor=next"');
  expect(html).not.toContain('data-conversation-search-result');
});
it('renders only authorized delivered result and native ordinary destination without private query', async () => {
  const { html, load } = await render(
    { q: 'private query' },
    { kind: 'page', items: [item], nextCursor: null },
  );
  expect(load).toHaveBeenCalledOnce();
  expect(html).toContain('data-conversation-search-result="' + item.id + '"');
  expect(html).toContain('href="/messages/' + item.id + '"');
  expect(html).toContain('data-fixture-owner="' + owner + '"');
  expect(html).toContain('data-native-nav="true"');
  expect(html).not.toContain('cursor=');
});
it.each(['invalid-cursor', 'unavailable', 'rate-limited'] as const)(
  'native refusal never shows false empty/results %s',
  async (kind) => {
    const { html, t } = await render({ q: 'fixture', cursor: 'opaque' }, { kind });
    expect(html).toContain('role="alert"');
    expect(html).not.toContain(t('messages.findNoMore'));
    expect(html).not.toContain(t('messages.findEmpty'));
    expect(html).not.toContain('data-conversation-search-result');
    if (kind === 'invalid-cursor')
      expect(html).toContain('href="/messages/conversations?q=fixture"');
    else expect(html).toContain('href="/messages/conversations?q=fixture&amp;cursor=opaque"');
  },
);
it('malformed cursor or changed/unavailable current viewer never issues native query', async () => {
  const invalid = await render({ q: 'fixture', cursor: ['one', 'two'] }, undefined);
  expect(invalid.load).not.toHaveBeenCalled();
  expect(invalid.html).toContain(invalid.t('messages.findInvalidCursor'));
  for (const current of [{ kind: 'expired' }, { kind: 'signed-in', me: { userId: 'invalid' } }]) {
    const result = await render({ q: 'fixture' }, undefined, current);
    expect(result.load).not.toHaveBeenCalled();
    expect(result.html).toContain(
      renderToStaticMarkup(createElement('p', null, result.t('messages.searchError'))).replace(
        /^<p>|<\/p>$/g,
        '',
      ),
    );
    expect(result.html).not.toContain(result.t('messages.findEmpty'));
  }
});
