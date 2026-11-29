import { describe, expect, it } from 'vitest';
import { commentReviewOptions } from './comment-review-options';

describe('comment review audience options', () => {
  it('offers only distinct audience behavior for a new setting', () => {
    expect(commentReviewOptions('NO_ONE').map(({ value }) => value)).toEqual([
      'NO_ONE',
      'FOLLOWERS',
      'FRIENDS',
      'FRIENDS_OF_FRIENDS',
      'CLOSE_FRIENDS',
    ]);
    expect(commentReviewOptions('FRIENDS').some(({ value }) => value === 'EVERYONE')).toBe(false);
  });

  it('accurately represents a saved EVERYONE without converting that value', () => {
    expect(commentReviewOptions('EVERYONE').find(({ value }) => value === 'EVERYONE')).toEqual({
      value: 'EVERYONE',
      label: 'Don’t hold by audience (existing setting)',
    });
    expect(commentReviewOptions('NO_ONE').find(({ value }) => value === 'NO_ONE')?.label).toBe(
      'Don’t hold by audience',
    );
  });
});
