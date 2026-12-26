import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import { ApiError } from '@/lib/api';

type Route = typeof import('./page').default;
const start = '/api/v1/events';
const cursor = 'opaque.synthetic.+%=/;';
const invitation = { id: 'fixture-invite', title: 'Synthetic confirmed invitation' };
const answered = { id: 'fixture-answered', title: 'Synthetic answered event', viewerRsvp: 'GOING' };
const mine = { id: 'fixture-mine', title: 'Synthetic confirmed own event' };
const discover = { id: 'fixture-discover', title: 'Synthetic confirmed discovery event' };
type Event = { id: string; title: string; viewerRsvp?: string };

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: { default: Route },
  require: (scope: string) => unknown,
) => void;

function setup(
  locale: 'en' | 'hi',
  invitations: Event[] | Error,
  own: Event[] | Error = [mine, answered],
) {
  const dict = locale === 'en' ? en : hi;
  const t = createTranslator(locale, dict, en);
  const calls: string[] = [];
  const controls: string[] = [];
  const deps = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    '@/lib/api': {
      ApiError,
      api(request: string, options?: { method?: string }) {
        expect(options?.method ?? 'GET').toBe('GET');
        calls.push(request);
        if (request === start + '?' + new URLSearchParams({ limit: '20', cursor }).toString()) {
          return Promise.resolve({ items: [discover], nextCursor: null });
        }
        if (request === start + '/mine?limit=20') {
          return own instanceof Error
            ? Promise.reject(own)
            : Promise.resolve({ items: own, nextCursor: null });
        }
        if (request === start + '/invitations?limit=20') {
          return invitations instanceof Error
            ? Promise.reject(invitations)
            : Promise.resolve({ items: invitations, nextCursor: null });
        }
        throw Error('Unexpected fixture read');
      },
    },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    './EventCard': {
      EventCard: ({ event }: { event: Event }) => createElement('p', null, event.title),
    },
    '../feed/RetryFeedButton': {
      RetryFeedButton: ({ label }: { label: string }) => {
        controls.push(label);
        return createElement('button', { type: 'button' }, label);
      },
    },
  };
  const exports = {} as { default: Route };
  load(exports, (scope) => deps[scope as keyof typeof deps]);
  return {
    dict,
    calls,
    controls,
    async render() {
      return renderToStaticMarkup(
        await exports.default({ searchParams: Promise.resolve({ cursor }) }),
      );
    },
  };
}

function failure(status: number, code = 'UNKNOWN') {
  return new ApiError(
    status,
    { error: { code, message: 'Synthetic service status' } },
    'Synthetic service status',
  );
}

for (const [locale, error] of [
  ['en', new TypeError('Synthetic upstream connection lost')],
  ['hi', failure(503)],
  ['en', failure(502)],
  ['en', failure(504)],
] as const) {
  it(`offers a scoped confirmation-free retry for a temporary invitation read failure (${locale}, ${error.name} ${error instanceof ApiError ? error.status : 'transport'})`, async () => {
    const f = setup(locale, error);
    const html = await f.render();
    expect(html).toContain(f.dict.events.invitationsUnavailable);
    expect(html).toContain('role="alert"');
    expect(html).toContain(discover.title);
    expect(html).toContain(mine.title);
    expect(html).not.toContain(invitation.title);
    expect(f.controls).toEqual([f.dict.common.retry]);
    expect(f.calls).toEqual([
      start + '?' + new URLSearchParams({ limit: '20', cursor }).toString(),
      start + '/mine?limit=20',
      start + '/invitations?limit=20',
    ]);
  });
}

for (const [status, code] of [
  [401, 'UNAUTHENTICATED'],
  [403, 'FORBIDDEN'],
  [400, 'INVALID_CURSOR'],
  [429, 'RATE_LIMITED'],
  [501, 'NOT_IMPLEMENTED'],
] as const) {
  it(`leaves the existing panel absence on ${status} ${code}`, async () => {
    const f = setup('en', failure(status, code));
    const html = await f.render();
    expect(html).not.toContain(f.dict.events.invitationsUnavailable);
    expect(html).not.toContain(invitation.title);
    expect(html).toContain(discover.title);
    expect(f.controls).toEqual([]);
  });
}

it('does not show an error or continuation for a confirmed empty initial list', async () => {
  const f = setup('en', []);
  const html = await f.render();
  expect(html).not.toContain(f.dict.events.invitationsUnavailable);
  expect(html).not.toContain(invitation.title);
  expect(f.controls).toEqual([]);
});

it('renders confirmed unanswered invitations alongside the other panels, not duplicates', async () => {
  const f = setup('en', [invitation, answered]);
  const html = await f.render();
  expect(html).toContain(invitation.title);
  expect(html).toContain(discover.title);
  expect(html.split(answered.title)).toHaveLength(2);
  expect(html).not.toContain(f.dict.events.invitationsUnavailable);
  expect(f.controls).toEqual([]);
});

it('own review anchor remains visible and differentiates unavailable from genuine empty list', async () => {
  const unavailable = setup('en', [], new TypeError('Own read unavailable'));
  const html = await unavailable.render();
  expect(html).toContain('id="mine-heading"');
  expect(html).toContain(unavailable.dict.events.mineUnavailable);
  expect(html).not.toContain(unavailable.dict.events.mineEmpty);
  expect(html).not.toContain(mine.title);
  const empty = setup('en', [], []);
  const emptyHtml = await empty.render();
  expect(emptyHtml).toContain('id="mine-heading"');
  expect(emptyHtml).toContain(empty.dict.events.mineEmpty);
  expect(emptyHtml).not.toContain(empty.dict.events.mineUnavailable);
});
