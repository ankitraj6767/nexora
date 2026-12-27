import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as format from '@/lib/format';
import * as validation from '@/lib/validate';
import { param, queryOf } from '@/lib/read';
import { quarantineProvenance } from '@/lib/decision-provenance';
import { checkedDecisionHistory, HISTORY_ACTIONS } from './decision-history-read';
import type { readDecisionHistory as ReadDecisionHistory } from './decision-history-read';
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Exports = { default: typeof import('./page').default };
const load = compileFunction(source, ['exports', 'require']) as (
  out: Exports,
  require: (name: string) => unknown,
) => void;
const reviewer = '00000000-0000-4000-8000-000000000001',
  subject = '00000000-0000-4000-8000-000000000002';
const legacy = {
  decisionId: '00000000-0000-4000-8000-000000000004',
  caseId: '00000000-0000-4000-8000-000000000003',
  action: 'COMMUNITY_QUARANTINE',
  caseReason: 'SPAM',
  policyRule: 'spam.unsolicited-bulk-content',
  policyVersion: 1,
  subjectUserId: subject,
  decidedByYou: false,
  createdAt: '2026-12-27T12:00:00Z',
  reversed: false,
  requiresConfirmation: false,
  confirmed: true,
  legacyUnsupportedQuarantine: true,
};
type Self =
  | { status: 'ok'; data: string }
  | { status: 'error'; message: string }
  | { status: 'forbidden' };
function setup(raw: unknown, self: Self = { status: 'ok', data: reviewer }) {
  const readAccountSelf = vi.fn().mockResolvedValue(self);
  const readDecisionHistory = vi.fn(
    (filters: Parameters<typeof ReadDecisionHistory>[0], cursor?: string) => {
      const data = checkedDecisionHistory(raw, filters, cursor);
      return Promise.resolve(
        data ? { status: 'ok', data } : { status: 'error', message: 'Unconfirmed decision page' },
      );
    },
  );
  const read = vi.fn().mockResolvedValue({ status: 'forbidden' });
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({
        href,
        prefetch,
        children,
      }: {
        href: string;
        prefetch?: boolean;
        children: ReactNode;
      }) => createElement('a', { href, 'data-prefetch': String(prefetch) }, children),
    },
    'next/navigation': {
      redirect: () => {
        throw Error('Unexpected case redirect');
      },
    },
    '@/lib/decision-provenance': { quarantineProvenance },
    '@/lib/format': format,
    '@/lib/validate': validation,
    '@/lib/read': { param, queryOf, read },
    '../users/[userId]/account-detail-read': { readAccountSelf },
    './decision-history-read': { HISTORY_ACTIONS, readDecisionHistory },
    '../Panel': {
      Panel: ({
        title,
        description,
        children,
      }: {
        title: string;
        description?: string;
        children: ReactNode;
      }) => createElement('section', null, createElement('h2', null, title), description, children),
      Empty: ({ children }: { children: ReactNode }) => createElement('p', null, children),
      ErrorState: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      ReadFailure: ({
        result,
        permission,
      }: {
        result: { status: string; message?: string };
        permission: string;
      }) =>
        createElement('p', { role: 'alert' }, result.message ?? result.status + ' ' + permission),
    },
  };
  const out = {} as Exports;
  load(out, (name) => {
    if (!(name in deps)) throw Error('Unexpected fixture dependency ' + name);
    return deps[name];
  });
  const render = (searchParams: Record<string, string> = {}) =>
    out
      .default({ searchParams: Promise.resolve(searchParams) })
      .then((tree) => renderToStaticMarkup(tree));
  return { render, readDecisionHistory, readAccountSelf, read };
}
it('actual history legacy marker and withheld reviewer displayed, no false active enforcement or speculative account link', async () => {
  const fixture = setup({ items: [legacy], nextCursor: null, totalCount: null });
  const html = await fixture.render({ action: 'COMMUNITY_QUARANTINE' });
  expect(html).toContain('Legacy unsupported');
  expect(html).toContain('not applied');
  expect(html).toContain('Withheld');
  expect(html).not.toContain('/users/' + reviewer);
  expect(html).toContain('value="COMMUNITY_QUARANTINE"');
  expect(html).toContain('data-prefetch="false"');
});
it('strict UTC day validation does not normalize invalid date or broaden query, separate audit remains', async () => {
  const fixture = setup({ items: [], nextCursor: null, totalCount: null });
  const html = await fixture.render({ since: '2026-02-31' });
  expect(html).toContain('Dates are YYYY-MM-DD.');
  expect(fixture.readDecisionHistory).not.toHaveBeenCalled();
  expect(fixture.read).toHaveBeenCalledTimes(1);
  await fixture.render({ since: '2026-12-28', until: '2026-12-27' });
  expect(fixture.readDecisionHistory).not.toHaveBeenCalled();
});
it('mine requires exact current native self, no unauthenticated/invalid broad fallback', async () => {
  const fixture = setup(
    { items: [], nextCursor: null, totalCount: null },
    { status: 'error', message: 'Unknown self' },
  );
  const html = await fixture.render({ mine: '1' });
  expect(html).toContain('your own account id could not be read'.replace('your', 'Your'));
  expect(fixture.readAccountSelf).toHaveBeenCalledTimes(1);
  expect(fixture.readDecisionHistory).not.toHaveBeenCalled();
  expect(fixture.read).toHaveBeenCalledTimes(1);
  const own = setup({ items: [], nextCursor: null, totalCount: null });
  await own.render({ mine: '1', since: '2026-12-27', until: '2026-12-27' });
  expect(own.readDecisionHistory).toHaveBeenCalledWith(
    expect.objectContaining({
      actorId: reviewer,
      ownActor: reviewer,
      since: '2026-12-27T00:00:00.000Z',
      until: '2026-12-28T00:00:00.000Z',
    }),
    undefined,
  );
});
it('empty selected continuation uses explicit GET and retains cleared decision subject independently from audit subject', async () => {
  const fixture = setup({ items: [], nextCursor: 'next_123', totalCount: null });
  const html = await fixture.render({
    subjectUserId: '',
    targetUserId: subject,
    cursor: 'prior_123',
  });
  expect(fixture.readDecisionHistory).toHaveBeenCalledWith(
    expect.objectContaining({ subjectUserId: undefined }),
    'prior_123',
  );
  expect(html).toContain('No decisions available to you on this page.');
  expect(html).toContain('Back to the first page');
  expect(html).toContain('Next page');
  expect(html).toContain('name="subjectUserId" value=""');
  expect(html).toContain('name="targetUserId" value="' + subject + '"');
  expect(html).toContain('name="cursor" value="next_123"');
  expect(html).not.toContain('href="/moderation-history?');
});
