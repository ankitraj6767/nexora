import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createRequire } from 'node:module';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import type { PostView } from '@/lib/types';
type Component = typeof import('./ProfileTimelineRows').ProfileTimelineRows;
const transpiled = ts.transpileModule(
  readFileSync(new URL('./ProfileTimelineRows.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
).outputText;
const compiled = {} as { ProfileTimelineRows: Component };
const dependencies: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'next/link': createRequire(import.meta.url)('next/link') as unknown,
  '@/app/(app)/PostCard': {
    PostCard: ({ post }: { post: PostView }) => createElement('article', null, post.id),
  },
};
(
  compileFunction(transpiled, ['exports', 'require']) as (
    mod: typeof compiled,
    require: (path: string) => unknown,
  ) => void
)(compiled, (path) => {
  if (!(path in dependencies)) throw Error('Unexpected profile row dependency: ' + path);
  return dependencies[path];
});
const { ProfileTimelineRows } = compiled;

const base = {
  available: true,
  posts: [],
  anonymous: false,
  handle: 'fixture',
  isSelf: false,
  paged: true,
};

it.each(['media', 'tagged'] as const)(
  'continues an empty current %s page without a false terminal claim',
  (tab) => {
    const t = createTranslator('en', en);
    const olderHref = '/u/fixture?tab=' + tab + '&cursor=fixture-next';
    const html = renderToStaticMarkup(
      createElement(ProfileTimelineRows, { ...base, tab, olderHref, t }),
    );
    expect(html).toContain('href="' + olderHref.replace('&', '&amp;') + '"');
    expect(html).toContain(t('feed.emptyPage'));
    expect(html).toContain(t('common.showOlder'));
    expect(html).not.toContain(t('common.endOfList'));
    expect(html).not.toContain(t(tab === 'media' ? 'profile.emptyMedia' : 'profile.emptyTagged'));
  },
);

it.each(['media', 'tagged'] as const)(
  'reports the genuine empty %s page only when no cursor exists',
  (tab) => {
    const t = createTranslator('hi', hi);
    const html = renderToStaticMarkup(createElement(ProfileTimelineRows, { ...base, tab, t }));
    expect(html).toContain(t(tab === 'media' ? 'profile.emptyMedia' : 'profile.emptyTagged'));
    expect(html).not.toContain(t('common.showOlder'));
  },
);

it('retains ordinary rows, older link and terminal page behavior', () => {
  const t = createTranslator('en', en);
  const posts = [{ id: 'fixture-post' }] as PostView[];
  const next = renderToStaticMarkup(
    createElement(ProfileTimelineRows, {
      ...base,
      posts,
      tab: 'posts',
      olderHref: '/u/fixture?before=fixture-old',
      t,
    }),
  );
  expect(next).toContain('<article>fixture-post</article>');
  expect(next).toContain('href="/u/fixture?before=fixture-old"');
  const done = renderToStaticMarkup(
    createElement(ProfileTimelineRows, { ...base, posts, tab: 'media', t }),
  );
  expect(done).toContain('<article>fixture-post</article>');
  expect(done).toContain(t('common.endOfList'));
  expect(done).not.toContain(t('common.showOlder'));
});

it('does not report an unavailable read as empty', () => {
  const t = createTranslator('en', en);
  const html = renderToStaticMarkup(
    createElement(ProfileTimelineRows, { ...base, available: false, tab: 'tagged', t }),
  );
  expect(html).toBe('');
});
