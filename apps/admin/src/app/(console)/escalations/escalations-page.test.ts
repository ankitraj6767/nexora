import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as formats from '@/lib/format';
import type { PendingRead } from './pending-review';
import type { ActivityRead, EscalationsRead } from './escalations-read';
const id = '00000000-0000-4000-8000-000000000001';
const decision = '00000000-0000-4000-8000-000000000002';
const date = '2026-12-26T12:00:00Z';
const pending: PendingRead = {
  status: 'ready',
  rows: [
    {
      caseId: id,
      decisionId: decision,
      policyRule: 'synthetic.rule',
      action: 'PERMANENT_BAN',
      quarantine: null,
      createdAt: date,
    },
  ],
};
async function render(
  queues: EscalationsRead,
  activity: ActivityRead,
  pendingResult: PendingRead = pending,
) {
  const readPending = vi.fn().mockResolvedValue(pendingResult),
    readQueues = vi.fn().mockResolvedValue(queues),
    readActivity = vi.fn().mockResolvedValue(activity);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/format': formats,
    './pending-review': { readPendingReviews: readPending },
    './escalations-read': {
      readEscalatedCases: readQueues,
      readDecisionActivity: readActivity,
      PEEK_LIMIT: 50,
    },
    './PendingReviewTable': {
      PendingReviewTable: () => createElement('p', null, 'Authorized pending controls'),
    },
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
      NoAccess: ({ permission }: { permission: string }) =>
        createElement('p', null, 'Denied ' + permission),
      ErrorState: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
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
  const out = {} as { default: typeof import('./page').default };
  (
    compileFunction(source, ['exports', 'require']) as (
      out: object,
      dep: (name: string) => unknown,
    ) => void
  )(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return renderToStaticMarkup(await out.default());
}
it('native queue outage and audit denial do not collapse independent pending decisions or fake zero', async () => {
  const html = await render({ status: 'unavailable' }, { status: 'denied' });
  expect(html).toContain('Authorized pending controls');
  expect(html).toContain('Escalated queue views could not be confirmed');
  expect(html).toContain('Denied audit:log:search');
  expect(html).not.toContain('No escalated case is open in view');
  expect(html).not.toContain('No recent decision activity was returned');
});
it('partial exact visible zero distinct from complete zero, and decision/appeal ids not mislinked as cases', async () => {
  const html = await render(
    { status: 'ready', rows: [], more: false, accessLimited: true, unavailable: true },
    {
      status: 'ready',
      accessLimited: false,
      unavailable: false,
      rows: [
        {
          id,
          actorId: decision,
          occurredAt: date,
          action: 'moderation.decision.confirmed',
          targetType: 'MODERATION_DECISION',
          targetId: decision,
          detail: 'Second approval recorded',
        },
      ],
    },
  );
  expect(html).toContain('No escalated case was returned by the confirmed queue views');
  expect(html).toContain('Some queue views are outside your access');
  expect(html).toContain('not proof of current enforcement');
  expect(html).toContain('Second approval recorded');
  expect(html).not.toContain(`href="/cases/${decision}"`);
  expect(html).not.toContain('No escalated case is open in view');
});

it('pending refusal names current severe reviewer authority without hiding other sections or claiming global zero', async () => {
  const html = await render(
    { status: 'ready', rows: [], more: false, accessLimited: false, unavailable: false },
    { status: 'denied' },
    { status: 'denied' },
  );
  expect(html).toContain(
    'moderation:case:read + moderation:decision:create:severe (current independent senior reviewer)',
  );
  expect(html).toContain('Escalated cases');
  expect(html).not.toContain('No pending decisions are available');
  expect(html).not.toContain('Authorized pending controls');
});
it('confirmed empty pending is only the current reviewer scope, never a global queue count', async () => {
  const html = await render(
    { status: 'unavailable' },
    { status: 'denied' },
    { status: 'ready', rows: [] },
  );
  expect(html).toContain('No pending decisions are available for your review.');
  expect(html).not.toContain('Nothing is waiting for confirmation');
});
