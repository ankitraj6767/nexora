import { getT } from '@/i18n/server';
import { SkeletonForm, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** Creating an event: the title, then the form — not the event list inherited from `/events`. */
export default async function NewEventLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.form')}>
      <SkeletonHeader back lead />
      <SkeletonForm fields={5} textarea />
    </SkeletonPage>
  );
}
