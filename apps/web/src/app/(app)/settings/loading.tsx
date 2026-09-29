import { getT } from '@/i18n/server';
import { SkeletonHeader, SkeletonPage, SkeletonToggles } from '@/app/_ui/skeletons';

/**
 * Settings skeleton, shared by the settings screens that have no more specific one: the back link and title, then
 * a card of setting rows with their controls on the trailing side — the shape nearly every settings screen has.
 */
export default async function SettingsLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.settings')} className="space-y-24">
      <SkeletonHeader back />
      <SkeletonToggles count={5} />
    </SkeletonPage>
  );
}
