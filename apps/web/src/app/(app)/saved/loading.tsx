import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonPostCards } from '@/app/_ui/skeletons';

/** Saved skeleton: the title and lead, then saved posts as post cards. */
export default async function SavedLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.saved')}>
      <SkeletonHeader lead />
      <SkeletonPostCards count={3} />
    </SkeletonPage>
  );
}
