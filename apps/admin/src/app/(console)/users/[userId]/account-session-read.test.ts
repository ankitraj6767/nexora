import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { isValidElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { expect, it } from 'vitest';
import type { AdminSession } from '@/lib/types';
import type { AccountSessionSnapshot } from './AccountSessionRead';
type Component = typeof import('./AccountSessionRead').AccountSessionRead;
type Value = {
  snapshot: AccountSessionSnapshot | null;
  publish: (s: AccountSessionSnapshot) => void;
};
const userId = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const session: AdminSession = {
  sessionId: other,
  createdAt: '2026-12-25T00:00:00Z',
  lastSeenAt: '2026-12-25T00:00:01Z',
  authMethods: ['pwd'],
};
const source = ts.transpileModule(
  readFileSync(new URL('./AccountSessionRead.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'AccountSessionRead.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { AccountSessionRead: Component },
  dep: (name: string) => unknown,
) => void;
function fixture() {
  let state: unknown = null;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: {
      createContext: () => ({ Provider: 'fixture-provider' }),
      useState: () => [
        state,
        (v: unknown) => {
          state = v;
        },
      ],
    },
  };
  const exports = {} as { AccountSessionRead: Component };
  load(exports, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return (serverSessions: AdminSession[], target = userId) => {
    const node = exports.AccountSessionRead({ userId: target, serverSessions, children: null });
    if (!isValidElement<{ value: Value }>(node)) throw Error('Provider absent');
    return node.props.value;
  };
}
it('scopes independent read to exact account, preserves it through stale or caught-up server render', () => {
  const render = fixture();
  render([session]).publish({ userId: other, value: [] });
  expect(render([session]).snapshot).toBeNull();
  render([session]).publish({ userId, value: [] });
  expect(render([{ ...session }]).snapshot).toEqual({ userId, value: [] });
  expect(render([]).snapshot).toEqual({ userId, value: [] });
  expect(render([session], other).snapshot).toBeNull();
});
it('a later genuinely changed server session list supersedes earlier known snapshot, not an unchanged stale list', () => {
  const render = fixture();
  render([session]).publish({ userId, value: [] });
  expect(
    render([{ ...session, sessionId: '00000000-0000-4000-8000-000000000003' }]).snapshot,
  ).toBeNull();
});
it('unconfirmed read remains unknown on stale server refresh until exact current read', () => {
  const render = fixture();
  render([session]).publish({ userId, value: null });
  expect(render([]).snapshot).toEqual({ userId, value: null });
  render([]).publish({ userId, value: [] });
  expect(render([]).snapshot).toEqual({ userId, value: [] });
});
