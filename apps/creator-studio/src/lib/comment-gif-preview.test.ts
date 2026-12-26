import { expect, it } from 'vitest';
import { checkedCommentGif } from './comment-gif-preview';
const now = Date.parse('2026-12-26T00:00:00Z');
const original = {
  variant: 'ORIGINAL',
  url: 'https://media.example.test/comment.gif?sig=synthetic',
  expiresAt: '2026-12-26T00:15:00Z',
  contentType: 'image/gif',
};
const gif = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'GIF',
  status: 'READY',
  contentType: 'image/gif',
  altText: 'Synthetic description',
  renditions: [{ ...original, variant: 'THUMB', contentType: 'image/png' }, original],
};
it('only exact animated original rendition is reviewable, never flattened thumbnail', () => {
  expect(checkedCommentGif(gif, undefined, false, now)).toEqual({
    status: 'available',
    url: original.url,
    expiresAt: original.expiresAt,
    altText: gif.altText,
  });
  expect(
    checkedCommentGif({ ...gif, renditions: gif.renditions.slice(0, 1) }, undefined, false, now),
  ).toEqual({ status: 'unavailable' });
  expect(checkedCommentGif(undefined, undefined, false, now)).toBeUndefined();
  expect(checkedCommentGif(gif, undefined, true, now)).toBeUndefined();
  expect(checkedCommentGif(gif, true, false, now)).toEqual({ status: 'unavailable' });
  expect(checkedCommentGif(undefined, true, false, now)).toEqual({ status: 'unavailable' });
});
it.each([
  { ...gif, kind: 'IMAGE' },
  { ...gif, status: 'PROCESSING' },
  { ...gif, contentType: 'image/png' },
  { ...gif, id: 'bad' },
  { ...gif, renditions: [original, original] },
  { ...gif, renditions: [{ ...original, contentType: 'image/png' }] },
  { ...gif, renditions: [{ ...original, expiresAt: '2026-12-26T00:00:00Z' }] },
  { ...gif, renditions: [{ ...original, url: 'javascript:alert(1)' }] },
  { ...gif, renditions: [{ ...original, url: 'https://user:password@media.example.test/a.gif' }] },
  { ...gif, renditions: [{ ...original, url: 'https://media.example.test/a.gif#other' }] },
])('malformed, expired or unsupported never becomes reviewable %j', (raw) => {
  expect(checkedCommentGif(raw, undefined, false, now)).toEqual({ status: 'unavailable' });
});
