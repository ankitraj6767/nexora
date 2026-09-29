import { getT } from '@/i18n/server';
import { SkeletonGrid, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** Stories tray skeleton: the title with Archive / New story, then the ring grid at the real column count. */
export default async function StoriesLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.stories')}>
      <SkeletonHeader lead action />
      <SkeletonGrid count={8} ring className="grid grid-cols-3 gap-12 sm:grid-cols-4" />
    </SkeletonPage>
  );
}
