import { getT } from '@/i18n/server';
import { SkeletonGrid, SkeletonHeader, SkeletonPage } from '@/app/_ui/skeletons';

/** Reels skeleton: the title with "Create", then portrait tiles in the real two-column grid. */
export default async function ReelsLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.reels')}>
      <SkeletonHeader lead action />
      <SkeletonGrid count={4} aspect="aspect-[9/16]" className="grid gap-16 sm:grid-cols-2" />
    </SkeletonPage>
  );
}
