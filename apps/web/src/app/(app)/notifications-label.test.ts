import * as React from 'react';
import { createElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { compileFunction } from 'node:vm';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import * as unread from '@/lib/notification-unread';
import * as reconciler from './notification-badge-reconciler';
import {
  badgeReadFromReceipt,
  initialBadge,
  nativeUnreadCount,
  realtimeBadge,
  reconcileBadge,
  serverBadge,
  unreadCount,
} from '@/lib/notification-unread';

const output = ts.transpileModule(
  readFileSync(new URL('./NotificationsLabel.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
type Components = typeof import('./NotificationsLabel');
const components = {} as Components;
const load = compileFunction(output, ['exports', 'require']) as (
  exports: Components,
  require: (name: string) => unknown,
) => void;
load(components, (name) => {
  const dependencies: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    './RealtimeProvider': { useRealtimeEvents: () => 'offline' },
    '@/i18n/client': {
      useT: () => (key: string, values?: { count: number }) =>
        values ? `${key}:${values.count}` : key,
    },
    '@/lib/notification-unread': unread,
    './notification-badge-reconciler': reconciler,
  };
  if (!(name in dependencies)) throw new Error('Unexpected badge fixture dependency');
  return dependencies[name];
});
const { NotificationsBadgeProvider, NotificationsLabel } = components;
const owner = '0191bedb-95c0-7000-8000-000000000001';
const other = '0191bedb-95c0-7000-8000-000000000002';
const notify = (state: ReturnType<typeof initialBadge>, unread: unknown) =>
  realtimeBadge(state, { type: 'NOTIFICATION', ch: `user:${owner}`, d: { unreadCount: unread } });

it('updates from newly received server count, including zero, after a newer realtime projection', () => {
  let badge = initialBadge(owner, 4);
  expect(badge.count).toBe(4);
  badge = notify(badge, 6);
  expect(badge.count).toBe(6);
  badge = serverBadge(badge, 0);
  expect(badge).toMatchObject({ count: 0, freshness: 'confirmed' });
  badge = serverBadge(badge, 2);
  expect(badge.count).toBe(2);
  expect(serverBadge(badge, 0)).toMatchObject({ count: 0, freshness: 'confirmed' });
});

it('does not reconsider identical old server props or unrelated/foreign realtime events', () => {
  const badge = notify(initialBadge(owner, 2), 110);
  expect(serverBadge(badge, 2)).toBe(badge);
  expect(realtimeBadge(badge, { type: 'TYPING', ch: `user:${owner}`, d: { unreadCount: 0 } })).toBe(
    badge,
  );
  expect(
    realtimeBadge(badge, { type: 'NOTIFICATION', ch: `user:${other}`, d: { unreadCount: 0 } }),
  ).toBe(badge);
  expect(realtimeBadge(badge, { type: 'NOTIFICATION', d: { unreadCount: 0 } })).toBe(badge);
  expect(notify(badge, '0')).toMatchObject({ count: 110, freshness: 'unavailable' });
});

it('accepts a later valid realtime event after a changed server count', () => {
  const state = serverBadge(initialBadge(owner, 2), 1);
  expect(state.count).toBe(1);
  expect(notify(state, 3)).toMatchObject({ count: 3, freshness: 'confirmed' });
});

it('distinguishes missing server count and last-known count from an exact zero', () => {
  const idle = initialBadge(owner, null);
  expect(idle).toMatchObject({ count: null, freshness: 'unavailable' });
  const confirmed = serverBadge(idle, 4);
  const newer = notify(confirmed, 7);
  const unavailable = serverBadge(newer, null);
  expect(unavailable).toMatchObject({ count: 7, freshness: 'unavailable' });
  expect(serverBadge(unavailable, 0)).toMatchObject({ count: 0, freshness: 'confirmed' });
});

it.each([NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '9', null, undefined, {}])(
  'rejects malformed counts %# without inventing zero',
  (invalid) => {
    expect(unreadCount(invalid)).toBeNull();
    expect(nativeUnreadCount({ unread: invalid })).toBeNull();
    expect(notify(initialBadge(owner, 5), invalid)).toMatchObject({
      count: 5,
      freshness: 'unavailable',
    });
  },
);

it('never lets an older poll overwrite a newer event; exact native zero can clear last known', () => {
  const state = initialBadge(owner, 2);
  const fresh = notify(state, 5);
  expect(reconcileBadge(fresh, state.revision, { kind: 'confirmed', owner, count: 0 })).toBe(fresh);
  expect(reconcileBadge(fresh, state.revision, { kind: 'unavailable' })).toBe(fresh);
  expect(
    reconcileBadge(fresh, fresh.revision, { kind: 'confirmed', owner, count: 0 }),
  ).toMatchObject({
    count: 0,
    freshness: 'confirmed',
  });
});

it('retires count on changed authenticated receipt even after a newer event, never revives under old provider', () => {
  const state = initialBadge(owner, 4);
  const fresh = notify(state, 8);
  const retired = reconcileBadge(
    fresh,
    state.revision,
    badgeReadFromReceipt({ viewerId: other, unread: 99 }, owner),
  );
  expect(retired).toMatchObject({ owner, count: null, freshness: 'retired' });
  expect(notify(retired, 12)).toBe(retired);
  expect(serverBadge(retired, 3)).toBe(retired);
  expect(initialBadge(other, 9)).toMatchObject({ owner: other, count: 9, freshness: 'confirmed' });
  expect(badgeReadFromReceipt({ viewerId: owner, unread: 0 }, owner)).toEqual({
    kind: 'confirmed',
    owner,
    count: 0,
  });
  expect(badgeReadFromReceipt({ viewerId: owner, unread: -1 }, owner)).toEqual({
    kind: 'unavailable',
  });
  expect(badgeReadFromReceipt({ unread: 99 }, owner)).toEqual({ kind: 'unavailable' });
});

function render(initial: number | null) {
  return renderToStaticMarkup(
    jsx(NotificationsBadgeProvider, {
      owner,
      initial,
      children: [
        createElement(NotificationsLabel, { key: 'rail', label: 'Notifications' }),
        createElement(NotificationsLabel, { key: 'bar', label: 'Notifications' }),
      ],
    }),
  );
}

it('one shared projection renders equal accessible rail and bar counts, with cap and explicit unknown', () => {
  const positive = render(110);
  expect(positive.match(/data-testid="unread-badge"/g)).toHaveLength(2);
  expect(positive.match(/99\+/g)).toHaveLength(2);
  expect(positive.match(/nav.unread:110/g)).toHaveLength(2);
  expect(render(0)).not.toContain('data-unread-state');
  const unknown = render(null);
  expect(unknown).not.toContain('data-testid="unread-badge"');
  expect(unknown.match(/data-unread-state="unavailable"/g)).toHaveLength(2);
  expect(unknown).toContain('nav.unreadUnavailable');
});
