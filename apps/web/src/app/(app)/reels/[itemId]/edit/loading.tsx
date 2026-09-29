import { getT } from '@/i18n/server';
import { SkeletonForm, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** Editing a reel: the title, then the caption form. */
export default async function EditReelLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.form')}>
      <SkeletonHeader back />
      <SkeletonForm fields={2} textarea />
    </SkeletonPage>
  );
}
