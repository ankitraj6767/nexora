import { getT } from '@/i18n/server';

/** Interests skeleton: a heading, then two groups of chips. */
export default async function InterestsLoading() {
  const t = await getT();
  return (
    <div className="space-y-16" aria-busy="true">
      <span className="sr-only">{t('interests.loadingSr')}</span>
      <div className="space-y-8">
        <div className="nx-skeleton h-16 w-64" />
        <div className="nx-skeleton h-24 w-96" />
      </div>
      {[0, 1].map((group) => (
        <div key={group} className="nx-card space-y-12 p-16">
          <div className="nx-skeleton h-16 w-80" />
          <div className="flex flex-wrap gap-8">
            {[0, 1, 2, 3, 4].map((chip) => (
              <div key={chip} className="nx-skeleton h-tap w-80 rounded-full" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
