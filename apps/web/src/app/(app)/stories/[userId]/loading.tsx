import { getT } from '@/i18n/server';
import { SkeletonPage, SkeletonStoryViewer } from '@/app/_ui/skeletons';

/** One person's stories: the viewer frame, not the tray skeleton inherited from `/stories`. */
export default async function UserStoriesLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.story')}>
      <SkeletonStoryViewer />
    </SkeletonPage>
  );
}
