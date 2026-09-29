import { getT } from '@/i18n/server';
import { SkeletonPage, SkeletonStoryViewer } from '@/app/_ui/skeletons';

/** A highlight plays in the story viewer, so it loads as one. */
export default async function HighlightLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.story')}>
      <SkeletonStoryViewer />
    </SkeletonPage>
  );
}
