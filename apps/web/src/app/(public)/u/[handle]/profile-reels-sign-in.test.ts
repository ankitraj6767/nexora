import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import { compactCount, relativeTime } from '@/lib/format';

type Component = typeof import('./ProfileReels').ProfileReels;
const nextLink: unknown = createRequire(import.meta.url)('next/link');
const transpiled = ts.transpileModule(
  readFileSync(new URL('./ProfileReels.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'ProfileReels.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(transpiled.outputText, ['exports', 'require']) as (
  exports: { ProfileReels: Component },
  require: (specifier: string) => unknown,
) => void;

function fixture(locale: 'en' | 'hi') {
  const t = createTranslator(locale, locale === 'en' ? en : hi);
  const read = vi.fn<(url: string) => Promise<unknown>>(() =>
    Promise.reject(new Error('Unexpected reels fixture read')),
  );
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': nextLink,
    '@/lib/api': { api: read, ApiError: Error },
    '@/lib/format': { compactCount, relativeTime },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
  };
  const page = {} as { ProfileReels: Component };
  load(page, (specifier) => {
    if (!(specifier in dependencies)) throw new Error('Unexpected reels fixture dependency');
    return dependencies[specifier];
  });
  return { ...page, read, t };
}

it.each([
  ['en', 'Sign in to view reels from @fixture-creator.'],
  ['hi', '@fixture-creator की रील्स देखने के लिए साइन इन करें।'],
] as const)(
  'names reels (not communities) in the signed-out %s prompt without making a protected read',
  async (locale, expected) => {
    const { ProfileReels, read, t } = fixture(locale);
    const html = renderToStaticMarkup(
      await ProfileReels({
        userId: 'fixture-user-id',
        handle: 'fixture-creator',
        anonymous: true,
        cursor: 'fixture-older',
      }),
    );
    expect(html).not.toContain(t('profile.communities.signIn', { handle: 'fixture-creator' }));
    expect(html).toContain(expected);
    expect(html).toContain(`>${t('profile.communities.signInAction')}</a>`);
    expect(html.split('href="/login"')).toHaveLength(2);
    expect(html).not.toContain('/p/');
    expect(html).not.toContain('fixture-user-id');
    expect(read).not.toHaveBeenCalled();
  },
);

it('keeps the signed-in selected page, companion post, and next cursor link', async () => {
  const { ProfileReels, read, t } = fixture('en');
  read.mockResolvedValueOnce({
    items: [
      {
        id: 'fixture-reel',
        postId: 'fixture-companion',
        media: { renditions: [] },
        caption: 'Synthetic caption',
        viewCount: 0,
      },
    ],
    nextCursor: 'fixture-next',
  });
  const html = renderToStaticMarkup(
    await ProfileReels({
      userId: 'fixture-user-id',
      handle: 'fixture-creator',
      anonymous: false,
      cursor: 'fixture-older',
    }),
  );
  expect(read.mock.calls).toEqual([
    ['/api/v1/shortvideos/users/fixture-user-id?limit=18&cursor=fixture-older'],
  ]);
  expect(html).toContain('href="/p/fixture-companion"');
  expect(html).toContain('aria-label="Reel: Synthetic caption"');
  expect(html).toContain('href="/u/fixture-creator?tab=reels&amp;cursor=fixture-next"');
  expect(html).not.toContain(t('profile.communities.signInAction'));
  expect(html).not.toContain('href="/login"');
});

it('keeps the signed-in successful empty state distinct from a sign-in request', async () => {
  const { ProfileReels, read, t } = fixture('en');
  read.mockResolvedValueOnce({ items: [] });
  const html = renderToStaticMarkup(
    await ProfileReels({ userId: 'fixture-user-id', handle: 'fixture-creator', anonymous: false }),
  );
  expect(read.mock.calls).toEqual([['/api/v1/shortvideos/users/fixture-user-id?limit=18']]);
  expect(html).toContain(t('reels.profileEmpty'));
  expect(html).not.toContain('/login');
});

it.each(['en', 'hi'] as const)(
  'continues an empty current profile reels page in %s without claiming no reels exist',
  async (locale) => {
    const { ProfileReels, read, t } = fixture(locale);
    read.mockResolvedValueOnce({ items: [], nextCursor: 'fixture-next' });
    const html = renderToStaticMarkup(
      await ProfileReels({
        userId: 'fixture-user-id',
        handle: 'fixture-creator',
        anonymous: false,
        cursor: 'fixture-older',
      }),
    );
    expect(read.mock.calls).toEqual([
      ['/api/v1/shortvideos/users/fixture-user-id?limit=18&cursor=fixture-older'],
    ]);
    expect(html).toContain('href="/u/fixture-creator?tab=reels&amp;cursor=fixture-next"');
    expect(html).toContain(t('reels.showMore'));
    expect(html).not.toContain(t('reels.profileEmpty'));
    expect(html).not.toContain('/p/');
  },
);
