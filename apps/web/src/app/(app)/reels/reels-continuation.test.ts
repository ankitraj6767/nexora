import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Children, isValidElement, type ReactNode, type ReactElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

type Page = typeof import('./page').default;
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
function nodes(value: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (!isValidElement<Record<string, unknown>>(value)) return [];
  return [value, ...Children.toArray(value.props.children as ReactNode).flatMap(nodes)];
}

function fixture(result: unknown) {
  const read = vi.fn((url: string) =>
    url.startsWith('/api/v1/shortvideos/feed?')
      ? Promise.resolve(result)
      : Promise.resolve({ userId: 'fixture-user' }),
  );
  const dep: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: () => null },
    '@/lib/api': { api: read, ApiError: Error },
    './ReelCard': { ReelCard: () => null },
    '@/lib/capabilities': { videoUploadAvailable: () => Promise.resolve(false) },
    '@nexora/design-tokens': { brand: { name: 'Fixture' } },
    '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
    '@/lib/meta': {
      getCommentEditWindow: () => Promise.resolve(0),
      getCommentGifConfig: () => Promise.resolve(null),
    },
    '../report-actions': { reportReasons: () => Promise.resolve([]) },
  };
  const mod = {} as { default: Page };
  (
    compileFunction(source, ['exports', 'require']) as (
      m: typeof mod,
      r: (path: string) => unknown,
    ) => void
  )(mod, (path) => {
    if (!(path in dep)) throw Error('Unexpected route fixture dependency ' + path);
    return dep[path];
  });
  return { page: mod.default, read };
}
it('global Reels keeps exact empty current continuation and avoids terminal copy', async () => {
  const f = fixture({ items: [], nextCursor: 'fixture-next' });
  const all = nodes(await f.page({ searchParams: Promise.resolve({ cursor: 'fixture-current' }) }));
  expect(f.read.mock.calls[0]).toEqual([
    '/api/v1/shortvideos/feed?limit=12&cursor=fixture-current',
  ]);
  expect(
    all.filter(
      (n) => n.props.href === '/reels?cursor=fixture-next' && n.props.children === 'reels.showMore',
    ),
  ).toHaveLength(1);
  expect(all.some((n) => n.props.children === 'reels.noneYet')).toBe(false);
});
it('global Reels retains genuine terminal empty state and no next link', async () => {
  const f = fixture({ items: [], nextCursor: null });
  const all = nodes(await f.page({ searchParams: Promise.resolve({}) }));
  expect(all.some((n) => n.props.children === 'reels.noneYet')).toBe(true);
  expect(all.some((n) => n.props.children === 'reels.showMore')).toBe(false);
});
it('global Reels retains a visible row and continuation', async () => {
  const f = fixture({ items: [{ id: 'fixture-reel' }], nextCursor: 'fixture-next' });
  const all = nodes(await f.page({ searchParams: Promise.resolve({}) }));
  expect(
    all.filter((n) => (n.props.video as { id?: string } | undefined)?.id === 'fixture-reel'),
  ).toHaveLength(1);
  expect(all.filter((n) => n.props.href === '/reels?cursor=fixture-next')).toHaveLength(1);
});
