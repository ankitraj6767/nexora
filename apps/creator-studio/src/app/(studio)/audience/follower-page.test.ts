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
async function render(raw: unknown) {
  const api = vi.fn((path: string, _options: unknown) => {
    if (path === '/api/v1/users/me') return Promise.resolve({ followerCount: 3 });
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
      apiOrForbidden: vi.fn().mockResolvedValue({ items: [] }),
      ApiError,
      redirectUnauthenticated: () => {
        throw Error('AUTH');
      },
    },
    '@/lib/format': format,
    '@/lib/audience-summary': summary,
    './follower-receipt': receipts,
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
  return { api, html: renderToStaticMarkup(await out.default()) };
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
