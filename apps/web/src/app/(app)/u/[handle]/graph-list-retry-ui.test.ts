import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as react from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
const mod = {} as typeof import('./GraphListRows');
const source = ts.transpileModule(
  readFileSync(new URL('./GraphListRows.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const dependencies: Record<string, unknown> = {
  react,
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  '@/i18n/client': { useT: () => (key: string) => key },
  '../../PersonRow': {
    PersonRow: () => react.createElement('span', null, 'Known visible fixture row'),
  },
  './graph-list-actions': { loadGraphPage: vi.fn() },
  './GraphInlineFollow': { GraphInlineFollow: () => null },
};
(
  compileFunction(source, ['exports', 'require']) as (
    out: typeof mod,
    req: (name: string) => unknown,
  ) => void
)(mod, (name) => {
  if (!(name in dependencies)) throw Error('Unexpected graph list dependency');
  return dependencies[name];
});
const account = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const since = '2026-12-28T00:00:00.123456Z';
it('retains the known row, reports the continuation failure and offers the existing retry control', () => {
  const html = renderToStaticMarkup(
    react.createElement(mod.GraphListRows, {
      list: 'followers',
      userId: account,
      initialRows: [{ userId, since }],
      initialNext: { before: since, beforeId: userId },
      initialProbeUnavailable: true,
      sinceLabel: 'since',
    }),
  );
  expect(html).toContain('Known visible fixture row');
  expect(html).toContain('role="alert"');
  expect(html).toContain('graphList.loadMoreFailed');
  expect(html).toContain('graphList.loadMore</button>');
  expect(html).not.toContain('graphList.end');
});
