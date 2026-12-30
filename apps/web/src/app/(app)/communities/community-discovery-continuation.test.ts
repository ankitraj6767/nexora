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
    Promise.resolve(url.startsWith('/api/v1/communities?') ? result : { items: [] }),
  );
  const dep: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': { default: () => null },
    '@/lib/api': { api: read },
    '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
    './community-invite-count': { readCommunityInviteCount: () => Promise.resolve(null) },
    './CommunityInvitationLink': { CommunityInvitationLink: () => null },
    './CommunityCard': { CommunityCard: () => null },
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
it('community directory carries selected category and exact empty continuation, not terminal copy', async () => {
  const f = fixture({ items: [], nextCursor: 'fixture-next' });
  const all = nodes(
    await f.page({
      searchParams: Promise.resolve({ cursor: 'fixture-current', category: 'Science & art' }),
    }),
  );
  expect(f.read.mock.calls[0]).toEqual([
    '/api/v1/communities?limit=20&cursor=fixture-current&category=Science+%26+art',
  ]);
  expect(
    all.filter(
      (n) =>
        n.props.href === '/communities?cursor=fixture-next&category=Science%20%26%20art' &&
        n.props.children === 'communities.more',
    ),
  ).toHaveLength(1);
  for (const key of [
    'communities.noMore',
    'communities.endReached',
    'communities.none',
    'communities.beFirst',
  ])
    expect(all.some((n) => n.props.children === key)).toBe(false);
});
it('community directory retains actual terminal empty state', async () => {
  const f = fixture({ items: [], nextCursor: null });
  const all = nodes(await f.page({ searchParams: Promise.resolve({ cursor: 'fixture-current' }) }));
  expect(all.some((n) => n.props.children === 'communities.noMore')).toBe(true);
  expect(all.some((n) => n.props.children === 'communities.more')).toBe(false);
});
it('community directory preserves current item and category continuation', async () => {
  const f = fixture({ items: [{ id: 'fixture-community' }], nextCursor: 'fixture-next' });
  const all = nodes(await f.page({ searchParams: Promise.resolve({ category: 'Science' }) }));
  expect(
    all.filter(
      (n) => (n.props.community as { id?: string } | undefined)?.id === 'fixture-community',
    ),
  ).toHaveLength(1);
  expect(
    all.filter((n) => n.props.href === '/communities?cursor=fixture-next&category=Science'),
  ).toHaveLength(1);
});
