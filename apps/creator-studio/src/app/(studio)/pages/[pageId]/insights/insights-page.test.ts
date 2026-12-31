import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import {
  checkedPageInsights,
  validPageIdentity,
  PAGE_INSIGHTS_WINDOWS,
  selectedPageInsightsWindow,
} from './insights-receipt';
type Page = typeof import('./page').default;
const pageId = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const day = 86_400_000;
const from = '2026-12-01T00:00:00Z',
  to = '2026-12-31T00:00:00Z';
const series = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(Date.parse(from) + i * day).toISOString().slice(0, 10),
  gained: i === 5 ? 3 : 0,
}));
const valid = {
  pageId,
  from,
  to,
  series,
  netGrowthOnly: true,
  followerCount: 4,
  followersGained: 3,
};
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
  dep: (n: string) => unknown,
) => void;
async function render(raw: unknown, days?: string | string[]) {
  const api =
    raw instanceof Error ? vi.fn().mockRejectedValue(raw) : vi.fn().mockResolvedValue(raw);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ children, href }: { children: ReactNode; href: string }) =>
        createElement('a', { href }, children),
    },
    'next/navigation': {
      notFound: () => {
        throw Error('NOT_FOUND');
      },
    },
    '@/lib/api': {
      api,
      ApiError,
      redirectUnauthenticated: () => {
        throw Error('AUTH');
      },
    },
    './insights-receipt': {
      checkedPageInsights,
      validPageIdentity,
      PAGE_INSIGHTS_WINDOWS,
      selectedPageInsightsWindow,
    },
    '@/components/DailyBars': {
      DailyBars: ({ label }: { label: string }) => createElement('p', null, label),
    },
    '@/components/ui': {
      PageHeader: ({ title }: { title: string }) => createElement('h1', null, title),
      StatTile: ({ value, label, hint }: { value: unknown; label: string; hint?: string }) =>
        createElement('p', null, `${label}: ${String(value)} ${hint ?? ''}`),
      AccessNotice: ({ what }: { what: string }) =>
        createElement('p', null, `Access denied: ${what}`),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
    },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    api,
    html: renderToStaticMarkup(
      await out.default({
        params: Promise.resolve({ pageId }),
        searchParams: Promise.resolve({ days }),
      }),
    ),
  };
}
it('actual UTC30-day gross series and exact page id produce verified counts and no net claim', async () => {
  expect(checkedPageInsights(valid, pageId)).toEqual(valid);
  const { api, html } = await render(valid);
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/pages/${pageId}/insights?days=30`, {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(html).toContain('Total followers: 4');
  expect(html).toContain('New followers: 3');
  expect(html).toContain('Measurement: Gross');
  expect(html).toContain('unfollows are not counted');
  expect(html).toContain('gross additions');
});
it('valid authoritative complete zero series renders genuine empty without invented gains', async () => {
  const zero = {
    ...valid,
    series: series.map((point) => ({ ...point, gained: 0 })),
    followersGained: 0,
  };
  expect((await render(zero)).html).toContain('No new followers recorded in this window yet.');
});
it.each([
  null,
  { ...valid, pageId: other },
  { ...valid, series: [] },
  { ...valid, netGrowthOnly: false },
  { ...valid, to: '2026-12-30T00:00:00Z' },
  { ...valid, from: '2026-12-01T01:00:00Z' },
  { ...valid, followersGained: 4 },
  { ...valid, followerCount: -1 },
  { ...valid, series: [...series].reverse() },
  { ...valid, series: series.map((p, i) => (i === 2 ? { ...p, date: '2026-12-03x' } : p)) },
  { ...valid, series: series.map((p, i) => (i === 5 ? { ...p, gained: -1 } : p)) },
])(
  'invalid identity/window/measurement/count receipt fails unavailable, not fake empty %j',
  async (raw) => {
    const { html } = await render(raw);
    expect(html).toContain('follower insights could not be confirmed');
    expect(html).not.toContain('Total followers:');
    expect(html).not.toContain('No new followers recorded');
    expect(html).not.toContain('Access denied:');
  },
);
it('native permission refusal distinct, native404 remains not-found', async () => {
  const { html } = await render(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
  );
  expect(html).toContain('Access denied:');
  expect(html).not.toContain('No new followers');
  await expect(
    render(new ApiError(404, { error: { code: 'PAGE_NOT_FOUND', message: 'Missing' } }, '')),
  ).rejects.toThrow('NOT_FOUND');
});

it.each([7, 90] as const)(
  'requests and validates selected native %i-day period, preserving page identity and UTC gross counts',
  async (days) => {
    const points = Array.from({ length: days }, (_, i) => ({
      date: new Date(Date.parse(to) - (days - i) * day).toISOString().slice(0, 10),
      gained: i === 0 ? 3 : 0,
    }));
    const native = { ...valid, from: `${points[0]?.date}T00:00:00Z`, series: points };
    const result = await render(native, String(days));
    expect(result.api).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/pages/${pageId}/insights?days=${days}`,
      { expectedStatus: 200, cache: 'no-store' },
    );
    expect(result.html).toContain(`value="${days}" selected=""`);
    expect(result.html).toContain(`New followers per day, last ${days} days (gross additions)`);
    expect(result.html).toContain(`action="/pages/${pageId}/insights"`);
    expect(result.html).toContain('New followers: 3');
    const stale = await render(valid, String(days));
    expect(stale.html).toContain('follower insights could not be confirmed');
    expect(stale.html).toContain(`/pages/${pageId}/insights?days=${days}`);
    expect(stale.html).not.toContain('Total followers:');
  },
);
it.each(['0', '31', '', ['7', '90']])(
  'invalid period does not query different native range: %j',
  async (days) => {
    const result = await render(valid, days);
    expect(result.api).not.toHaveBeenCalled();
    expect(result.html).toContain('Choose a supported follower growth period.');
    expect(result.html).toContain('Return to last 30 days');
    expect(result.html).toContain(`/pages/${pageId}/insights`);
    expect(result.html).not.toContain('Total followers:');
  },
);
