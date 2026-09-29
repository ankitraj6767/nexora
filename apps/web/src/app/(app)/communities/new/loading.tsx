import { getT } from '@/i18n/server';
import { SkeletonForm, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** Creating a community: the title, then the form — not the discovery list inherited from `/communities`. */
export default async function NewCommunityLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.form')}>
      <SkeletonHeader back lead />
      <SkeletonForm fields={4} textarea />
    </SkeletonPage>
  );
}
