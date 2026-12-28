import { expect, it } from 'vitest';
import type { PostView } from '@/lib/types';
import {
  canonicalQuote,
  exactReshareReceipt,
  matchesReshareSummary,
  shareTargetOriginal,
  shareProfileHandle,
} from './post-reshare-receipt';
const actor = '11111111-1111-4111-8111-111111111111',
  target = '22222222-2222-4222-8222-222222222222',
  root = '33333333-3333-4333-8333-333333333333',
  created = '44444444-4444-4444-8444-444444444444';
const base = {
  id: target,
  kind: 'TEXT',
  allowReshare: true,
  state: 'PUBLISHED',
  pendingApproval: false,
} as PostView;
const scope = { viewerId: actor, postId: target, originalId: target, audience: 'PRIVATE' as const };
const repost = {
  id: created,
  kind: 'REPOST',
  authorId: actor,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  audience: 'PUBLIC',
  originalPost: { id: target, unavailable: false },
};
it('current selected visible post, plain repost collapses only an exact currently visible root; quote retains immediate target', () => {
  expect(shareTargetOriginal(base, target, 'REPOST')).toBe(target);
  const shared = { ...base, kind: 'REPOST', originalPost: { id: root, unavailable: false } };
  expect(shareTargetOriginal(shared, target, 'REPOST')).toBe(root);
  expect(shareTargetOriginal(shared, target, 'QUOTE')).toBe(target);
  expect(
    shareTargetOriginal(
      { ...shared, originalPost: { id: root, unavailable: true } },
      target,
      'REPOST',
    ),
  ).toBeNull();
  expect(shareTargetOriginal({ ...base, allowReshare: false }, target, 'QUOTE')).toBeNull();
  expect(shareTargetOriginal({ ...base, state: 'SCHEDULED' }, target, 'QUOTE')).toBeNull();
});
it('plain existing can have earlier broader or custom stored audience, and archived state is not republished', () => {
  expect(exactReshareReceipt(repost, scope)).toEqual({
    postId: created,
    originalId: target,
    kind: 'REPOST',
    audience: 'PUBLIC',
    archived: false,
  });
  expect(
    exactReshareReceipt(
      { ...repost, audience: 'CUSTOM', archivedAt: '2026-12-28T00:00:00Z' },
      scope,
    ),
  ).toMatchObject({ audience: 'CUSTOM', archived: true });
  expect(exactReshareReceipt({ ...repost, archivedAt: 'bad' }, scope)).toBeNull();
});
it.each([
  null,
  {},
  { ...repost, id: target },
  { ...repost, authorId: root },
  { ...repost, isOwn: false },
  { ...repost, authorPage: { id: root } },
  { ...repost, communityId: root },
  { ...repost, body: 'wrong' },
  { ...repost, state: 'SCHEDULED' },
  { ...repost, originalPost: { id: root, unavailable: false } },
  { ...repost, originalPost: { id: target, unavailable: true } },
  { ...repost, audience: 'unknown' },
])('malformed/current association or owner mismatch never confirms %j', (value) =>
  expect(exactReshareReceipt(value, scope)).toBeNull(),
);
it('quote exact body and actual narrower audience; never accept a wider or archived quote', () => {
  const quote = { ...repost, kind: 'QUOTE', body: 'Exact\n\nquote', audience: 'FRIENDS' };
  const desired = { ...scope, audience: 'PUBLIC' as const, body: 'Exact\n\nquote' };
  const receipt = exactReshareReceipt(quote, desired);
  expect(receipt).toMatchObject({ kind: 'QUOTE', audience: 'FRIENDS', archived: false });
  expect(matchesReshareSummary(receipt, desired)).toBe(true);
  expect(exactReshareReceipt(quote, { ...desired, audience: 'PRIVATE' })).toBeNull();
  expect(exactReshareReceipt({ ...quote, body: 'different' }, desired)).toBeNull();
  expect(exactReshareReceipt({ ...quote, archivedAt: '2026-12-28T00:00:00Z' }, desired)).toBeNull();
});
it('native and established web body normalization, no arbitrary CRLF rewriting', () => {
  expect(canonicalQuote('  Exact\n\n\nquote \u001c ')).toBe('Exact\n\nquote');
  expect(canonicalQuote(' \u001c ')).toBe('');
  expect(canonicalQuote('  one\r\ntwo  ')).toBe('one\r\ntwo');
  expect(shareProfileHandle('fixture.user')).toBe(true);
  expect(shareProfileHandle('../other')).toBe(false);
});
