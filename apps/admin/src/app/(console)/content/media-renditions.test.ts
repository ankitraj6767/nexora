import { expect, it } from 'vitest';
import { currentNonGifRenditions, galleryItem } from './media-renditions';
const now = Date.parse('2026-12-26T12:00:00Z');
const expiresAt = '2026-12-26T12:01:00Z';
const large = {
  variant: 'LARGE',
  url: 'https://media.example.test/large.jpg?sig=fixture',
  contentType: 'image/jpeg',
  expiresAt,
};
const small = {
  variant: 'SMALL',
  url: 'https://media.example.test/small.jpg?sig=fixture',
  contentType: 'image/jpeg',
  expiresAt,
};
const poster = { ...large, variant: 'POSTER' };
const hls = {
  variant: 'HLS',
  url: 'https://media.example.test/master.m3u8?sig=fixture',
  contentType: 'application/vnd.apple.mpegurl',
  expiresAt,
};
const image = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'IMAGE',
  status: 'READY',
  renditions: [large, small],
};
const video = { ...image, kind: 'VIDEO', renditions: [poster, hls] };
it('exact native image uses preferred valid rendition, fallback can be valid without using expired/malformed', () => {
  expect(currentNonGifRenditions(image, now)).toEqual({
    image: { url: large.url, expiresAt },
    stream: null,
  });
  expect(
    currentNonGifRenditions(
      { ...image, renditions: [{ ...large, expiresAt: '2000-01-01T00:00:00Z' }, small] },
      now,
    ).image?.url,
  ).toBe(small.url);
  expect(
    currentNonGifRenditions({ ...image, renditions: [large, large, small] }, now).image?.url,
  ).toBe(small.url);
});
it('video only real poster and HLS native MIME; wrong stream/poster cannot masquerade', () => {
  expect(currentNonGifRenditions(video, now)).toEqual({
    image: { url: poster.url, expiresAt },
    stream: { url: hls.url, expiresAt },
  });
  expect(
    currentNonGifRenditions(
      { ...video, renditions: [large, { ...hls, contentType: 'text/html' }] },
      now,
    ),
  ).toEqual({ image: null, stream: null });
  expect(currentNonGifRenditions({ ...video, renditions: [hls] }, now)).toEqual({
    image: null,
    stream: { url: hls.url, expiresAt },
  });
});
it.each([
  { ...image, status: 'PROCESSING' },
  { ...image, kind: 'AUDIO' },
  { ...image, kind: 'DOCUMENT' },
  { ...image, kind: 'GIF' },
  { ...image, id: 'invalid' },
  { ...image, renditions: null },
  { ...image, renditions: [{ ...large, contentType: 'image/svg+xml' }] },
  { ...image, renditions: [{ ...large, contentType: 'image/gif' }] },
  { ...image, renditions: [{ ...large, url: 'javascript:alert(1)' }] },
  { ...image, renditions: [{ ...large, url: 'https://user:password@media.example.test/a.jpg' }] },
  { ...image, renditions: [{ ...large, url: 'https:media.example.test/a.jpg' }] },
  { ...image, renditions: [{ ...large, url: 'https://media.example.test/a.jpg#fragment' }] },
  { ...image, renditions: [{ ...large, expiresAt: '2026-02-30T00:00:00Z' }] },
])('unsupported/malformed/expired never renders a source %j', (value) => {
  expect(currentNonGifRenditions(value, now)).toEqual({ image: null, stream: null });
});
it('invalid metadata/array cannot crash gallery or invent numeric display', () => {
  expect(galleryItem(null)).toBeNull();
  expect(galleryItem({ ...image, altText: { bad: 'shape' } })).toBeNull();
  expect(galleryItem({ ...image, width: -1 })).toBeNull();
  expect(galleryItem({ ...image, renditions: { variant: 'LARGE' } })).toBeNull();
});
