import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows } from '@/app/_ui/skeletons';

/** Conversation details: the name and meta line, then the members section — not the thread skeleton. */
export default async function ConversationDetailsLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.conversation')} className="space-y-24">
      <SkeletonHeader lead />
      <SkeletonRows count={4} lines={1} heading />
    </SkeletonPage>
  );
}
