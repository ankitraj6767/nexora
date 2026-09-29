import { getT } from '@/i18n/server';
import { SkeletonGrid, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** Story archive skeleton: a back link and title, then portrait tiles. */
export default async function StoryArchiveLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.stories')}>
      <SkeletonHeader back lead />
      <SkeletonGrid
        count={6}
        aspect="aspect-[9/16]"
        className="grid grid-cols-2 gap-12 sm:grid-cols-3"
      />
    </SkeletonPage>
  );
}
