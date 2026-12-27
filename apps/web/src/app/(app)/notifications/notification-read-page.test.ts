import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import * as paging from './paging';
import { absoluteTime, relativeTime } from '@/lib/format';
import * as notificationRows from '@/lib/notification-rows';
import { nativeUnreadCount } from '@/lib/notification-unread';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';

type Page = typeof import('./page').default;

const ownUnread = '0191bedb-95c0-7000-8000-000000000001';
const ownRead = '0191bedb-95c0-7000-8000-000000000002';
const outOfTab = '0191bedb-95c0-7000-8000-000000000003';
const row = { category: 'SECURITY_ALERT', createdAt: '2026-11-01T00:00:00Z' };
const listApi = '/api/v1/notifications/page?limit=20&tab=SECURITY';
const countApi = '/api/v1/notifications/unread-count';
const countCall = [countApi, { expectedStatus: 200, noRetry: true, rejectRedirect: true }];
const read = vi.fn((path: string, _options?: unknown): Promise<unknown> => {
  if (path === listApi) {
    return Promise.resolve({
      items: [
        { ...row, id: ownUnread, read: false },
        { ...row, id: ownRead, read: true },
      ],
    });
  }
  if (path === countApi) return Promise.resolve({ unread: 2 });
  throw new Error(`Unexpected network call: ${path}`);
});
const markAllNotificationsRead = vi.fn();
const hydratePeople = vi.fn((_ids: string[]) =>
  Promise.resolve(new Map<string, { userId: string; displayName: string }>()),
);
const dependencies: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'next/link': {
    __esModule: true,
    default: ({ children, prefetch, ...props }: { children?: ReactNode; prefetch?: boolean }) =>
      createElement(
        'a',
        {
          ...props,
          'data-fixture-next-link': true,
          'data-fixture-no-prefetch': prefetch === false || undefined,
        },
        children,
      ),
  },
  'next/cache': { revalidatePath: vi.fn() },
  './paging': paging,
  './notification-read-actions': { markAllNotificationsRead },
  '@/lib/viewer': {
    getViewer: () =>
      Promise.resolve({
        kind: 'signed-in',
        me: { userId: '0191bedb-95c0-7000-8000-000000000009' },
      }),
  },
  './NotificationReadSubmit': {
    NotificationReadSubmit: ({ label }: { label: string }) =>
      createElement('button', { type: 'button' }, label),
  },
  '@/lib/api': { api: read, ApiError },
  '@/lib/format': { absoluteTime, relativeTime },
  '@/lib/notification-rows': notificationRows,
  '@/lib/notification-unread': { nativeUnreadCount },
  '@/lib/people': {
    hydratePeople,
    personName: (person?: { displayName?: string }) => person?.displayName ?? 'Someone',
  },
  '@/i18n/server': {
    getT: () => Promise.resolve(createTranslator('en', en)),
    getFormatLocale: () => Promise.resolve('en'),
  },
  '@/app/_analytics/TrackEvent': {
    NotificationClicks: ({ children }: { children: ReactNode }) => children,
  },
  './RetryNotificationsButton': {
    RetryNotificationsButton: ({ label }: { label: string }) =>
      createElement('button', { type: 'button', 'data-fixture-refresh': true }, label),
  },
  './NotificationReadControl': {
    NotificationReadControl: ({
      notificationId,
      read: isRead,
      describedBy,
      cursor,
    }: {
      notificationId: string;
      read: boolean;
      describedBy: string;
      cursor?: string;
    }) =>
      createElement('output', {
        'data-fixture-id': notificationId,
        'data-fixture-read': isRead,
        'aria-describedby': describedBy,
        'data-fixture-cursor': cursor,
      }),
  },
};

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const compiled = {} as { default: Page };
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: typeof compiled,
  require: (specifier: string) => unknown,
) => void;
load(compiled, (specifier) => {
  if (!(specifier in dependencies)) throw new Error(`Unexpected dependency: ${specifier}`);
  return dependencies[specifier];
});

beforeEach(() => {
  read.mockClear();
  hydratePeople.mockClear();
});

