import { getT } from '@/i18n/server';
import {
  SkeletonComposer,
  SkeletonPage,
  SkeletonPostCards,
  SkeletonTabs,
} from '@/app/_ui/skeletons';

/** Feed skeleton: the composer, the feed tabs, then three post cards — the real page's order and geometry. */
export default async function FeedLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.feed')}>
      <SkeletonComposer />
      <SkeletonTabs count={3} />
      <SkeletonPostCards count={3} />
    </SkeletonPage>
  );
}
