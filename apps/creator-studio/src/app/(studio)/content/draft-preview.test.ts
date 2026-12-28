import { expect, it } from 'vitest';
import { draftPreview } from './draft-preview';
import type { OwnedMediaChoice } from './owned-media';
const media: OwnedMediaChoice[] = [
  {
    assetId: '00000000-0000-4000-8000-000000000010',
    kind: 'VIDEO',
    sourceCursor: 'private-cursor',
    thumbnail: 'https://example.invalid/signed',
    altText: 'Synthetic video',
  },
  {
    assetId: '00000000-0000-4000-8000-000000000011',
    kind: 'IMAGE',
    sourceCursor: null,
    thumbnail: 'https://example.invalid/signed2',
  },
];
const draft = {
  body: 'Synthetic local draft',
  identity: 'Personal account',
  audience: 'Only me',
  asPage: false,
  scheduling: false,
  scheduleInstant: '',
  selected: media,
  poll: null,
  pollLimit: 6,
  privacy: { replySettings: 'FRIENDS' as const, allowReshare: false },
  placeName: 'Synthetic plaza',
  blocked: false,
};
it('projects current local metadata only, preserves selected order and excludes URLs/IDs/cursors', () => {
  const view = draftPreview(draft);
  expect(view.attachments).toEqual([
    { label: 'Video', altText: 'Synthetic video' },
    { label: 'Image' },
  ]);
  expect(view.reply).toBe('Friends');
  expect(view.sharing).toBe('Not allowed');
  expect(view.place).toBe('Synthetic plaza');
  for (const secret of [media[0]!.assetId, 'private-cursor', 'example.invalid'])
    expect(JSON.stringify(view)).not.toContain(secret);
});
it('shows unresolved schedule, incompatible page reply and incomplete poll as review rather than certain', () => {
  const view = draftPreview({
    ...draft,
    asPage: true,
    scheduling: true,
    blocked: true,
    poll: { question: '', options: ['', ''], multipleChoice: false, durationSeconds: 86400 },
  });
  expect(view).toMatchObject({
    timing: 'Scheduled time needs review',
    reply: 'Reply setting needs review',
    poll: null,
    pollIncomplete: true,
    blocked: true,
  });
});
