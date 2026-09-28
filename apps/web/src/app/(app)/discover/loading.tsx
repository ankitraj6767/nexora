import { getT } from '@/i18n/server';

/**
 * Discover skeleton.
 *
 * Mirrors the trending list and one suggestion section — avatar, name line, handle line, reason line — so the page
 * does not reflow when content arrives.
 *
 * Only *one* suggestion section is drawn even though the page can render three. Every section is conditional on
 * having something to show, and on a new account all three are legitimately absent; a skeleton for three would
 * promise a full page and then collapse to an empty state, which is a worse flicker than under-promising.
 */
export default async function DiscoverLoading() {
  const t = await getT();
  return (
    <div className="space-y-24" aria-busy="true">
      <span className="sr-only">{t('discover.loadingSuggestions')}</span>

      <div className="nx-skeleton h-24 w-96" />

      <div className="space-y-8">
        <div className="nx-skeleton h-20 w-80" />
        <div className="nx-card divide-y divide-border">
          {[0, 1, 2, 3, 4].map((row) => (
            <div key={row} className="flex items-center gap-12 p-12">
              <div className={`nx-skeleton h-16 ${row % 2 === 0 ? 'w-96' : 'w-80'}`} />
              <div className="nx-skeleton ms-auto h-12 w-64" />
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-8">
        <div className="nx-skeleton h-20 w-96" />
        <div className="nx-card divide-y divide-border">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-start gap-12 p-12">
              <div className="nx-skeleton size-40 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-6">
                <div className="nx-skeleton h-16 w-96" />
                <div className="nx-skeleton h-12 w-64" />
                <div className={`nx-skeleton h-12 ${row % 2 === 0 ? 'w-80' : 'w-64'}`} />
              </div>
              <div className="nx-skeleton h-tap w-80 shrink-0 rounded-md" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
