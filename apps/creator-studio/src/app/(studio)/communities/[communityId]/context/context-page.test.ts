import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import * as React from 'react';
import * as ruleReceipt from './rule-receipt';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ContextRead } from './context-read';
type Page = typeof import('./page').default;
type Editor = typeof import('./RuleEditor').RuleEditor;
const id = '00000000-0000-4000-8000-000000000002',
  rule = '00000000-0000-4000-8000-000000000003',
  announcement = '00000000-0000-4000-8000-000000000004';
const manager = {
  actor: '00000000-0000-4000-8000-000000000001',
  communityId: id,
  role: 'OWNER' as const,
  slug: 'fixture',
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
function actualEditor(): Editor {
  const source = ts.transpileModule(
    readFileSync(new URL('./RuleEditor.tsx', import.meta.url), 'utf8'),
    {
      fileName: 'RuleEditor.tsx',
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const run = compileFunction(source, ['exports', 'require']) as (
    out: { RuleEditor: Editor },
    dep: (name: string) => unknown,
  ) => void;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    react: React,
    './rule-receipt': ruleReceipt,
    './rule-actions': { addRule: vi.fn(), editRule: vi.fn(), reviewRules: vi.fn() },
  };
  const out = {} as { RuleEditor: Editor };
  run(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return out.RuleEditor;
}
async function render(result: ContextRead) {
  const read = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    'next/navigation': {
      notFound: () => {
        throw Error('NOT_FOUND');
      },
    },
    '@/components/ui': {
      PageHeader: ({
        title,
        description,
        action,
      }: {
        title: string;
        description?: string;
        action?: ReactNode;
      }) => createElement(Fragment, null, createElement('h1', null, title), description, action),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, 'Denied: ' + what),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
    },
    '@/lib/format': { shortDateTime: (value: string) => value },
    './context-read': { readContext: read },
    './RuleEditor': { RuleEditor: actualEditor() },
  };
  const out = {} as { default: Page };
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  return {
    read,
    html: renderToStaticMarkup(await out.default({ params: Promise.resolve({ communityId: id }) })),
  };
}
it('renders native rule editor and visible announcement body without removal or announcement mutation', async () => {
  const result = await render({
    status: 'ready',
    communityId: id,
    name: 'Synthetic community',
    manager,
    rules: {
      status: 'ready',
      value: [{ id: rule, number: 9, title: 'Be kind', description: 'Rule details' }],
    },
    announcements: {
      status: 'ready',
      value: [
        {
          id: announcement,
          body: 'Synthetic <notice>',
          createdAt: '2026-12-27T00:00:00Z',
          pinnedUntil: null,
        },
      ],
    },
  });
  expect(result.read).toHaveBeenCalledExactlyOnceWith(id);
  expect(result.html).toContain('Rule 9');
  expect(result.html).toContain('Be kind');
  expect(result.html).toContain('Rule details');
  expect(result.html).toContain('Synthetic &lt;notice&gt;');
  expect(result.html).toContain('Pinned until removed');
  expect(result.html).toContain('/communities/' + id);
  expect(result.html).toContain('Edit rule 9');
  expect(result.html).toContain('Add rule');
  expect(result.html).not.toContain('Remove rule');
  expect(result.html).not.toContain('Publish announcement');
});
it('exact known empty stays distinct from independent denied and unavailable panel', async () => {
  const empty = await render({
    status: 'ready',
    communityId: id,
    name: 'Synthetic',
    manager,
    rules: { status: 'ready', value: [] },
    announcements: { status: 'ready', value: [] },
  });
  expect(empty.html).toContain('No community rules were returned.');
  expect(empty.html).toContain('No announcements are visible to you.');
  const unknown = await render({
    status: 'ready',
    communityId: id,
    name: 'Synthetic',
    manager,
    rules: { status: 'denied' },
    announcements: { status: 'unavailable' },
  });
  expect(unknown.html).toContain('Denied: this community’s rules');
  expect(unknown.html).toContain('announcements could not be confirmed');
  expect(unknown.html).toContain('Retry announcements');
  expect(unknown.html).not.toContain('No community rules');
  expect(unknown.html).not.toContain('No announcements');
  expect(unknown.html).not.toContain('Add rule');
});
it('top-level current scope denied or unknown does not render any data, unknown offers current retry; missing is notFound', async () => {
  const unknown = await render({ status: 'unavailable' });
  expect(unknown.html).toContain('Retry current community');
  expect(unknown.html).not.toContain('Visible announcements');
  const denied = await render({ status: 'denied' });
  expect(denied.html).toContain('Denied: community management context');
  expect(denied.html).not.toContain('Visible announcements');
  await expect(render({ status: 'missing' })).rejects.toThrow('NOT_FOUND');
});
