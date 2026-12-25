import { expect, it } from 'vitest';
import { resolveReactionProjection } from './message-reaction-projection';
const empty = { count: 0, own: null };
const like = { count: 1, own: 'LIKE' };
const love = { count: 1, own: 'LOVE' };
it('retains confirmed reaction through equivalent stale source render', () => {
  const snapshot = { receipt: like, previous: [empty] };
  expect(resolveReactionProjection({ ...empty }, snapshot)).toEqual({ shown: like, retire: false });
});
it('known previous confirmed action arriving late cannot clobber the latest switch', () => {
  const snapshot = { receipt: love, previous: [empty, like] };
  expect(resolveReactionProjection({ ...like }, snapshot)).toEqual({ shown: love, retire: false });
  expect(resolveReactionProjection({ ...empty }, snapshot)).toEqual({ shown: love, retire: false });
});
it('fresh acknowledgement retires receipt, subsequent genuine removal stays removed', () => {
  const snapshot = { receipt: love, previous: [empty, like] };
  expect(resolveReactionProjection({ ...love }, snapshot)).toEqual({ shown: love, retire: true });
  expect(resolveReactionProjection(empty, null)).toEqual({ shown: empty, retire: false });
});
it('changed authoritative own reaction or aggregate count retires prior overlay', () => {
  const snapshot = { receipt: love, previous: [empty, like] };
  const current = { count: 4, own: 'SUPPORT' };
  expect(resolveReactionProjection(current, snapshot)).toEqual({ shown: current, retire: true });
});
