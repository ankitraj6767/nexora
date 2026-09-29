import { getT } from '@/i18n/server';
import { SkeletonCards, SkeletonHeader, SkeletonPage, SkeletonTabs } from '@/app/_ui/skeletons';

/** Notifications skeleton: the title with "Mark all read", the filter tabs, then one card per notification. */
export default async function NotificationsLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.notifications')}>
      <SkeletonHeader action />
      <SkeletonTabs count={4} />
      <SkeletonCards count={5} />
    </SkeletonPage>
  );
}