it('binds each Security row to its exact read state and a unique accessible description, without writes', async () => {
  const page = await compiled.default({ searchParams: Promise.resolve({ tab: 'security' }) });
  const html = renderToStaticMarkup(page);
  expect(html).not.toContain('data-fixture-refresh');
  expect(html).toContain(`>${en.notifications.markAllRead}</button>`);
  for (const [id, knownRead] of [
    [ownUnread, false],
    [ownRead, true],
  ] as const) {
    const marker = new RegExp(`<output[^>]*data-fixture-id="${id}"[^>]*>`).exec(html)?.[0];
    expect(marker).toBeDefined();
    expect(marker).toContain(`data-fixture-read="${knownRead}"`);
    const description = /aria-describedby="([^"]+)"/.exec(marker ?? '')?.[1];
    expect(description).toBeTruthy();
    expect(html.split(`id="${description}"`)).toHaveLength(2);
  }
  expect(html).not.toContain(outOfTab);
  expect(read.mock.calls).toEqual([[listApi], countCall]);
  expect(html.match(/href="\/settings\/security\/sessions"/g)).toHaveLength(2);
});

it('shows a bulk acknowledgement error alongside the same freshly read Security tray', async () => {
  const page = await compiled.default({
    searchParams: Promise.resolve({ tab: 'security', readError: 'all' }),
  });
  const html = renderToStaticMarkup(page);
  expect(html).toContain('Could not confirm that all notifications were marked as read.');
  expect(html).not.toContain('Could not mark this notification as read.');
  expect(html).toContain(`data-fixture-id="${ownUnread}" data-fixture-read="false"`);
  expect(read.mock.calls).toEqual([[listApi], countCall]);
});

it.each(['security', 'mentions', 'requests', 'all'] as const)(
  'offers exactly one in-place refresh when the %s tray fails to load',
  async (tab) => {
    read.mockRejectedValueOnce(new Error('Synthetic transient failure'));
    const page = await compiled.default({
      searchParams: Promise.resolve({ tab, readError: 'all' }),
    });
    const html = renderToStaticMarkup(page);
    const pattern = /<a[^>]*href="\/notifications"[^>]*>Try again<\/a>/;
    expect(html).not.toMatch(pattern);
    expect(html.match(/data-fixture-refresh="true"/g)).toHaveLength(1);
    expect(html).toContain('>Try again</button>');
    expect(html).toContain('Could not confirm that all notifications were marked as read.');
    expect(html).not.toContain('data-fixture-id');
    expect(read.mock.calls).toEqual([
      [
        tab === 'all'
          ? '/api/v1/notifications/page?limit=20'
          : `/api/v1/notifications/page?limit=20&tab=${tab.toUpperCase()}`,
      ],
      countCall,
    ]);
  },
);

const countFailure = (status: number) => new ApiError(status, undefined, 'Synthetic count failure');
const countWarning = en.notifications.unreadCountUnavailable;

it.each([502, 503, 504])(
  'retains the fresh Security tray when only the badge answers %d',
  async (status) => {
    read
      .mockResolvedValueOnce({ items: [{ ...row, id: ownUnread, read: false }] })
      .mockRejectedValueOnce(countFailure(status));
    const page = await compiled.default({
      searchParams: Promise.resolve({ tab: 'security', readError: 'all' }),
    });
    const html = renderToStaticMarkup(page);
    expect(html).toContain(`data-fixture-id="${ownUnread}" data-fixture-read="false"`);
    expect(html).toContain(countWarning);
    expect(html).toContain('Could not confirm that all notifications were marked as read.');
    expect(html).not.toContain(`>${en.notifications.markAllRead}</button>`);
    expect(html).not.toContain('0 unread');
    expect(html.match(/data-fixture-refresh="true"/g)).toHaveLength(1);
    expect(read.mock.calls).toEqual([[listApi], countCall]);
  },
);

it.each([400, 401, 403, 429, 500, 501])(
  'does not retain a tray when the unread endpoint answers an unrecognised error %d',
  async (status) => {
    read
      .mockResolvedValueOnce({ items: [{ ...row, id: ownUnread, read: false }] })
      .mockRejectedValueOnce(countFailure(status));
    const page = await compiled.default({ searchParams: Promise.resolve({ tab: 'security' }) });
    const html = renderToStaticMarkup(page);
    expect(html).not.toContain('data-fixture-id');
    expect(html).not.toContain(countWarning);
    expect(html).toContain('Synthetic count failure');
    expect(read.mock.calls).toEqual([[listApi], countCall]);
  },
);

