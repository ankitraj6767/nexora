import { getT } from '@/i18n/server';
import { SkeletonForm, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** New story: the title, then the editor form. */
export default async function NewStoryLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.form')}>
      <SkeletonHeader back />
      <SkeletonForm fields={3} textarea />
    </SkeletonPage>
  );
}
