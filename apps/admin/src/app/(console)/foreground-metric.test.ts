import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import type { Aggregate } from '@/lib/metrics';
import type { DashboardSeries } from '@/lib/types';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Page = typeof import('./page').default;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { default: Page },
  require: (name: string) => unknown,
) => void;
async function render(foreground: Aggregate<DashboardSeries>) {
  const readDashboardSeries = vi.fn((key: string) =>
    Promise.resolve(key === 'time_spent_minutes_per_actor' ? foreground : { status: 'forbidden' }),
  );
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/api': { apiOrForbidden: vi.fn().mockResolvedValue(null) },
    '@/lib/read': { read: vi.fn().mockResolvedValue({ status: 'forbidden' }) },
    '@/lib/format': format,
    '@/lib/metrics': {
      readDashboardSeries,
      readMetric: vi.fn().mockResolvedValue({ status: 'forbidden' }),
      readCohorts: vi.fn().mockResolvedValue({ status: 'forbidden' }),
      trailingWindow: () => ({ from: '2026-12-01', to: '2026-12-30' }),
    },
    './Panel': {
      Panel: ({
        title,
        description,
        children,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
      }) => createElement('section', null, createElement('h2', null, title), description, children),
      NoAccess: () => createElement('p', null, 'Denied fixture'),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      ErrorState: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      ReadFailure: () => createElement('p', null, 'Denied fixture'),
      Stat: () => null,
    },
    './SeriesChart': {
      SeriesChart: ({
        label,
        unit,
        points,
      }: {
        label: string;
        unit: string;
        points: { value: number; sampleSize?: number }[];
      }) => createElement('p', { 'data-chart': label }, unit, ': ', JSON.stringify(points)),
    },
  };
  const out = {} as { default: Page };
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return { readDashboardSeries, html: renderToStaticMarkup(await out.default()) };
}
it('actual time metric key unchanged, chart denominator and measured sample truthful', async () => {
  const actual: DashboardSeries = {
    metric: 'time_spent_minutes_per_actor',
    source: 'analytics_daily_metric',
    from: '2026-11-27',
    to: '2026-12-26',
    points: [{ date: '2026-12-26', value: 8.5, sampleSize: 25 }],
    withheldDays: 0,
    caveats: [],
  };
  const { html, readDashboardSeries } = await render({
    status: 'ok',
    data: actual,
  });
  expect(readDashboardSeries).toHaveBeenCalledWith('time_spent_minutes_per_actor', 30);
  expect(html).toContain('data-chart="Reported foreground time"');
  expect(html).toContain('minutes per contributing account');
  expect(html).toContain('8.5');
  expect(html).toContain('consented, focused and visible web segments');
  expect(html).toContain('other clients, hidden time and missing end events are not measured');
  expect(html).toContain('Overlapping tabs or devices may count more than once');
  expect(html).toContain('This is not total time spent.');
  expect(html).not.toContain('data-chart="Time spent"');
});
it('insufficient/no valid sample retains actual suppression and no zero chart', async () => {
  const { html } = await render({ status: 'insufficient', message: 'Synthetic insufficient' });
  expect(html).toContain('Reported foreground time');
  expect(html).toContain(
    'No valid reporting sample is not a measured zero; insufficient data is withheld.',
  );
  expect(html).toContain('Not enough data to show safely');
  expect(html).not.toContain('data-chart="Reported foreground time"');
});
