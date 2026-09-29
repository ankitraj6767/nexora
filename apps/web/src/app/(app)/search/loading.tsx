import { getT } from '@/i18n/server';
import { SkeletonPage, SkeletonRows, SkeletonSearchBar } from '@/app/_ui/skeletons';

/**
 * Search skeleton: the query box, then one titled list. Only one: recent searches and trending are each
 * conditional, and a skeleton promising both would collapse when either is absent.
 */
export default async function SearchLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.search')} className="space-y-24">
      <SkeletonSearchBar />
      <SkeletonRows count={5} avatar={false} lines={1} heading />
    </SkeletonPage>
  );
}
