import { getT } from '@/i18n/server';

/** Scheduled posts skeleton: a heading and three compact rows, matching the real row geometry. */
export default async function ScheduledLoading() {
  const t = await getT();
  return (
    <div className="space-y-16" aria-busy="true">
      <span className="sr-only">{t('scheduled.loading')}</span>
      <div className="space-y-8">
        <div className="nx-skeleton h-24 w-96" />
        <div className="nx-skeleton h-12 w-full" />
      </div>
      {[0, 1, 2].map((row) => (
        <div key={row} className="nx-card space-y-8 p-16">
          <div className="nx-skeleton h-16 w-full" />
          <div className={`nx-skeleton h-16 ${row % 2 === 0 ? 'w-3/4' : 'w-1/2'}`} />
          <div className="nx-skeleton h-tap w-full rounded-md" />
        </div>
      ))}
    </div>
  );
}
