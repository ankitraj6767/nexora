import { expect, it } from 'vitest';
import { readPostPrivacyLabel } from './post-privacy-read';

const authorId = '00000000-0000-4000-8000-000000000001';
const pageId = '00000000-0000-4000-8000-000000000002';
it.each([
  ['EVERYONE', 'Anyone who can view'],
  ['FOLLOWERS', 'Followers'],
  ['FRIENDS', 'Friends'],
  ['MENTIONED', 'People mentioned in the post'],
  ['NO_ONE', 'No other people'],
])('describes exact personal %s and both stored boolean settings', (replySettings, label) => {
  expect(readPostPrivacyLabel({ authorId, replySettings, allowReshare: true })).toBe(
    'Reply setting: ' + label + '. Reshare setting: Allowed.',
  );
  expect(readPostPrivacyLabel({ authorId, replySettings, allowReshare: false })).toBe(
    'Reply setting: ' + label + '. Reshare setting: Not allowed.',
  );
});
it.each(['FOLLOWERS', 'FRIENDS'])(
  'page legacy %s never implies page followers/friends',
  (replySettings) => {
    const page = {
      authorId: null,
      authorPage: { pageId, name: 'Synthetic' },
      replySettings,
      allowReshare: false,
    };
    expect(readPostPrivacyLabel(page)).toBe(
      'Reply setting: Legacy account-relationship setting (not page followers or friends). Reshare setting: Not allowed.',
    );
    expect(readPostPrivacyLabel({ ...page, authorPage: null })).toBe(
      'Reply setting: Account relationship scope unavailable. Reshare setting: Not allowed.',
    );
    expect(readPostPrivacyLabel({ ...page, authorId })).toContain(
      'Account relationship scope unavailable',
    );
  },
);
it.each([
  {},
  { replySettings: 'EVERYONE' },
  { allowReshare: true },
  { replySettings: 'unknown', allowReshare: true },
  { replySettings: 'EVERYONE', allowReshare: 'false' },
])('malformed or absent fields never inferred as defaults', (raw) => {
  expect(readPostPrivacyLabel(raw)).toBe('Reply and reshare settings unavailable.');
});
