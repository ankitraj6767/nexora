import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import type { ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import { tagViewer } from '@/lib/tag-page';
import type { FollowedTagRead, FollowedTagSelection } from '@/lib/followed-hashtags';
import * as nav from '@/lib/followed-tag-navigation';
const viewerId = '11111111-1111-4111-8111-111111111111',
  tag = 'fixturetag',
  followedAt = '2026-12-28T00:00:00.123456Z',
  cursor = 'native_cursor';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Page = typeof import('./page').default;
const t = createTranslator('en', en);
function fixture(
  reading: FollowedTagRead,
  actor: unknown = { kind: 'signed-in', me: { userId: viewerId } },
) {
  const read = vi.fn().mockResolvedValue(reading),
    row = vi.fn(),
    scope = vi.fn();
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        jsx('a', { href, children }),
    },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '@/lib/viewer': { getViewer: () => Promise.resolve(actor) },
    '@/lib/tag-page': { tagViewer },
    '@/lib/followed-hashtags': { readFollowedHashtags: read },
    '@/lib/followed-tag-navigation': nav,
    './FollowedTagRows': {
      FollowedTagRow: ({ selection }: { selection: FollowedTagSelection }) => {
        row(selection);
        return jsx('p', { children: '#' + selection.tag });
      },
      FollowedTagScope: ({
        viewerId: owner,
        children,
      }: {
        viewerId: string;
        children: ReactNode;
      }) => {
        scope(owner);
        return children;
      },
    },
  };
  const mod = {} as { default: Page };
  (
    compileFunction(source, ['exports', 'require']) as (
      output: typeof mod,
      req: (name: string) => unknown,
    ) => void
  )(mod, (name) => {
    if (!(name in deps)) throw Error('Unexpected followed tag route dependency');
    return deps[name];
  });
  return {
    read,
    row,
    scope,
    render: async (position?: string) =>
      renderToStaticMarkup(
        await mod.default({ searchParams: Promise.resolve({ cursor: position }) }),
      ),
  };
}
it('selected own row carries exact originating cursor and full timestamp, no inferred public link', async () => {
  const f = fixture({
    kind: 'ready',
    viewerId,
    cursor,
    page: { items: [{ tag, followedAt }], nextCursor: 'older_cursor' },
  });
  const html = await f.render(cursor);
  expect(f.read).toHaveBeenCalledExactlyOnceWith(viewerId, cursor);
  expect(f.scope).toHaveBeenCalledExactlyOnceWith(viewerId);
  expect(f.row).toHaveBeenCalledExactlyOnceWith({ viewerId, tag, followedAt, cursor });
  expect(html).toContain('#' + tag);
  expect(html).not.toContain('href="/tags/' + tag + '"');
  expect(html).toContain('href="/settings/followed-hashtags?cursor=older_cursor"');
  expect(html).not.toContain('No more followed tags were returned');
});
it('empty continuation stays explicit, no fake exhaustion', async () => {
  const f = fixture({ kind: 'ready', viewerId, page: { items: [], nextCursor: 'older_cursor' } });
  const html = await f.render();
  expect(html).toContain('No followed tags were returned on this page.');
  expect(html).toContain('href="/settings/followed-hashtags?cursor=older_cursor"');
  expect(f.row).not.toHaveBeenCalled();
});
it('invalid cursor and unavailable actor show explicit own fresh review but no private row or fake empty', async () => {
  const f = fixture({ kind: 'invalid-cursor' });
  expect(await f.render('expired')).toContain(
    'This older followed-tags link is no longer available.',
  );
  expect(f.row).not.toHaveBeenCalled();
  expect(f.scope).not.toHaveBeenCalled();
  const denied = fixture({ kind: 'unavailable' }, { kind: 'anonymous' });
  const html = await denied.render();
  expect(denied.read).toHaveBeenCalledExactlyOnceWith(undefined, undefined);
  expect(html).toContain('We couldn’t load your current followed tags.');
  expect(html).not.toContain('No followed tags were returned');
  expect(denied.row).not.toHaveBeenCalled();
});
