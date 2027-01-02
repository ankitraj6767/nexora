import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as React from 'react';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import * as format from '@/lib/format';
import * as conversations from '@/lib/conversations';
import type { ConversationView } from '@/lib/types';

const owner = '11111111-1111-4111-8111-111111111111';
const peer = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const conversationId = '44444444-4444-4444-8444-444444444444';
const t = createTranslator('en', en);
const pending = {
  id: conversationId,
  type: 'DIRECT',
  participants: [
    { userId: owner, handle: 'fixture_owner', displayName: 'Owner' },
    { userId: peer, handle: 'fixture_peer', displayName: 'Fixture peer' },
  ],
  request: { requestId, state: 'PENDING', incoming: true },
  createdAt: '2027-01-01T00:00:00Z',
} as unknown as ConversationView;
function compile(path: string, dependencies: Record<string, unknown>): Record<string, unknown> {
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports: Record<string, unknown> = {};
  const load = compileFunction(source, ['exports', 'require']) as (
    target: Record<string, unknown>,
    require: (name: string) => unknown,
  ) => void;
  load(exports, (name: string) => {
    if (!(name in dependencies))
      throw new Error('Unexpected request tray fixture dependency ' + name);
    return dependencies[name];
  });
  return exports;
}
async function route(rows: ConversationView[] = [pending]) {
  const api = vi.fn((path: string) =>
    Promise.resolve(path === '/api/v1/message-requests' ? rows : { userId: owner }),
  );
  const rowActions = () => React.createElement('button', null, 'Existing row accept');
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    react: React,
    'next/link': {
      default: ({ href, children }: { href: string; children: React.ReactNode }) =>
        React.createElement('a', { href }, children),
    },
    '@/lib/api': { api },
    '@/lib/format': format,
    '@/lib/conversations': conversations,
    '../../Avatar': { Avatar: () => null },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    './RequestRowActions': { RequestRowActions: rowActions },
  };
  deps['./RequestBulkTray'] = compile('./RequestBulkTray.tsx', {
    ...deps,
    '@/i18n/client': { useT: () => t },
    '@/app/_post/reactions': { useReactionViewer: () => owner },
    '../messaging-actions': { declineSelectedMessageRequest: vi.fn() },
  });
  const compiled = compile('./page.tsx', deps);
  const page = compiled.default as () => Promise<React.ReactNode>;
  return { html: renderToStaticMarkup(await page()), api };
}
it('current own pending tray exposes bulk selection affordance without additional data reads', async () => {
  const result = await route();
  expect(result.html).toContain('Select requests');
  expect(result.html).toContain('Existing row accept');
  expect(result.html).toContain('Fixture peer');
  expect(result.api.mock.calls).toEqual([['/api/v1/message-requests'], ['/api/v1/users/me']]);
});

it('only exact visible incoming DIRECT pending UUID rows can make the bulk selection affordance available', async () => {
  const variants: ConversationView[] = [
    { ...pending, type: 'GROUP' },
    { ...pending, request: { requestId, state: 'PENDING', incoming: false } },
    { ...pending, request: { requestId, state: 'ACCEPTED', incoming: true } },
    { ...pending, request: { requestId: 'invalid', state: 'PENDING', incoming: true } },
    { ...pending, id: 'invalid' },
  ];
  for (const row of variants) {
    const result = await route([row]);
    expect(result.html).not.toContain('Select requests');
    expect(result.api.mock.calls).toEqual([['/api/v1/message-requests'], ['/api/v1/users/me']]);
  }
  const duplicate = await route([
    pending,
    { ...pending, id: '55555555-5555-4555-8555-555555555555' },
  ]);
  expect(duplicate.html).not.toContain('Select requests');
  const empty = await route([]);
  expect(empty.html).not.toContain('Select requests');
  expect(empty.html).toContain(t('messages.requestsEmpty'));
});
