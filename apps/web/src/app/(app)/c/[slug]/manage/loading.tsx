import { getT } from '@/i18n/server';
import { SkeletonForm, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** Managing a community: back link and title, then the settings form — not the community page skeleton. */
export default async function CommunityManageLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.form')}>
      <SkeletonHeader back lead />
      <SkeletonForm fields={4} textarea />
    </SkeletonPage>
  );
}
