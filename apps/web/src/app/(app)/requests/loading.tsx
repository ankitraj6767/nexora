import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows } from '@/app/_ui/skeletons';

/** Requests skeleton: the title, then one titled section of people with Accept / Decline. */
export default async function RequestsLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.requests')} className="space-y-24">
      <SkeletonHeader />
      <SkeletonRows count={4} action heading />
    </SkeletonPage>
  );
}