it('never carries the prior tray into a fresh denied read', async () => {
  read
    .mockResolvedValueOnce({ items: [{ ...row, id: ownUnread, read: false }] })
    .mockRejectedValueOnce(countFailure(503));
  const open = await compiled.default({ searchParams: Promise.resolve({ tab: 'security' }) });
  expect(renderToStaticMarkup(open)).toContain(ownUnread);
  read
    .mockResolvedValueOnce({ items: [{ ...row, id: outOfTab, read: false }] })
    .mockRejectedValueOnce(countFailure(403));
  const denied = await compiled.default({ searchParams: Promise.resolve({ tab: 'requests' }) });
  const html = renderToStaticMarkup(denied);
  expect(html).not.toContain(ownUnread);
  expect(html).not.toContain(outOfTab);
  expect(html).not.toContain(countWarning);
  expect(read.mock.calls).toEqual([
    [listApi],
    countCall,
    ['/api/v1/notifications/page?limit=20&tab=REQUESTS'],
    countCall,
  ]);
});

it('distinguishes an empty authorized tray from an unknown unread count', async () => {
  read.mockResolvedValueOnce({ items: [] }).mockRejectedValueOnce(countFailure(503));
  const page = await compiled.default({ searchParams: Promise.resolve({ tab: 'security' }) });
  const html = renderToStaticMarkup(page);
  expect(html).toContain(en.notifications.emptySecurity);
  expect(html).toContain(countWarning);
  expect(html).not.toContain(`>${en.notifications.markAllRead}</button>`);
  expect(read.mock.calls).toEqual([[listApi], countCall]);
});

it('does not reuse a previously warm tray when its own fresh read fails', async () => {
  read
    .mockRejectedValueOnce(new Error('Synthetic list error'))
    .mockRejectedValueOnce(countFailure(503));
  const page = await compiled.default({ searchParams: Promise.resolve({ tab: 'security' }) });
  const html = renderToStaticMarkup(page);
  expect(html).not.toContain('data-fixture-id');
  expect(html).not.toContain(countWarning);
  expect(html).toContain(en.notifications.loadError);
  expect(read.mock.calls).toEqual([[listApi], countCall]);
});

it('does not treat an unknown count rejection as a gateway outage', async () => {
  read
    .mockResolvedValueOnce({ items: [{ ...row, id: ownUnread, read: false }] })
    .mockRejectedValueOnce(new TypeError());
  const page = await compiled.default({ searchParams: Promise.resolve({ tab: 'security' }) });
  const html = renderToStaticMarkup(page);
  expect(html).not.toContain('data-fixture-id');
  expect(html).not.toContain(countWarning);
  expect(html).toContain(en.notifications.loadError);
});

