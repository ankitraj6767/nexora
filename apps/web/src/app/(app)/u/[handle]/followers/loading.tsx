import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows } from '@/app/_ui/skeletons';

/** Followers list: back to the profile, the title, then person rows — not the profile skeleton of `/u/[handle]`. */
export default async function FollowersLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.people')}>
      <SkeletonHeader back />
      <SkeletonRows count={6} action />
    </SkeletonPage>
  );
}
