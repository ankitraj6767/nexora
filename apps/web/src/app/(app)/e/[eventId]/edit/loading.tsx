import { getT } from '@/i18n/server';
import { SkeletonForm, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** Editing an event: back link and title, then the form — not the event page skeleton. */
export default async function EditEventLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.form')}>
      <SkeletonHeader back />
      <SkeletonForm fields={5} textarea />
    </SkeletonPage>
  );
}
