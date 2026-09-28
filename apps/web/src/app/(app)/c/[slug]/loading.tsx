import { getT } from '@/i18n/server';

/**
 * Community page skeleton.
 *
 * Draws the header band at its real height with the avatar, title, meta line and the membership control on the
 * right, because those are the elements that would otherwise shift the whole page when they arrive. Then two
 * announcement cards and a rules block.
 */
export default async function CommunityLoading() {
  const t = await getT();
  return (
    <div className="space-y-24" aria-busy="true">
      <span className="sr-only">{t('communities.loadingCommunity')}</span>

      <div className="nx-card p-16 sm:p-24">
        <div className="flex flex-wrap items-start gap-16">
          <div className="nx-skeleton size-64 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-8">
            <div className="nx-skeleton h-24 w-96" />
            <div className="nx-skeleton h-12 w-full" />
            <div className="nx-skeleton h-16 w-64 rounded-full" />
          </div>
          <div className="nx-skeleton h-tap w-80 shrink-0 rounded-md" />
        </div>
        <div className="mt-16 space-y-6 border-t border-border pt-16">
          <div className="nx-skeleton h-12 w-full" />
          <div className="nx-skeleton h-12 w-3/4" />
        </div>
      </div>

      <div className="space-y-8">
        <div className="nx-skeleton h-20 w-96" />
        {[0, 1].map((row) => (
          <div key={row} className="nx-card space-y-8 p-16">
            <div className="nx-skeleton h-12 w-64" />
            <div className="nx-skeleton h-12 w-full" />
            <div className="nx-skeleton h-12 w-1/2" />
          </div>
        ))}
      </div>

      <div className="space-y-8">
        <div className="nx-skeleton h-20 w-64" />
        <div className="nx-card divide-y divide-border">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex gap-12 p-16">
              <div className="nx-skeleton size-16 shrink-0" />
              <div className="min-w-0 flex-1 space-y-4">
                <div className="nx-skeleton h-16 w-80" />
                <div className="nx-skeleton h-12 w-full" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
