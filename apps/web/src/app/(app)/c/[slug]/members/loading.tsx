import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows } from '@/app/_ui/skeletons';

/** Community roster: back link, name and count, then member rows with their role control. */
export default async function CommunityMembersLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.members')}>
      <SkeletonHeader lead />
      <SkeletonRows count={6} action />
    </SkeletonPage>
  );
}
