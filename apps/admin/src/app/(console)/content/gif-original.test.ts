import { expect, it } from 'vitest';
import { currentGifOriginal } from './gif-original';
const now = Date.parse('2026-12-26T12:00:00Z');
const original = {
  variant: 'ORIGINAL',
  contentType: 'image/gif',
  expiresAt: '2026-12-26T12:01:00Z',
  url: 'https://media.example.test/animation.gif?sig=synthetic',
};
const item = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'GIF',
  status: 'READY',
  contentType: 'image/gif',
  renditions: [{ ...original, variant: 'LARGE', contentType: 'image/png' }, original],
};
it('exact authorized animated original only, not flattened size variants', () => {
  expect(currentGifOriginal(item, now)).toBe(original.url);
  expect(currentGifOriginal({ ...item, renditions: [item.renditions[0]] }, now)).toBeNull();
});
it.each([
  { ...item, id: 'bad' },
  { ...item, kind: 'IMAGE' },
  { ...item, status: 'PROCESSING' },
  { ...item, contentType: 'image/png' },
  { ...item, renditions: [original, original] },
  { ...item, renditions: [{ ...original, contentType: 'image/png' }] },
  { ...item, renditions: [{ ...original, expiresAt: '2026-12-26T12:00:00Z' }] },
  { ...item, renditions: [{ ...original, expiresAt: '2026-02-30T00:00:00Z' }] },
  { ...item, renditions: [{ ...original, url: 'javascript:alert(1)' }] },
  { ...item, renditions: [{ ...original, url: 'https://user:password@media.example.test/a.gif' }] },
  { ...item, renditions: [{ ...original, url: 'https://media.example.test/a.gif#x' }] },
])('invalid or expired original never renders %j', (raw) => {
  expect(currentGifOriginal(raw, now)).toBeNull();
});
