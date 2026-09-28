import { getT } from '@/i18n/server';

/**
 * Inbox skeleton.
 *
 * Mirrors the real row geometry — avatar, a name line, a preview line — at the same density, so the list
 * does not reflow when content arrives. Six rows because that is roughly a first viewport; more would
 * animate below the fold for nobody.
 *
 * No placeholder for the requests banner. It appears only when there are pending requests, so a skeleton
 * for it would promise something that is usually not there and then vanish, which is a worse flicker than
 * the banner appearing on its own.
 */
export default async function MessagesLoading() {
  const t = await getT();
  return (
    <div className="space-y-16" aria-busy="true">
      <span className="sr-only">{t('messages.loadingInbox')}</span>

      <div className="flex items-center gap-12">
        <div className="nx-skeleton h-24 w-96" />
        <div className="nx-skeleton ms-auto h-tap w-96 rounded-md" />
      </div>

      <div className="nx-card divide-y divide-border">
        {[0, 1, 2, 3, 4, 5].map((row) => (
          <div key={row} className="flex items-center gap-12 p-12">
            <div className="nx-skeleton size-40 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-6">
              <div className="flex items-center gap-8">
                <div className="nx-skeleton h-16 w-96" />
                <div className="nx-skeleton ms-auto h-12 w-24" />
              </div>
              {/* Varying widths so the block reads as text rather than as a table. */}
              <div
                className={`nx-skeleton h-12 ${row % 3 === 0 ? 'w-full' : row % 3 === 1 ? 'w-3/4' : 'w-1/2'}`}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
