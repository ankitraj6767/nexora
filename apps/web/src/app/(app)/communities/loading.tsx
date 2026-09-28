import { getT } from '@/i18n/server';

/**
 * Communities discovery skeleton.
 *
 * Mirrors the real row geometry — avatar, a name line with a badge, a meta line, two lines of description — so the
 * list does not reflow when content arrives.
 *
 * No placeholder for the invitations banner or the "your communities" section: both appear conditionally, so a
 * skeleton for them would promise something usually absent and then vanish, which is a worse flicker than either
 * appearing on its own.
 */
export default async function CommunitiesLoading() {
  const t = await getT();
  return (
    <div className="space-y-24" aria-busy="true">
      <span className="sr-only">{t('communities.loadingCommunities')}</span>

      <div className="flex items-center gap-12">
        <div className="nx-skeleton h-24 w-96" />
        <div className="nx-skeleton ms-auto h-tap w-80 rounded-md" />
      </div>

      <div className="nx-skeleton h-tap w-full rounded-md" />

      <div className="space-y-8">
        <div className="nx-skeleton h-20 w-80" />
        <div className="nx-card divide-y divide-border">
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="flex items-start gap-12 p-12">
              <div className="nx-skeleton size-40 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-6">
                <div className="nx-skeleton h-16 w-96" />
                <div className="nx-skeleton h-12 w-64" />
                {/* Varying widths so the block reads as prose rather than as a table. */}
                <div className={`nx-skeleton h-12 ${row % 2 === 0 ? 'w-full' : 'w-3/4'}`} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
