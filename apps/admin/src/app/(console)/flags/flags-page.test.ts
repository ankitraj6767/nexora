import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as rules from './rules';
async function render(flags: unknown, stale: unknown, byFlag: Map<string, unknown>) {
  const readRulesByFlag = vi.fn().mockResolvedValue(byFlag);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/format': format,
    './rules': rules,
    './flags-read': {
      readFlags: vi.fn().mockResolvedValue(flags),
      readStaleFlags: vi.fn().mockResolvedValue(stale),
      readRulesByFlag,
    },
    './RolloutEditor': {
      RolloutEditor: () => createElement('div', null, 'Synthetic rollout editor'),
    },
    './RulesEditor': { RulesEditor: () => createElement('div', null, 'Synthetic rules editor') },
    '../Panel': {
      Panel: ({ title, children }: { title: string; children: ReactNode }) =>
        createElement('section', null, createElement('h2', null, title), children),
      ReadFailure: ({ result }: { result: { status: string } }) =>
        createElement('p', { role: 'alert' }, result.status),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
    },
  };
  const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const output = {} as { default: typeof import('./page').default };
  (
    compileFunction(source, ['exports', 'require']) as (
      out: object,
      requires: (name: string) => unknown,
    ) => void
  )(output, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return { html: renderToStaticMarkup(await output.default()), readRulesByFlag };
}
const flag = {
  key: 'synthetic.release',
  type: 'RELEASE',
  enabled: false,
  rolloutPercent: 0,
  killSwitch: false,
  ruleCount: 0,
  fullyRolledOut: false,
};
it('unconfirmed catalogue mounts no editor or dependent rules reads', async () => {
  const r = await render({ status: 'error' }, { status: 'ok', data: [] }, new Map());
  expect(r.html).not.toContain('Synthetic rollout editor');
  expect(r.html).not.toContain('No flags are defined');
  expect(r.html).toContain('No stale flags');
  expect(r.readRulesByFlag).not.toHaveBeenCalled();
});
it('unavailable rules are not interpreted as empty safe editor', async () => {
  const r = await render(
    { status: 'ok', data: [flag] },
    { status: 'forbidden' },
    new Map([[flag.key, { status: 'error' }]]),
  );
  expect(r.html).toContain('Synthetic rollout editor');
  expect(r.html).not.toContain('Synthetic rules editor');
  expect(r.html).toContain('forbidden');
});
it('valid zero rules mounts exact editor', async () => {
  const r = await render(
    { status: 'ok', data: [flag] },
    { status: 'ok', data: [] },
    new Map([
      [flag.key, { status: 'ok', data: { flagKey: flag.key, evaluable: true, rules: [] } }],
    ]),
  );
  expect(r.html).toContain('Synthetic rules editor');
});