it('offers explicit chat links only for own message rows with a canonical conversation target', async () => {
  const message = '0191bedb-95c0-7000-8000-000000000021';
  const accepted = '0191BEDB-95C0-7000-8000-000000000022';
  const notice = (id: string, category: string, targetType: string, targetId?: string) => ({
    ...row,
    id,
    read: id === ownRead,
    category,
    targetType,
    targetId,
  });
  read.mockResolvedValueOnce({
    items: [
      notice(ownUnread, 'MESSAGE', 'CONVERSATION', message),
      notice(ownRead, 'MESSAGE_REQUEST_ACCEPTED', 'CONVERSATION', accepted),
      notice('synthetic-wrong-type', 'MESSAGE', 'POST', message),
      notice('synthetic-malformed', 'MESSAGE_REQUEST_ACCEPTED', 'CONVERSATION', 'not-a-uuid'),
      notice('synthetic-missing', 'MESSAGE', 'CONVERSATION'),
      notice('synthetic-unknown', 'FOLLOW', 'CONVERSATION', accepted),
    ],
  });
  const page = await compiled.default({ searchParams: Promise.resolve({}) });
  const html = renderToStaticMarkup(page);
  for (const [target, control] of [
    [message, ownUnread],
    [accepted, ownRead],
  ] as const) {
    const anchor = new RegExp(`<a[^>]*href="/messages/${target}"[^>]*>`).exec(html)?.[0];
    expect(anchor).toContain('data-fixture-no-prefetch="true"');
    expect(anchor).toContain(`aria-describedby="notification-description-${control}"`);
  }
  expect(html.match(/href="\/messages\//g)).toHaveLength(2);
  expect(html).not.toContain('href="/p/');
  expect(read.mock.calls).toEqual([['/api/v1/notifications/page?limit=20'], countCall]);
  expect(markAllNotificationsRead).not.toHaveBeenCalled();
});

it('links friend and follow request notifications only to the authenticated own Requests tray', async () => {
  const withheldTarget = '0191bedb-95c0-7000-8000-000000000055';
  const notice = (id: string, category: string) => ({
    ...row,
    id,
    read: false,
    category,
    actorId: withheldTarget,
    targetType: 'USER',
    targetId: withheldTarget,
  });
  read.mockResolvedValueOnce({
    items: [
      notice(ownUnread, 'FRIEND_REQUEST'),
      notice(ownRead, 'FOLLOW_REQUEST'),
      notice(outOfTab, 'FOLLOW'),
    ],
  });
  const page = await compiled.default({ searchParams: Promise.resolve({ tab: 'requests' }) });
  const html = renderToStaticMarkup(page);
  for (const id of [ownUnread, ownRead]) {
    const anchor = new RegExp(
      `<a[^>]*href="/requests"[^>]*aria-describedby="notification-description-${id}"[^>]*>`,
    ).exec(html)?.[0];
    expect(anchor).toContain('data-fixture-no-prefetch="true"');
  }
  expect(html.match(/href="\/requests"/g)).toHaveLength(2);
  expect(html).not.toContain(`/u/${withheldTarget}`);
  expect(html).not.toContain(`/requests/${withheldTarget}`);
  expect(read.mock.calls).toEqual([
    ['/api/v1/notifications/page?limit=20&tab=REQUESTS'],
    countCall,
  ]);
  expect(markAllNotificationsRead).not.toHaveBeenCalled();
});

it('continues across an empty filtered window and returns to the same category latest page', async () => {
  read.mockResolvedValueOnce({ items: [], nextCursor: 'older_token' });
  const page = await compiled.default({
    searchParams: Promise.resolve({ tab: 'security', cursor: 'prior_token' }),
  });
  const html = renderToStaticMarkup(page);
  expect(html).toContain(en.notifications.emptyPageContinue);
  expect(html).not.toContain(en.notifications.emptySecurityBody);
  expect(html).toContain('href="/notifications?tab=security&amp;cursor=older_token"');
  expect(html).toContain('href="/notifications?tab=security"');
  for (const href of [
    '/notifications?tab=security',
    '/notifications?tab=security&amp;cursor=older_token',
    '/notifications?tab=mentions',
  ]) {
    const anchor = new RegExp('<a[^>]*href="' + href.replace(/\?/g, '\\?') + '"[^>]*>').exec(
      html,
    )?.[0];
    expect(anchor).toBeDefined();
    expect(anchor).not.toContain('data-fixture-next-link');
  }
  expect(read.mock.calls).toEqual([[listApi + '&cursor=prior_token'], countCall]);
});

it('retains the opaque page cursor on the individual read control and omits older at the end', async () => {
  read.mockResolvedValueOnce({ items: [{ ...row, id: ownUnread, read: false }], nextCursor: null });
  const html = renderToStaticMarkup(
    await compiled.default({
      searchParams: Promise.resolve({ tab: 'security', cursor: 'prior_token' }),
    }),
  );
  expect(html).toContain('data-fixture-cursor="prior_token"');
  expect(html).not.toContain(en.notifications.older);
  expect(html).toContain(en.notifications.latest);
});

it('never transfers a cursor between category links', async () => {
  read.mockResolvedValueOnce({ items: [], nextCursor: 'older_token' });
  const html = renderToStaticMarkup(
    await compiled.default({
      searchParams: Promise.resolve({ tab: 'security', cursor: 'prior_token' }),
    }),
  );
  expect(html).toContain('href="/notifications?tab=mentions"');
  expect(html).not.toContain('tab=mentions&amp;cursor=');
});

it('offers the latest page without reading an invalid repeated cursor', async () => {
  const html = renderToStaticMarkup(
    await compiled.default({
      searchParams: Promise.resolve({ tab: 'security', cursor: ['a', 'b'] }),
    }),
  );
  expect(html).toContain(en.notifications.invalidPage);
  expect(html).toContain(en.notifications.latest);
  expect(read).not.toHaveBeenCalled();
});

it('never replaces an unavailable older page with the legacy first page', async () => {
  read.mockRejectedValueOnce(new ApiError(404, undefined, 'Missing page'));
  const html = renderToStaticMarkup(
    await compiled.default({
      searchParams: Promise.resolve({ tab: 'security', cursor: 'prior_token' }),
    }),
  );
  expect(html).toContain('Missing page');
  expect(html).not.toContain(ownUnread);
  expect(read.mock.calls).toEqual([[listApi + '&cursor=prior_token'], countCall]);
});

it('supports the legacy first page only on a missing additive endpoint', async () => {
  read.mockRejectedValueOnce(new ApiError(404, undefined, 'Missing page'));
  read.mockResolvedValueOnce({ unread: 2 });
  read.mockResolvedValueOnce([{ ...row, id: ownUnread, read: false }]);
  const html = renderToStaticMarkup(
    await compiled.default({ searchParams: Promise.resolve({ tab: 'security' }) }),
  );
  expect(html).toContain(ownUnread);
  expect(html).not.toContain(en.notifications.older);
  expect(read.mock.calls).toEqual([
    [listApi],
    countCall,
    ['/api/v1/notifications?limit=30&tab=SECURITY'],
  ]);
});

it('uses accurate message and private community invite descriptions, with the owned tray rather than private target IDs', async () => {
  const conversation = '0191bedb-95c0-7000-8000-000000000021';
  const privateCommunity = '0191bedb-95c0-7000-8000-000000000022';
  const rows = [
    {
      ...row,
      id: ownUnread,
      read: false,
      category: 'MESSAGE_REQUEST_ACCEPTED',
      targetType: 'CONVERSATION',
      targetId: conversation,
    },
    {
      ...row,
      id: ownRead,
      read: false,
      category: 'COMMUNITY_INVITE',
      targetType: 'COMMUNITY',
      targetId: privateCommunity,
    },
    {
      ...row,
      id: outOfTab,
      read: false,
      category: 'COMMUNITY_JOIN_REQUEST',
      targetType: 'COMMUNITY',
      targetId: privateCommunity,
    },
  ];
  read.mockResolvedValueOnce({ items: rows });
  const page = await compiled.default({ searchParams: Promise.resolve({}) });
  const html = renderToStaticMarkup(page);
  expect(html).toContain('Someone accepted your message request');
  expect(html).toContain('Someone invited you to a community');
  expect(html).toContain('Someone asked to join a community');
  expect(html).toContain(`href="/messages/${conversation}"`);
  const invite = new RegExp(
    `<a[^>]*href="/communities/invites"[^>]*aria-describedby="notification-description-${ownRead}"[^>]*>`,
  ).exec(html)?.[0];
  expect(invite).toContain('data-fixture-no-prefetch="true"');
  expect(html.match(/href="\/communities\/invites"/g)).toHaveLength(1);
  expect(html).not.toContain(privateCommunity);
  expect(read.mock.calls).toEqual([['/api/v1/notifications/page?limit=20'], countCall]);
});

it('renders current authorized event and page activity, never claims a reminder is a start time', async () => {
  const eventId = '0191bedb-95c0-7000-8000-000000000010';
  const pageId = '0191bedb-95c0-7000-8000-000000000011';
  const deniedEventId = '0191bedb-95c0-7000-8000-000000000012';
  const base = { ...row, read: false };
  read
    .mockResolvedValueOnce({
      items: [
        {
          ...base,
          id: ownUnread,
          category: 'EVENT_INVITE',
          targetType: 'EVENT',
          targetId: eventId,
        },
        {
          ...base,
          id: ownRead,
          category: 'EVENT_REMINDER',
          targetType: 'EVENT',
          targetId: deniedEventId,
        },
        { ...base, id: outOfTab, category: 'PAGE_ACTIVITY', targetType: 'PAGE', targetId: pageId },
      ],
    })
    .mockResolvedValueOnce({ unread: 3 })
    .mockResolvedValueOnce({ id: eventId, title: 'Synthetic event', state: 'SCHEDULED' })
    .mockRejectedValueOnce(new Error('withheld'))
    .mockResolvedValueOnce({ id: pageId, state: 'PUBLISHED', viewerRole: 'ADMIN' });
  const html = renderToStaticMarkup(await compiled.default({ searchParams: Promise.resolve({}) }));
  expect(read.mock.calls).toEqual([
    ['/api/v1/notifications/page?limit=20'],
    countCall,
    [`/api/v1/events/${eventId}`],
    [`/api/v1/events/${deniedEventId}`],
    [`/api/v1/pages/${pageId}`],
  ]);
  expect(html).toContain('Someone invited you to an event');
  expect(html).toContain('There is an update about an event');
  expect(html).toContain('New activity on a page');
  expect(html).not.toContain('starts soon');
  expect(html).toContain(`href="/e/${eventId}"`);
  expect(html).toContain(`href="/pages/${pageId}"`);
  expect(html).not.toContain(deniedEventId);
});

it.each([true, false])(
  'groups reactions only when the complete actor sample is currently visible (%s)',
  async (bothVisible) => {
    const actor = '0191bedb-95c0-7000-8000-000000000020';
    const other = '0191bedb-95c0-7000-8000-000000000021';
    const targetId = '0191bedb-95c0-7000-8000-000000000022';
    const groupId = '0191bedb-95c0-7000-8000-000000000023';
    read
      .mockResolvedValueOnce({
        items: [
          {
            ...row,
            id: ownUnread,
            category: 'REACTION',
            targetType: 'POST',
            targetId,
            actorId: actor,
            groupId,
            read: false,
          },
        ],
      })
      .mockResolvedValueOnce({ unread: 1 })
      .mockResolvedValueOnce({
        id: groupId,
        category: 'REACTION',
        targetType: 'POST',
        targetId,
        actorCount: 2,
        recentActorIds: [actor, other],
        lastAt: row.createdAt,
      });
    hydratePeople.mockResolvedValueOnce(
      new Map<string, { userId: string; displayName: string }>([
        [actor, { userId: actor, displayName: 'Visible fixture' }],
        ...(bothVisible
          ? [[other, { userId: other, displayName: 'Second fixture' }] as const]
          : []),
      ]),
    );
    const html = renderToStaticMarkup(
      await compiled.default({ searchParams: Promise.resolve({}) }),
    );
    expect(hydratePeople).toHaveBeenCalledOnce();
    expect(new Set(hydratePeople.mock.calls[0]?.[0])).toEqual(new Set([actor, other]));
    if (bothVisible) {
      expect(html).toContain('Visible fixture and 1 other reacted to your post');
    } else {
      expect(html).toContain('Visible fixture reacted to your post');
      expect(html).not.toContain('and 1 other');
    }
    expect(html).not.toContain(other);
    expect(html).not.toContain('Second fixture');
  },
);

it.each([NaN, -1, 2.5, '2', undefined])(
  'malformed native unread count is unknown, retains exact authorized tray %#',
  async (unread) => {
    read
      .mockResolvedValueOnce({ items: [{ ...row, id: ownUnread, read: false }] })
      .mockResolvedValueOnce({ unread });
    const html = renderToStaticMarkup(
      await compiled.default({ searchParams: Promise.resolve({ tab: 'security' }) }),
    );
    expect(html).toContain(en.notifications.unreadCountUnavailable);
    expect(html).toContain(ownUnread);
    expect(html).not.toContain(`>${en.notifications.markAllRead}</button>`);
    expect(read.mock.calls).toEqual([[listApi], countCall]);
  },
);
