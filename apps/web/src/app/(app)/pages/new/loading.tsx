import { getT } from '@/i18n/server';
import { SkeletonForm, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** Creating a page: the title, then the form — not the directory skeleton inherited from `/pages`. */
export default async function NewPageLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.form')}>
      <SkeletonHeader back lead />
      <SkeletonForm fields={4} textarea />
    </SkeletonPage>
  );
}
