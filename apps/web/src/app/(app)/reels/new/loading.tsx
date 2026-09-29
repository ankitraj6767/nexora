import { getT } from '@/i18n/server';
import { SkeletonForm, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** New reel: the title, then the upload-and-caption form — not the reels grid inherited from `/reels`. */
export default async function NewReelLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.form')}>
      <SkeletonHeader back />
      <SkeletonForm fields={3} textarea />
    </SkeletonPage>
  );
}
