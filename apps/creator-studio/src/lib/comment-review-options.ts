import type { PrivacyLevel } from './types';

interface ReviewOption {
  value: PrivacyLevel;
  label: string;
}

const options: readonly ReviewOption[] = [
  { value: 'NO_ONE', label: 'Don’t hold by audience' },
  { value: 'FOLLOWERS', label: 'Hold comments from people who don’t follow you' },
  { value: 'FRIENDS', label: 'Hold comments from people who aren’t your friends' },
  {
    value: 'FRIENDS_OF_FRIENDS',
    label: 'Hold comments from people outside your friends and theirs',
  },
  { value: 'CLOSE_FRIENDS', label: 'Hold comments from everyone except close friends' },
];

/** EVERYONE already trusts every audience. Keep a legacy value intact without offering a duplicate. */
export function commentReviewOptions(current: PrivacyLevel): readonly ReviewOption[] {
  if (current !== 'EVERYONE') {
    return options;
  }
  return [...options, { value: 'EVERYONE', label: 'Don’t hold by audience (existing setting)' }];
}
