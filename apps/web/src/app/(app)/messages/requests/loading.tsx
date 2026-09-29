import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows } from '@/app/_ui/skeletons';

/** Message requests: the title and explanation, then one row per request with its preview and actions. */
export default async function MessageRequestsLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.messageRequests')}>
      <SkeletonHeader back lead />
      <SkeletonRows count={4} action />
    </SkeletonPage>
  );
}
