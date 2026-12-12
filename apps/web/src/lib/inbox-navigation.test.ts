import { expect, it } from 'vitest';
import {
  canonicalInboxBefore,
  conversationFromInboxHref,
  inboxReturnHref,
} from './inbox-navigation';

const inboxBefore = '2028-02-29T05:06:07.000000127Z';
const historyBefore = '2028-02-28T05:06:07.123456Z';
const conversation = '0191bedb-95c0-7000-8000-000000000021';

it('preserves server Instant fractions without reformatting the inbox position', () => {
  expect(canonicalInboxBefore(inboxBefore)).toBe(inboxBefore);
  expect(canonicalInboxBefore('2026-12-12T08:30:00Z')).toBe('2026-12-12T08:30:00Z');
  expect(inboxReturnHref(inboxBefore)).toBe(`/messages?before=${encodeURIComponent(inboxBefore)}`);
});

it('keeps conversation history position separate from the fixed inbox return position', () => {
  const href = conversationFromInboxHref(conversation, inboxBefore, historyBefore);
  const url = new URL(href, 'https://fixture.invalid');
  expect(url.pathname).toBe(`/messages/${conversation}`);
  expect([...url.searchParams.entries()]).toEqual([
    ['before', historyBefore],
    ['inboxBefore', inboxBefore],
  ]);
  expect(conversationFromInboxHref(conversation, inboxBefore)).toBe(
    `/messages/${conversation}?inboxBefore=${encodeURIComponent(inboxBefore)}`,
  );
});

it.each([
  null,
  '',
  [inboxBefore, inboxBefore],
  'not-an-instant',
  '2026-02-29T00:00:00Z',
  '2026-12-12T24:00:00Z',
  '2026-12-12T08:30:00.1234567891Z',
  '2026-12-12T08:30:00+01:00',
  '2026-12-12T08:30:00z',
])('does not carry invalid or noncanonical context %j into either route', (value) => {
  expect(canonicalInboxBefore(value)).toBeUndefined();
  expect(inboxReturnHref(value)).toBe('/messages');
  expect(conversationFromInboxHref(conversation, value)).toBe(`/messages/${conversation}`);
});
