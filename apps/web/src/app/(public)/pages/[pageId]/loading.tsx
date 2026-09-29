import { getT } from '@/i18n/server';
import { SkeletonPage, SkeletonPostCards } from '@/app/_ui/skeletons';

/**
 * Page profile skeleton: the cover band with the overlapping avatar and Follow control, name and category lines,
 * then the page's posts — the same geometry as a person's profile, which is what a page renders like.
 */
export default async function PublicPageLoading() {
  const t = await getT();
  return (
    <SkeletonPage label={t('routeStates.loading.page')}>
      <div className="nx-card overflow-hidden">
        <div className="nx-skeleton h-64 rounded-none sm:h-96" />
        <div className="p-16 sm:p-24">
          <div className="-mt-40 flex items-end justify-between gap-16 sm:-mt-48">
            <div className="nx-skeleton size-96 rounded-lg ring-4 ring-surface" />
            <div className="nx-skeleton h-tap w-96 rounded-md" />
          </div>
          <div className="mt-16 space-y-8">
            <div className="nx-skeleton h-24 w-48" />
            <div className="nx-skeleton h-16 w-32" />
          </div>
          <div className="mt-12 space-y-6">
            <div className="nx-skeleton h-16 w-full" />
            <div className="nx-skeleton h-16 w-64" />
          </div>
        </div>
      </div>
      <SkeletonPostCards count={2} />
    </SkeletonPage>
  );
}
