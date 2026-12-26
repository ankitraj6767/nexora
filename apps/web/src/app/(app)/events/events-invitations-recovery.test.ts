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
import * as positions from '@/lib/event-list-position';

type Route = typeof import('./page').default;
type Search = {
  cursor?: string | string[];
  mineCursor?: string | string[];
  inviteCursor?: string | string[];
};
const start = '/api/v1/events',
  cursor = 'opaque_synthetic-1',
  mineCursor = 'own-current',
  inviteCursor = 'invite-current';
const viewerId = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222';
const invitation = {
  id: '33333333-3333-4333-8333-333333333333',
  title: 'Synthetic confirmed invitation',
  hostId: other,
  viewerInvited: true,
};
const answered = {
  id: '44444444-4444-4444-8444-444444444444',
  title: 'Synthetic answered event',
  hostId: other,
  viewerInvited: true,
  viewerRsvp: 'GOING',
};
const mine = {
  id: '55555555-5555-4555-8555-555555555555',
  title: 'Synthetic confirmed own event',
  hostId: viewerId,
};
const discover = {
  id: '66666666-6666-4666-8666-666666666666',
  title: 'Synthetic confirmed discovery event',
  hostId: other,
};
type Event = {
  id: string;
  title: string;
  hostId: string;
  viewerRsvp?: string;
  viewerInvited?: boolean;
  canManage?: boolean;
};
type NativePage = { items: Event[]; nextCursor: string | null; totalCount: null };
const native = (items: Event[], nextCursor: string | null = null): NativePage => ({
  items,
  nextCursor,
  totalCount: null,
});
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
  invitations: Event[] | NativePage | Error,
  own: Event[] | NativePage | Error = [mine, answered],
  search: Search = { cursor },
  discovery: Event[] | NativePage | Error = [discover],
  currentViewer = viewerId,
) {
  const dict = locale === 'en' ? en : hi,
    t = createTranslator(locale, dict, en),
    calls: string[] = [],
    controls: string[] = [];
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
        const path = request.split('?')[0],
          source =
            path === start
              ? discovery
              : path === start + '/mine'
                ? own
                : path === start + '/invitations'
                  ? invitations
                  : undefined;
        if (source === undefined) throw Error('Unexpected fixture read');
        return source instanceof Error
          ? Promise.reject(source)
          : Promise.resolve(Array.isArray(source) ? native(source) : source);
      },
    },
    '@/lib/event-list-position': positions,
    '@/lib/viewer': {
      getViewer: () =>
        Promise.resolve(
          currentViewer
            ? { kind: 'signed-in', me: { userId: currentViewer, isSelf: true } }
            : { kind: 'expired' },
        ),
    },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    './EventCard': {
      EventCard: ({ event }: { event: Event }) => createElement('p', null, event.title),
    },
    './EventPanelRetry': {
      EventPanelRetry: ({ label }: { label: string }) => {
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
      return renderToStaticMarkup(await exports.default({ searchParams: Promise.resolve(search) }));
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
  it(`offers a scoped confirmation-free retry for temporary invitation read failure ${locale} ${error.name}`, async () => {
    const f = setup(locale, error),
      html = await f.render();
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
  [404, 'NOT_FOUND'],
] as const) {
  it(`denied own invitations ${status} are distinct from temporary unavailable or empty`, async () => {
    const f = setup('en', failure(status, code)),
      html = await f.render();
    expect(html).toContain(f.dict.events.invitationsDenied);
    expect(html).not.toContain(f.dict.events.invitationsUnavailable);
    expect(html).not.toContain(invitation.title);
    expect(html).toContain(discover.title);
    expect(f.controls).toEqual([]);
  });
}
for (const [status, code] of [
  [429, 'RATE_LIMITED'],
  [501, 'NOT_IMPLEMENTED'],
] as const) {
  it(`other unavailable invitation read ${status} is not a confirmed empty page or an immediate retry`, async () => {
    const f = setup('en', failure(status, code)),
      html = await f.render();
    expect(html).toContain(f.dict.events.invitationsUnavailable);
    expect(html).not.toContain(invitation.title);
    expect(f.controls).toEqual([]);
  });
}
it('native invalid invite cursor resets only its panel, preserving both other positions and no fallback', async () => {
  const f = setup('en', failure(400, 'INVALID_CURSOR'), [mine], {
    cursor,
    mineCursor,
    inviteCursor,
  });
  const html = await f.render();
  expect(html).toContain(f.dict.events.listCursorInvalid);
  expect(html).toContain(`/events?cursor=${cursor}&amp;mineCursor=${mineCursor}#invited-heading`);
  expect(f.calls).toContain(start + `/invitations?limit=20&cursor=${inviteCursor}`);
  expect(f.calls).not.toContain(start + '/invitations?limit=20');
});
it('does not show an error or continuation for a confirmed empty initial invitation list', async () => {
  const f = setup('en', []),
    html = await f.render();
  expect(html).not.toContain(f.dict.events.invitationsUnavailable);
  expect(html).not.toContain(invitation.title);
  expect(html).not.toContain(f.dict.events.moreInvitations);
  expect(f.controls).toEqual([]);
});
it('renders confirmed unanswered invitations alongside other panels, not duplicate answered events', async () => {
  const f = setup('en', [invitation, answered]),
    html = await f.render();
  expect(html).toContain(invitation.title);
  expect(html).toContain(discover.title);
  expect(html.split(answered.title)).toHaveLength(2);
  expect(html).not.toContain(f.dict.events.invitationsUnavailable);
});
it('own review anchor differentiates unavailable from genuine empty list', async () => {
  const unavailable = setup('en', [], new TypeError('Own read unavailable')),
    html = await unavailable.render();
  expect(html).toContain('id="mine-heading"');
  expect(html).toContain(unavailable.dict.events.mineUnavailable);
  expect(html).not.toContain(unavailable.dict.events.mineEmpty);
  expect(html).not.toContain(mine.title);
  const empty = setup('en', [], []),
    emptyHtml = await empty.render();
  expect(emptyHtml).toContain('id="mine-heading"');
  expect(emptyHtml).toContain(empty.dict.events.mineEmpty);
  expect(emptyHtml).not.toContain(empty.dict.events.mineUnavailable);
});
it('filtered empty invite page and short mine/discovery pages keep independent native continuations and preserve other cursors', async () => {
  const f = setup(
    'en',
    native([answered], 'invite-next'),
    native([mine], 'mine-next'),
    { cursor, mineCursor, inviteCursor },
    native([], 'discover-next'),
  );
  const html = await f.render();
  expect(html).toContain(f.dict.events.invitePageEmpty);
  expect(html).not.toContain(answered.title);
  expect(html).toContain(f.dict.events.discoverPageEmpty);
  expect(html).not.toContain(f.dict.events.endReached);
  expect(html).toContain(
    `/events?cursor=${cursor}&amp;mineCursor=${mineCursor}&amp;inviteCursor=invite-next#invited-heading`,
  );
  expect(html).toContain(
    `/events?cursor=${cursor}&amp;mineCursor=mine-next&amp;inviteCursor=${inviteCursor}#mine-heading`,
  );
  expect(html).toContain(
    `/events?cursor=discover-next&amp;mineCursor=${mineCursor}&amp;inviteCursor=${inviteCursor}#discover-heading`,
  );
  expect(f.calls).toEqual([
    start + `?limit=20&cursor=${cursor}`,
    start + `/mine?limit=20&cursor=${mineCursor}`,
    start + `/invitations?limit=20&cursor=${inviteCursor}`,
  ]);
});
it('bad local mine cursor rejected without own read, normal invite/discovery remain available', async () => {
  const f = setup('en', [invitation], [mine], { cursor, mineCursor: ['bad'], inviteCursor }),
    html = await f.render();
  expect(html).toContain(f.dict.events.listCursorInvalid);
  expect(html).not.toContain(mine.title);
  expect(html).toContain(invitation.title);
  expect(html).toContain(discover.title);
  expect(f.calls).toEqual([
    start + `?limit=20&cursor=${cursor}`,
    start + `/invitations?limit=20&cursor=${inviteCursor}`,
  ]);
});
it('unexpected cohost-only or not-invited projection fails closed, no own rows or false empty list', async () => {
  const f = setup(
      'en',
      [{ ...invitation, viewerInvited: false }],
      [{ ...mine, hostId: other, canManage: true }],
    ),
    html = await f.render();
  expect(html).toContain(f.dict.events.mineUnavailable);
  expect(html).toContain(f.dict.events.invitationsUnavailable);
  expect(html).not.toContain(mine.title);
  expect(html).not.toContain(invitation.title);
  expect(html).not.toContain(f.dict.events.mineEmpty);
});
it('current authenticated own actor absent: discovery works but own native lists never read', async () => {
  const f = setup('en', [invitation], [mine], { cursor }, [discover], ''),
    html = await f.render();
  expect(html).toContain(f.dict.events.mineDenied);
  expect(html).toContain(f.dict.events.invitationsDenied);
  expect(html).not.toContain(mine.title);
  expect(html).not.toContain(invitation.title);
  expect(f.calls).toEqual([start + `?limit=20&cursor=${cursor}`]);
});
