import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import { checkedExperimentFilter } from './experiment-read';
import type { FeedExperimentOverview } from '@/lib/types';
const flagKey = 'feed.personalised-ranking';
const config = {
  enabled: true,
  windowDays: 3,
  minImpressions: 5000,
  maxRelativeIncrease: 0.2,
  minNegativeEvents: 20,
};
const data: FeedExperimentOverview = {
  flagKey,
  experimentEnabled: true,
  flagEnabled: true,
  rolloutPercent: 20,
  guardrailConfig: config,
  guardrail: {
    flagKey,
    state: 'TRIPPED',
    armedFrom: '2026-12-25',
    lastEvaluatedAt: '2026-12-26T00:00:00Z',
    lastOutcome: 'FLAG_OFF',
    controlImpressions: 0,
    controlNegative: 1,
    treatmentImpressions: 100,
    treatmentNegative: 0,
    controlRate: 0,
    treatmentRate: 0,
    trippedAt: '2026-12-25T00:00:00Z',
    detail: 'Synthetic retained comparison',
  },
  days: [],
  nextCursor: '2026-12-21',
};
async function render(raw: Record<string, string | string[] | undefined>, result: unknown) {
  const readExperiment = vi.fn().mockResolvedValue(result);
  const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/format': format,
    './experiment-read': { checkedExperimentFilter, readExperiment },
    '../Panel': {
      Panel: ({
        title,
        description,
        action,
        children,
      }: {
        title: string;
        description?: string;
        action?: ReactNode;
        children: ReactNode;
      }) =>
        createElement(
          'section',
          null,
          createElement('h2', null, title),
          description,
          action,
          children,
        ),
      CursorPager: ({ nextCursor }: { nextCursor: string | null }) =>
        createElement('p', null, nextCursor),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      ReadFailure: ({ result }: { result: { status: string } }) =>
        createElement('p', { role: 'alert' }, result.status),
      Stat: ({ label, value, hint }: { label: string; value: string; hint?: string }) =>
        createElement('p', null, label, ': ', value, ' ', hint),
    },
  };
  const out = {} as { default: typeof import('./page').default };
  (
    compileFunction(source, ['exports', 'require']) as (
      out: object,
      dep: (name: string) => unknown,
    ) => void
  )(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    html: renderToStaticMarkup(await out.default({ searchParams: Promise.resolve(raw) })),
    readExperiment,
  };
}
it('native guardrail zero-denominator never rendered 0%; real zero numerator with impressions retains 0%', async () => {
  const { html, readExperiment } = await render(
    { days: '7', before: '2026-12-28' },
    { status: 'ok', data },
  );
  expect(readExperiment).toHaveBeenCalledExactlyOnceWith({ days: 7, before: '2026-12-28' });
  expect(html).toContain('no impressions (1 / 0)');
  expect(html).toContain('0% (0 / 100)');
  expect(html).toContain('retained from an earlier evaluation');
  expect(html).toContain('The current flag is on');
  expect(html).toContain('Configured treatment rollout, not a measured audience share');
  expect(html).toContain('No days recorded in this window');
  expect(html).toContain('2026-12-21');
});
it('malformed filters render explicit recovery without any native read; denied does not invent empty metrics', async () => {
  const bad = await render({ days: ['7', '90'] }, { status: 'ok', data });
  expect(bad.readExperiment).not.toHaveBeenCalled();
  expect(bad.html).toContain('Choose a valid UTC date');
  expect(bad.html).not.toContain('Guardrail');
  const denied = await render({ days: '7' }, { status: 'forbidden' });
  expect(denied.html).toContain('forbidden');
  expect(denied.html).not.toContain('No days recorded');
});
