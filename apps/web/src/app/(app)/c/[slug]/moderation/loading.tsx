import { getT } from '@/i18n/server';
import { SkeletonCards, SkeletonHeader, SkeletonPage, SkeletonTabs } from '@/app/_ui/skeletons';

/** Community moderation: the title, the queue tabs, then one card per queued item. */
export default async function CommunityModerationLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.moderation')}>
      <SkeletonHeader back lead />
      <SkeletonTabs count={3} />
      <SkeletonCards count={4} />
    </SkeletonPage>
  );
}
