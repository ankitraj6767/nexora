import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonRows } from '@/app/_ui/skeletons';

/** Community invitations: the title, then one row per invitation with Accept / Decline. */
export default async function CommunityInvitesLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.invites')}>
      <SkeletonHeader back />
      <SkeletonRows count={3} action />
    </SkeletonPage>
  );
}
