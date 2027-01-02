import Link from 'next/link';
import type { PostView } from '@/lib/types';
import type { Translator } from '@/i18n/translate';
import { PostCard } from '@/app/(app)/PostCard';

export function ProfileTimelineRows({
  posts,
  available,
  tab,
  olderHref,
  paged,
  isSelf,
  anonymous,
  handle,
  t,
}: {
  posts: PostView[];
  available: boolean;
  tab: 'posts' | 'media' | 'tagged';
  olderHref?: string;
  paged: boolean;
  isSelf: boolean;
  anonymous: boolean;
  handle: string;
  t: Translator;
}) {
  return (
    <>
      {available && posts.length === 0 && !olderHref && !(tab === 'posts' && paged) ? (
        <div className="nx-card p-32 text-center">
          {tab === 'posts' ? (
            <>
              <h3 className="text-lg">
                {isSelf ? t('profile.publicPage.emptySelf') : t('profile.publicPage.emptyOther')}
              </h3>
              <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
                {isSelf
                  ? t('profile.publicPage.emptySelfBody')
                  : // Careful wording: an empty timeline here can mean "has not posted" or "has posted
                    // nothing this viewer may see", and the page genuinely cannot tell which.
                    t('profile.publicPage.emptyOtherBody', { handle })}
              </p>
            </>
          ) : (
            <>
              <h3 className="text-lg">
                {tab === 'media' ? t('profile.emptyMedia') : t('profile.emptyTagged')}
              </h3>
              <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
                {/* The same care as the timeline: empty may mean "none you can see". */}
                {tab === 'media'
                  ? t('profile.emptyMediaBody', { handle })
                  : t('profile.emptyTaggedBody', { handle })}
              </p>
            </>
          )}
        </div>
      ) : null}

      {available && posts.length === 0 && (olderHref || (tab === 'posts' && paged)) ? (
        <p className="nx-card p-32 text-center text-sm text-text-muted">{t('feed.emptyPage')}</p>
      ) : null}

      {posts.length > 0 ? (
        <ul className="space-y-16">
          {posts.map((post) => (
            <li key={post.id}>
              <PostCard post={post} interactive={!anonymous} />
            </li>
          ))}
        </ul>
      ) : null}

      {olderHref ? (
        <div className="flex justify-center py-24">
          {tab === 'posts' ? (
            <a href={olderHref} className="nx-btn-secondary">
              {t('common.showOlder')}
            </a>
          ) : (
            <Link href={olderHref} className="nx-btn-secondary">
              {t('common.showOlder')}
            </Link>
          )}
        </div>
      ) : available && paged && (posts.length > 0 || tab === 'posts') ? (
        <p className="py-24 text-center text-sm text-text-muted">{t('common.endOfList')}</p>
      ) : null}
    </>
  );
}
