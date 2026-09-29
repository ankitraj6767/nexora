import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows, SkeletonSearchBar } from '@/app/_ui/skeletons';

/** New conversation: the title, the people search, then suggestion rows — not the inbox skeleton. */
export default async function NewMessageLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.people')}>
      <SkeletonHeader back />
      <SkeletonSearchBar />
      <SkeletonRows count={5} lines={1} />
    </SkeletonPage>
  );
}
