import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import * as format from '@/lib/format';
import * as summary from '@/lib/audience-summary';
import * as receipts from './follower-receipt';
type Page = typeof import('./page').default;
const from = '2026-12-01',
  to = '2026-12-30';
const valid = {
  from,
  to,
  followers: 3,
  days: Array.from({ length: 30 }, (_, i) => ({
    date: new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10),
    gained: 0,
    lost: 0,
    net: 0,
    total: 3,
  })),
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
  dep: (name: string) => unknown,
) => void;
const owner = '00000000-0000-4000-8000-000000000001';
async function render(
  raw: unknown,
  pageList: unknown = { status: 'ready', value: [] },
  own: unknown = { status: 'ready', value: { actor: owner, followers: 3 } },
  days?: string | string[],
) {
  const api = vi.fn((_path: string, _options: unknown) => {
    return raw instanceof Error ? Promise.reject(raw) : Promise.resolve(raw);
  });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/api': {
      api,
      ApiError,
      redirectUnauthenticated: () => {
        throw Error('AUTH');
      },
    },
    '@/lib/format': format,
    '@/lib/audience-summary': summary,
    './follower-receipt': receipts,
    '../pages/managed-pages-read': {
      readOwnScope: vi.fn().mockResolvedValue(own),
      readManagedPages: vi.fn().mockResolvedValue(pageList),
    },
    '@/components/DailyBars': {
      DailyBars: ({ label }: { label: string }) => createElement('p', null, label),
    },
    '@/components/ui': {
      PageHeader: ({ title }: { title: string }) => createElement('h1', null, title),
      StatTile: ({ value, label }: { value: unknown; label: string }) =>
        createElement('p', null, `${label}: ${String(value)}`),
      EmptyState: ({ title }: { title: string }) => createElement('p', null, title),
      PageStatePill: () => null,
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
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve({ days }) })),
  };
}
it('valid own native200 30-day series verifies real zero and retains independently loaded profile', async () => {
  const { api, html } = await render(valid);
  expect(api).toHaveBeenCalledWith('/api/v1/creators/me/followers/series?days=30', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(html).toContain('Followers now: 3');
  expect(html).toContain('Gained: 0');
  expect(html).toContain('Lost: 0');
  expect(html).toContain('Profile followers: 3');
});
it('malformed/contradictory native payload or transport loss renders unavailable, not false empty/denied', async () => {
  for (const raw of [null, { ...valid, days: [] }, new Error('offline')]) {
    const { html } = await render(raw);
    expect(html).toContain('Profile follower growth could not be confirmed right now.');
    expect(html).not.toContain('Gained: 0');
    expect(html).not.toContain('Access denied:');
    expect(html).toContain('Profile followers: 3');
  }
});
it('native permission denial remains distinct and historic reconstruction absence is explicit', async () => {
  const denied = await render(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
  );
  expect(denied.html).toContain('Access denied: profile follower growth');
  const missing = {
    ...valid,
    followers: 1,
    days: valid.days.map((day, i) => ({
      ...day,
      total: i === 29 ? 1 : undefined,
      ...(i === 29 ? { gained: 3, net: 3 } : {}),
    })),
  };
  const { html } = await render(missing);
  expect(html).toContain('no running total before');
  expect(html).toContain('Followers now: 1');
  expect(html).not.toContain('could not be confirmed');
});

it('unconfirmed current actor does not read series and page sums unavailable rather than zero', async () => {
  const { api, html } = await render(
    valid,
    { status: 'ready', value: [] },
    { status: 'unavailable' },
  );
  expect(api).not.toHaveBeenCalled();
  expect(html).toContain('Profile followers: null');
  expect(html).toContain('Listed page followers: null');
  expect(html).toContain('Pages listed: null');
  expect(html).toContain('Your managed pages and their followers could not be confirmed.');
  expect(html).not.toContain('No pages yet');
});
it('native ready page exact counts aggregate, denied and unavailable do not render empty', async () => {
  const id = '00000000-0000-4000-8000-000000000002';
  const { html } = await render(valid, {
    status: 'ready',
    value: [
      {
        id,
        name: 'Synthetic page',
        slug: 'synthetic',
        state: 'PUBLISHED',
        verified: false,
        followerCount: 7,
        viewerRole: 'ADMIN',
        createdAt: '2026-12-26T00:00:00Z',
      },
    ],
  });
  expect(html).toContain('Listed page followers: 7');
  expect(html).toContain('Follower relationships: 10');
  expect(html).toContain('Pages listed: 1');
  expect(html).toContain('/pages/' + id + '/insights');
  for (const state of ['denied', 'unavailable']) {
    const result = await render(valid, { status: state });
    expect(result.html).toContain('Listed page followers: null');
    expect(result.html).not.toContain('No pages yet');
    expect(result.html).toContain(
      state === 'denied'
        ? 'Access denied: your pages and their followers'
        : 'Your managed pages and their followers could not be confirmed.',
    );
  }
});

it.each([7, 90] as const)(
  'reads exact selected %i-day period and keeps other totals independent',
  async (period) => {
    const end = Date.parse(valid.to);
    const points = Array.from({ length: period }, (_, i) => ({
      ...valid.days[0],
      date: new Date(end - (period - 1 - i) * 86_400_000).toISOString().slice(0, 10),
    }));
    const series = { ...valid, from: points[0]?.date, days: points };
    const result = await render(series, undefined, undefined, String(period));
    expect(result.api).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/creators/me/followers/series?days=${period}`,
      {
        expectedStatus: 200,
        cache: 'no-store',
      },
    );
    expect(result.html).toContain(`value="${period}" selected=""`);
    expect(result.html).toContain('Followers now: 3');
    expect(result.html).toContain('Profile followers: 3');
    expect(result.html).toContain('by UTC day');
    const stale = await render(valid, undefined, undefined, String(period));
    expect(stale.html).toContain('Profile follower growth could not be confirmed right now.');
    expect(stale.html).not.toContain('Gained: 0');
  },
);
it.each(['0', '31', '', ['7', '90']])(
  'invalid period never requests growth or hides independently confirmed figures: %j',
  async (days) => {
    const result = await render(valid, undefined, undefined, days);
    expect(result.api).not.toHaveBeenCalled();
    expect(result.html).toContain('Choose a supported follower growth period.');
    expect(result.html).toContain('Return to last 30 days');
    expect(result.html).toContain('Profile followers: 3');
    expect(result.html).not.toContain('Gained: 0');
  },
);

it('renders the exact UTC dates in the reported range and day table', async () => {
  const expected = (day: string) =>
    new Intl.DateTimeFormat(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(day));
  const { html } = await render(valid);
  expect(html).toContain(`${expected(valid.from)} to ${expected(valid.to)}, by UTC day`);
  expect(html).toContain(`<td>${expected(valid.from)}</td>`);
  expect(html).toContain(`<td>${expected(valid.to)}</td>`);
});
