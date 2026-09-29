import { getT } from '@/i18n/server';

/**
 * Skeleton for the page-management screens (edit, roles, insights): the header row at its real height, then
 * two cards, so the form or list does not shift the page when it arrives.
 */
export default async function ManagePageLoading() {
  const t = await getT();
  return (
    <div className="space-y-16" aria-busy="true">
      <span className="sr-only">{t('pages.manage.loading')}</span>
      <div className="flex items-start gap-12">
        <div className="nx-skeleton h-tap w-40 shrink-0 rounded-md" />
        <div className="min-w-0 flex-1 space-y-6">
          <div className="nx-skeleton h-24 w-96" />
          <div className="nx-skeleton h-12 w-64" />
        </div>
      </div>
      {[0, 1].map((card) => (
        <div key={card} className="nx-card space-y-12 p-16">
          <div className="nx-skeleton h-16 w-80" />
          <div className="nx-skeleton h-tap w-full rounded-md" />
          <div className="nx-skeleton h-tap w-full rounded-md" />
        </div>
      ))}
    </div>
  );
}
