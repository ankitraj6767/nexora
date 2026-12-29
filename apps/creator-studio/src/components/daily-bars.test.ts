import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import * as format from '@/lib/format';
import * as series from '@/lib/series';
type Chart = typeof import('./DailyBars').DailyBars;
const source = ts.transpileModule(
  readFileSync(new URL('./DailyBars.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'DailyBars.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { DailyBars: Chart },
  dependency: (name: string) => unknown,
) => void;
it('chart endpoints, tooltips and accessible table retain the same UTC calendar days and counts', () => {
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': format,
    '@/lib/series': series,
  };
  const out = {} as { DailyBars: Chart };
  load(out, (name) => {
    if (!(name in dependencies)) throw Error(name);
    return dependencies[name];
  });
  const points = [
    { date: '2026-12-01', value: 2 },
    { date: '2026-12-02', value: 3 },
  ];
  const html = renderToStaticMarkup(out.DailyBars({ label: 'Followers', points }));
  expect(html).toContain('Followers, by day (UTC)');
  for (const point of points) {
    const date = new Intl.DateTimeFormat(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(point.date));
    expect(html).toContain(`<title>${date}: ${point.value}</title>`);
    expect(html).toContain(`<span>${date}</span>`);
    expect(html).toContain(`<td>${date}</td><td>${point.value}</td>`);
  }
});
