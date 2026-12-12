import type { PostView } from '@/lib/types';

export type EditFields = Pick<PostView, 'body' | 'entities' | 'editedAt' | 'feeling'> & {
  locationName?: string;
};

export function postEditFields(post: PostView): EditFields {
  return {
    body: post.body,
    entities: post.entities.map(({ kind, start, end, hashtag, url, resolved }) => ({
      kind,
      start,
      end,
      resolved,
      ...(kind === 'HASHTAG' ? { hashtag } : {}),
      ...(kind === 'LINK' ? { url } : {}),
    })),
    editedAt: post.editedAt,
    feeling: post.feeling,
    locationName: post.location?.name ?? post.locationName,
  };
}
