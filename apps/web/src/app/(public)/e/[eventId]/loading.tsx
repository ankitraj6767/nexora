/**
 * Event detail skeleton.
 *
 * Mirrors the real geometry — badge row, title, time, host row, description, counts, then the RSVP card — so the
 * page does not reflow when content arrives.
 *
 * No placeholder for the host controls or the guest list: both render only for a host, so a skeleton would
 * promise them to every visitor and then take them away, which is a worse flicker than either appearing on its
 * own.
 */
import { getT } from '@/i18n/server';
export default async function EventLoading() {
  const t = await getT();
  return (
    <div className="space-y-16" aria-busy="true">
      <span className="sr-only">{t('events.loadingEvent')}</span>

      <div className="nx-skeleton h-tap w-40 rounded-md" />

      <div className="nx-card space-y-8 p-16">
        <div className="nx-skeleton h-12 w-64 rounded-full" />
        <div className="nx-skeleton h-24 w-full" />
        <div className="nx-skeleton h-16 w-3/4" />
        <div className="nx-skeleton h-12 w-96" />

        <div className="flex items-center gap-8 border-t border-border pt-16">
          <div className="nx-skeleton size-40 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-6">
            <div className="nx-skeleton h-16 w-96" />
            <div className="nx-skeleton h-12 w-64" />
          </div>
        </div>

        <div className="space-y-6 border-t border-border pt-16">
          <div className="nx-skeleton h-12 w-full" />
          <div className="nx-skeleton h-12 w-3/4" />
        </div>

        <div className="flex gap-16 border-t border-border pt-16">
          <div className="nx-skeleton h-16 w-64" />
          <div className="nx-skeleton h-16 w-80" />
        </div>
      </div>

      <div className="nx-card space-y-12 p-16">
        <div className="nx-skeleton h-20 w-96" />
        <div className="flex gap-8">
          <div className="nx-skeleton h-tap w-80 rounded-md" />
          <div className="nx-skeleton h-tap w-96 rounded-md" />
          <div className="nx-skeleton h-tap w-80 rounded-md" />
        </div>
      </div>
    </div>
  );
}
