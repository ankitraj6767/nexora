import { expect, it } from 'vitest';
import { checkedPostMedia } from './post-media-preview';
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const now = Date.parse('2026-12-26T00:00:00Z');
const rendition = {
  variant: 'MEDIUM',
  url: 'https://synthetic.example/photo?signature=fixture',
  expiresAt: '2026-12-26T00:05:00Z',
  contentType: 'image/jpeg',
};
const asset = {
  id,
  kind: 'IMAGE',
  status: 'READY',
  altText: 'Synthetic image description',
  renditions: [rendition],
};
it('native attached current ID only, unexpired image rendition exact, no synthetic data fetched', () => {
  expect(checkedPostMedia([asset], now)).toEqual({
    status: 'ready',
    items: [
      { id, kind: 'IMAGE', status: 'READY', altText: asset.altText, previewUrl: rendition.url },
    ],
  });
});
it.each([
  { ...rendition, expiresAt: '2026-12-25T23:59:59Z' },
  { ...rendition, expiresAt: null },
  { ...rendition, url: 'javascript:synthetic' },
  { ...rendition, url: 'https://user@synthetic.example/photo' },
  { ...rendition, url: 'https://synthetic.example/photo#fragment' },
  { ...rendition, contentType: 'text/html' },
  { ...rendition, url: 'https://synthetic.example/photo"quoted' },
])(
  'expired or incompatible unsafe rendition not shown, attached identity retained %j',
  (preview) => {
    expect(checkedPostMedia([{ ...asset, renditions: [preview] }], now)).toEqual({
      status: 'ready',
      items: [{ id, kind: 'IMAGE', status: 'READY', altText: asset.altText }],
    });
  },
);
it('video poster only, HLS URI never autoshow; unsupported audio/doc no image', () => {
  const video = {
    ...asset,
    kind: 'VIDEO',
    renditions: [
      { ...rendition, variant: 'HLS', contentType: 'application/vnd.apple.mpegurl' },
      { ...rendition, variant: 'POSTER' },
    ],
  };
  expect(checkedPostMedia([video], now)).toMatchObject({
    status: 'ready',
    items: [{ id, kind: 'VIDEO', previewUrl: rendition.url }],
  });
  const audio = {
    ...asset,
    kind: 'AUDIO',
    id: other,
    renditions: [{ ...rendition, variant: 'ORIGINAL', contentType: 'audio/mpeg' }],
  };
  expect(checkedPostMedia([audio], now)).toEqual({
    status: 'ready',
    items: [{ id: other, kind: 'AUDIO', status: 'READY', altText: asset.altText }],
  });
});
it('explicit actual processing and failure, missing/duplicate/corrupt attachments unavailable vs genuine empty', () => {
  expect(
    checkedPostMedia(
      [
        { ...asset, status: 'PROCESSING', renditions: [] },
        { ...asset, id: other, status: 'REJECTED', renditions: [] },
      ],
      now,
    ),
  ).toMatchObject({
    status: 'ready',
    items: [
      { id, status: 'PROCESSING' },
      { id: other, status: 'REJECTED' },
    ],
  });
  for (const raw of [
    null,
    undefined,
    [asset, asset],
    [{ ...asset, id: 'bad' }],
    [{ ...asset, status: 'UNKNOWN' }],
    [{ ...asset, status: 'PROCESSING' }],
  ])
    expect(checkedPostMedia(raw, now)).toEqual({ status: 'unavailable' });
  expect(checkedPostMedia([], now)).toEqual({ status: 'ready', items: [] });
});
