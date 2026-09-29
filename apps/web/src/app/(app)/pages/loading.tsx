import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows, SkeletonSearchBar } from '@/app/_ui/skeletons';

/** Pages directory skeleton: the title with "Create a page", the search form, then page rows with Follow. */
export default async function PagesLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.pages')}>
      <SkeletonHeader lead action />
      <SkeletonSearchBar />
      <SkeletonRows count={5} action />
    </SkeletonPage>
  );
}
