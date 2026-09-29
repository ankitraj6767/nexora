import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows } from '@/app/_ui/skeletons';

/** Transparency reports: the title and lead, then one row per published report. */
export default async function TransparencyLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.transparency')}>
      <SkeletonHeader lead />
      <SkeletonRows count={4} avatar={false} />
    </SkeletonPage>
  );
}
