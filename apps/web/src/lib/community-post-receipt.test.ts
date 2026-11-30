import { describe, expect, it } from 'vitest';
import { communityPostReceipt, receiptPosts } from './community-post-receipt';
import type { PostView } from './types';

const scope = {
  communityId: '00000000-0000-4000-8000-000000000001',
  authorId: '00000000-0000-4000-8000-000000000002',
  newestPageAvailable: true,
};
const posted: PostView = {
  id: '00000000-0000-4000-8000-000000000003',
  communityId: scope.communityId,
  authorId: scope.authorId,
  kind: 'TEXT',
  body: 'Synthetic confirmed post',
  audience: 'PUBLIC',
  replySettings: 'EVERYONE',
  allowReshare: true,
  entities: [],
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
  canReply: true,
  isOwn: true,
  createdAt: '2026-11-30T12:00:00Z',
  state: 'PUBLISHED',
  pendingApproval: false,
};
const held: PostView = { ...posted, pendingApproval: true, state: 'PENDING_APPROVAL' };
const empty = new Set<string>();

describe('community composer receipt', () => {
  it('accepts the server-authored published post; a held response returns no post material', () => {
    expect(communityPostReceipt(posted, scope.communityId)).toEqual({
      pendingApproval: false,
      publishedPost: posted,
    });
    expect(communityPostReceipt(held, scope.communityId)).toEqual({ pendingApproval: true });
  });

  it('never claims success for another community, another author’s view, unknown state or partial reply', () => {
    for (const response of [
      null,
      undefined,
      { ...posted, communityId: 'elsewhere' },
      { ...posted, isOwn: false },
      { ...posted, authorId: undefined },
      { ...posted, state: undefined },
      { ...posted, pendingApproval: true },
      { ...held, pendingApproval: false },
      { ...posted, body: undefined },
      { ...posted, id: '' },
    ]) {
      expect(communityPostReceipt(response, scope.communityId)).toBeNull();
    }
  });

  it('bridges the exact current author while a fresh list is missing the committed card', () => {
    expect(receiptPosts([posted], scope, empty)).toEqual([posted]);
    expect(receiptPosts([posted], scope, new Set([posted.id]))).toEqual([]);
    expect(receiptPosts([posted], { ...scope, newestPageAvailable: false }, empty)).toEqual([]);
    expect(receiptPosts([posted], { ...scope, authorId: 'different' }, empty)).toEqual([]);
    expect(receiptPosts([posted], { ...scope, communityId: 'different' }, empty)).toEqual([]);
    expect(receiptPosts([held], scope, empty)).toEqual([]);
  });
});
