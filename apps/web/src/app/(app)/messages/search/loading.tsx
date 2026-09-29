import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows, SkeletonSearchBar } from '@/app/_ui/skeletons';

/** Message search: the title, the query form, then result rows (sender and snippet). */
export default async function MessageSearchLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.messageSearch')}>
      <SkeletonHeader back />
      <SkeletonSearchBar />
      <SkeletonRows count={4} />
    </SkeletonPage>
  );
}
