import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { ApiError } from '@/lib/api';
import * as receipt from '@/lib/creator-insight-receipt';
const owner = '11111111-1111-4111-8111-111111111111';
const currentViewer = { kind: 'signed-in', me: { userId: owner, isSelf: true, handle: 'fixture' } };
const followersPath = '/api/v1/creators/me/followers/series?days=';
const engagementPath = '/api/v1/creators/me/engagement/series?days=';
const readOptions = { expectedStatus: 200, noRetry: true, rejectRedirect: true, cache: 'no-store' };
const windows = receipt.INSIGHT_WINDOWS;
const day = 86400000;
function dates(window: number) {
  const end = Date.parse('2026-12-31T00:00:00Z');
  return Array.from({ length: window }, (_, i) =>
    new Date(end - (window - 1 - i) * day).toISOString().slice(0, 10),
  );
}
function follower(window: number) {
  const points = dates(window),
    last = points.at(-1) ?? '';
  return {
    from: points[0],
    to: last,
    followers: 137,
    days: points.map((date) =>
      date === last
        ? { date, gained: 5, lost: 2, net: 3, total: 137 }
        : { date, gained: 0, lost: 0, net: 0, total: 134 },
    ),
  };
}
function engagement(window: number, posts = 5) {
  const points = dates(window),
    last = points.at(-1) ?? '';
  const totals = { reactions: 16, comments: 8, shares: 4, impressions: 777 };
  return {
    from: points[0],
    to: last,
    postsCovered: posts,
    postsTruncated: posts === 500,
    totals,
    days: points.map((date) => ({
      date,
      ...(date === last ? totals : { reactions: 0, comments: 0, shares: 0, impressions: 0 }),
    })),
  };
}
const code = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
type Module = typeof import('./page');
function fixture({
  raw,
  viewer = currentViewer,
  locale = 'en',
  followers,
  engagementReceipt,
  followersStatus,
  engagementStatus,
  viewerFailure = false,
}: {
  raw?: string | string[];
  viewer?: unknown;
  locale?: 'en' | 'hi';
  followers?: unknown;
  engagementReceipt?: unknown;
  followersStatus?: number;
  engagementStatus?: number;
  viewerFailure?: boolean;
} = {}) {
  const t = createTranslator(locale, locale === 'en' ? en : hi);
  const selected = receipt.selectedInsightWindow(raw) ?? 30;
  const read = vi.fn((path: string, _options?: unknown): Promise<unknown> => {
    if (path === followersPath + selected)
      return followersStatus
        ? Promise.reject(new ApiError(followersStatus, undefined, 'Synthetic follower failure'))
        : Promise.resolve(followers ?? follower(selected));
    if (path === engagementPath + selected)
      return engagementStatus
        ? Promise.reject(new ApiError(engagementStatus, undefined, 'Synthetic engagement failure'))
        : Promise.resolve(engagementReceipt ?? engagement(selected));
    return Promise.reject(Error('Unexpected synthetic read ' + path));
  });
  const getViewer = vi.fn(() =>
    viewerFailure
      ? Promise.reject(Error('Synthetic current owner unavailable'))
      : Promise.resolve(viewer),
  );
  const modules: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/api': { api: read, ApiError },
    '@/lib/viewer': { getViewer },
    '@/i18n/server': {
      getT: () => Promise.resolve(t),
      getFormatLocale: () => Promise.resolve(locale === 'en' ? 'en-IN' : 'hi-IN'),
    },
    '@/lib/seo': { NOINDEX: { index: false, follow: false } },
    '@/lib/creator-insight-receipt': receipt,
  };
  const actual = {} as Module;
  const load = compileFunction(code, ['exports', 'require']) as (
    exports: Module,
    find: (name: string) => unknown,
  ) => void;
  load(actual, (path) => {
    if (!(path in modules)) throw Error('Unexpected synthetic module ' + path);
    return modules[path];
  });
  return {
    read,
    t,
    getViewer,
    metadata: actual.generateMetadata,
    async render() {
      return renderToStaticMarkup(
        await actual.default({ searchParams: Promise.resolve({ days: raw }) }),
      );
    },
  };
}
it.each([undefined, ...windows.map(String)])(
  'explicit current own window %j reads each exact native own series once, no other ID or inferred permission',
  async (raw) => {
    const f = fixture({ raw });
    const html = await f.render();
    const selected = receipt.selectedInsightWindow(raw) ?? 30;
    expect(f.getViewer).toHaveBeenCalledOnce();
    expect(f.read.mock.calls).toEqual([
      [followersPath + selected, readOptions],
      [engagementPath + selected, readOptions],
    ]);
    expect(html).toContain('href="/u/fixture"');
    expect(html).toContain(`href="/profile/insights?days=${selected}" aria-current="page"`);
    expect(html).toContain('137');
    expect(html).toContain('777');
    expect(html).toContain(f.t('profile.insights.coverage', { count: 5 }));
    expect(html).toContain(f.t('profile.insights.impressionsNote'));
    expect(html).not.toContain(f.t('profile.insights.unavailable'));
    expect(html).not.toContain(owner);
    expect(await f.metadata()).toEqual({
      title: f.t('profile.insights.title'),
      robots: { index: false, follow: false },
    });
  },
);
it.each([{ raw: ['7', '30'] }, { raw: '31' }, { raw: ' 7' }, { raw: '' }])(
  'invalid date selection %j makes no series read and preserves available explicit choices',
  async ({ raw }) => {
    const f = fixture({ raw, locale: 'hi' });
    const html = await f.render();
    expect(f.read).not.toHaveBeenCalled();
    expect(html).toContain(f.t('profile.insights.invalidWindow'));
    expect(html).not.toContain('aria-current="page"');
    for (const d of windows) expect(html).toContain(`href="/profile/insights?days=${d}"`);
  },
);
it.each([
  { viewer: { kind: 'anonymous' } },
  { viewer: { kind: 'expired' } },
  { viewer: { kind: 'signed-in', me: { userId: owner, isSelf: false } } },
  { viewer: { kind: 'signed-in', me: { userId: 'bad', isSelf: true } } },
  { viewerFailure: true },
])('unconfirmed current owner %j makes no insight calls or count rows', async (params) => {
  const f = fixture(params);
  const html = await f.render();
  expect(f.read).not.toHaveBeenCalled();
  expect(html).toContain(f.t('profile.insights.ownerUnavailable'));
  expect(html).not.toContain('<table');
  expect(html).not.toContain('<dl');
});
it('native 403 for follower series is distinct from known independent engagement, no zeros invented', async () => {
  const f = fixture({ raw: '7', followersStatus: 403 });
  const html = await f.render();
  expect(html).toContain(f.t('profile.insights.denied'));
  expect(html).not.toContain(f.t('profile.insights.followersNow'));
  expect(html).toContain('777');
  expect(html).not.toContain(f.t('profile.insights.unavailable'));
  expect(f.read).toHaveBeenCalledTimes(2);
});
it.each([429, 503])(
  'native transient engagement %i retains follower result and same window retry',
  async (engagementStatus) => {
    const f = fixture({ raw: '90', engagementStatus });
    const html = await f.render();
    expect(html).toContain(f.t('profile.insights.unavailable'));
    expect(html).toContain('137');
    expect(html).not.toContain('777');
    expect(html).toContain(
      `<a href="/profile/insights?days=90" class="nx-btn-secondary">${f.t('common.retry')}</a>`,
    );
    expect(f.read).toHaveBeenCalledTimes(2);
  },
);
it('known unavailable earlier totals remain unknown and truncated post coverage labelled separately from impressions', async () => {
  const f0 = follower(7),
    last = f0.days.at(-1);
  if (!last) throw Error('Fixture days');
  const f = fixture({
    raw: '7',
    followers: {
      ...f0,
      followers: 2,
      days: f0.days.map((row, i) =>
        i === 6 ? { ...row, gained: 5, lost: 0, net: 5, total: 2 } : { ...row, total: null },
      ),
    },
    engagementReceipt: engagement(7, 500),
  });
  const html = await f.render();
  expect(html.match(new RegExp(f.t('profile.insights.historyUnavailable'), 'g'))).toHaveLength(6);
  expect(html).toContain(f.t('profile.insights.coverage', { count: 500 }));
  expect(html).toContain(f.t('profile.insights.truncated'));
  expect(html).toContain(f.t('profile.insights.impressionsNote'));
  expect(html).not.toContain(f.t('profile.insights.unavailable'));
});
it.each([
  { followers: { ...follower(7), days: follower(7).days.slice(1) } },
  { followers: { ...follower(7), followers: 138 } },
  { followers: { ...follower(7), days: follower(7).days.map((row) => ({ ...row, net: 100 })) } },
  { followers: { ...follower(7), from: '2026-02-31' } },
])(
  'malformed follower receipt %j renders no partial count while independent engagement remains',
  async ({ followers }) => {
    const f = fixture({ raw: '7', followers });
    const html = await f.render();
    expect(html).toContain(f.t('profile.insights.unavailable'));
    expect(html).not.toContain(f.t('profile.insights.followersNow'));
    expect(html).toContain('777');
  },
);
it.each(
  [
    { ...engagement(7), postsCovered: 501 },
    { ...engagement(7), postsTruncated: true },
    { ...engagement(7), totals: { ...engagement(7).totals, impressions: 999 } },
    { ...engagement(7), days: engagement(7).days.slice(1) },
    { ...engagement(7), days: engagement(7).days.map((d) => ({ ...d, comments: -1 })) },
  ].map((engagementReceipt) => ({ engagementReceipt })),
)(
  'malformed engagement receipt %j never paints partial values/coverage',
  async ({ engagementReceipt }) => {
    const f = fixture({ raw: '7', engagementReceipt });
    const html = await f.render();
    expect(html).toContain(f.t('profile.insights.unavailable'));
    expect(html).toContain('137');
    expect(html).not.toContain('777');
    expect(html).not.toContain('<dl');
  },
);
