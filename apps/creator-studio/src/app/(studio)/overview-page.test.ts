import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import * as formats from '@/lib/format';
import * as summary from '@/lib/audience-summary';
import * as receipts from './overview-receipt';
import * as engagementReceipt from '@/lib/engagement-receipt';
import { checkedPageInsights } from './pages/[pageId]/insights/insights-receipt';
type Page = typeof import('./page').default;
const userId = '00000000-0000-4000-8000-000000000001';
const a = '00000000-0000-4000-8000-000000000002',
  b = '00000000-0000-4000-8000-000000000003';
function insight(pageId: string, shift: number, gained: number) {
  const from = Date.UTC(2026, 11, 1) + shift * 86_400_000;
  return {
    pageId,
    from: new Date(from).toISOString(),
    to: new Date(from + 30 * 86_400_000).toISOString(),
    followerCount: 10,
    followersGained: gained,
    netGrowthOnly: true,
    series: Array.from({ length: 30 }, (_, i) => ({
      date: new Date(from + i * 86_400_000).toISOString().slice(0, 10),
      gained: i === 0 ? gained : 0,
    })),
  };
}
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { default: Page },
  dep: (name: string) => unknown,
) => void;
async function render(
  recent: unknown,
  pages: unknown = { items: [] },
  insights: Record<string, unknown> = {},
  engagement: unknown = { status: 'denied' },
  dashboards: Record<string, unknown> = {},
  days?: string | string[],
) {
  const readEngagement = vi.fn().mockResolvedValue(engagement);
  const api = vi.fn((path: string, _options: unknown) => {
    let result: unknown;
    if (path === '/api/v1/users/me')
      result = { userId, followerCount: 3, displayName: 'Synthetic creator' };
    else if (path === '/api/v1/posts/mine?limit=20') result = recent;
    else if (path.startsWith('/api/v1/pages/mine')) result = pages;
    else result = insights[path.split('/')[4] ?? ''];
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/api': {
      api,
      apiOrForbidden: vi.fn((path: string) =>
        Promise.resolve(dashboards[path.split('days=')[1] ?? ''] ?? null),
      ),
      ApiError,
      redirectUnauthenticated: () => {
        throw Error('AUTH');
      },
    },
    '@/lib/format': formats,
    '@/lib/audience-summary': summary,
    './overview-receipt': receipts,
    './pages/[pageId]/insights/insights-receipt': { checkedPageInsights },
    '@/components/EngagementPanel': {
      EngagementPanel: () => createElement('p', null, 'Verified daily engagement chart'),
    },
    '@/lib/engagement-receipt': { ...engagementReceipt, readEngagementSeries: readEngagement },
    '@/components/DailyBars': {
      DailyBars: ({ label, points }: { label: string; points: { value: number }[] }) =>
        createElement('p', null, `${label}; first count: ${points[0]?.value}`),
    },
    '@/components/ui': {
      PageHeader: ({ title }: { title: string }) => createElement('h1', null, title),
      StatTile: ({ value, label }: { value: string | number | null | undefined; label: string }) =>
        createElement('p', null, `${label}: ${value == null ? '—' : String(value)}`),
      VerifiedBadge: () => null,
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      AccessNotice: ({ what }: { what: string }) =>
        createElement('p', null, `Access denied: ${what}`),
    },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    api,
    readEngagement,
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve({ days }) })),
  };
}
it('genuine native200 empty own posts render zero; denied list never claims zero', async () => {
  const zero = await render([]);
  expect(zero.html).toContain('Posts counted: 0');
  expect(zero.html).toContain('Reactions: 0');
  expect(zero.api).toHaveBeenCalledWith('/api/v1/posts/mine?limit=20', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  const denied = await render(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
  );
  expect(denied.html).toContain('Access denied: recent post engagement');
  expect(denied.html).not.toContain('Posts counted: 0');
  const invalid = await render(null);
  expect(invalid.html).toContain('Your recent post engagement could not be confirmed.');
  expect(invalid.html).not.toContain('Posts counted: 0');
});
it('wrong page insight or mismatched UTC window excluded, exact coverage and latest aligned count', async () => {
  const pages = {
    items: [
      { id: a, followerCount: 4 },
      { id: b, followerCount: 6 },
    ],
  };
  const wrong = await render([], pages, { [a]: insight(b, 0, 100), [b]: insight(b, 0, 3) });
  expect(wrong.html).toContain('Covers 1 of 2 listed pages');
  expect(wrong.html).toContain('first count: 3');
  expect(wrong.html).not.toContain('first count: 103');
  const midnight = await render([], pages, { [a]: insight(a, 0, 100), [b]: insight(b, 1, 3) });
  expect(midnight.html).toContain('Covers 1 of 2 listed pages');
  expect(midnight.html).toContain('first count: 3');
  expect(midnight.api).toHaveBeenCalledWith(`/api/v1/pages/${a}/insights?days=30`, {
    expectedStatus: 200,
    cache: 'no-store',
  });
});
it('malformed duplicated managed page list issues no page insights, no false page count', async () => {
  const result = await render([], { items: [{ id: a }, { id: a }] });
  expect(result.html).toContain('The listed pages could not be confirmed.');
  expect(result.html).toContain('Pages listed: —');
  expect(result.api.mock.calls.some(([path]) => path.includes('/insights?'))).toBe(false);
});

it('overview preserves verified chart and distinguishes forbidden from unavailable engagement', async () => {
  const denied = await render([]);
  expect(denied.html).toContain('Daily engagement insights are not available to this account.');
  const unavailable = await render([], undefined, {}, { status: 'unavailable' });
  expect(unavailable.html).toContain('Daily engagement could not be confirmed right now.');
  expect(unavailable.html).not.toContain('Verified daily engagement chart');
  const ready = await render([], undefined, {}, { status: 'ready', series: { days: [] } });
  expect(ready.html).toContain('Verified daily engagement chart');
});

it('renders native interactions-per-impression above 100%, genuine zero and no impressions distinctly', async () => {
  const dashboard = (
    reactions: number,
    comments: number,
    shares: number,
    impressions: number,
    engagementRate?: number,
  ) => ({
    pages: [
      {
        pageId: a,
        slug: 'fixture',
        name: 'Fixture page',
        category: 'BUSINESS',
        state: 'PUBLISHED',
        verified: false,
        followerCount: 4,
        role: 'ADMIN',
        canPublish: true,
        performance: { posts: 1, reactions, comments, shares, impressions, engagementRate },
      },
    ],
    totals: { posts: 1, reactions, comments, shares, impressions, engagementRate },
  });
  const { html } = await render([], undefined, {}, undefined, {
    '7': dashboard(2, 1, 0, 2, 1.5),
    '30': dashboard(0, 0, 0, 1, 0),
    '90': dashboard(0, 0, 0, 0),
  });
  expect(html).toContain('Interactions per 100 impressions');
  expect(html).toContain('150.0%');
  expect(html).toContain('0.0%');
  expect(html).toContain('No impressions');
  expect(html).not.toContain('>100.0%<');
  expect(html).toContain('current totals, not interactions that happened only during the window');
  const malformed = await render([], undefined, {}, undefined, { '7': dashboard(2, 1, 0, 2, 1) });
  expect(malformed.html).toContain('Not available');
  expect(malformed.html).not.toContain('>100.0%<');
});

it.each(['7', '30', '90'])(
  'Overview selects exact %s day period and preserves chart',
  async (days) => {
    const result = await render([], { items: [] }, {}, { status: 'ready', series: {} }, {}, days);
    expect(result.readEngagement).toHaveBeenCalledExactlyOnceWith(Number(days));
    expect(result.html).toContain(
      '<option value="' + days + '" selected="">Last ' + days + ' days</option>',
    );
    expect(result.html).toContain('Daily engagement period (UTC)');
    expect(result.html).toContain('Verified daily engagement chart');
  },
);
it.each(['', '07', '31', ['7', '90']])(
  'invalid/duplicate period does not issue engagement read; recent panel remains',
  async (days) => {
    const result = await render([], { items: [] }, {}, { status: 'ready', series: {} }, {}, days);
    expect(result.readEngagement).not.toHaveBeenCalled();
    expect(result.html).toContain('Choose a supported daily engagement period.');
    expect(result.html).toContain('Return to last 30 days');
    expect(result.html).toContain('Posts counted: 0');
    expect(result.html).not.toContain('Verified daily engagement chart');
  },
);
it('absent selection uses default 30 while denied chart stays distinct', async () => {
  const result = await render([]);
  expect(result.readEngagement).toHaveBeenCalledExactlyOnceWith(30);
  expect(result.html).toContain('Daily engagement insights are not available to this account.');
  expect(result.html).not.toContain('Daily engagement period (UTC)');
});
