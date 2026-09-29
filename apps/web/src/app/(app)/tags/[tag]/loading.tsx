import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonPostCards } from '@/app/_ui/skeletons';

/** Hashtag skeleton: the tag with its Follow control, then post cards. */
export default async function TagLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.tag')}>
      <SkeletonHeader lead action />
      <SkeletonPostCards count={3} />
    </SkeletonPage>
  );
}
