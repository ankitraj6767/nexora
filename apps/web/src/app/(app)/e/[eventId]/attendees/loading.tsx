import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows, SkeletonTabs } from '@/app/_ui/skeletons';

/** Event attendees: back link and title, the response tabs, then person rows. */
export default async function EventAttendeesLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.attendees')}>
      <SkeletonHeader back />
      <SkeletonTabs count={3} />
      <SkeletonRows count={6} />
    </SkeletonPage>
  );
}
