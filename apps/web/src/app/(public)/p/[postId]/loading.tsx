import { getT } from '@/i18n/server';

/**
 * Post detail skeleton.
 *
 * Mirrors the real geometry — one post card, a composer box, three comment rows — so replacing it does
 * not shift the page. The `.nx-skeleton` sweep is already disabled under `prefers-reduced-motion`.
 */
export default async function PostLoading() {
  const t = await getT();
  return (
    <div className="space-y-16" aria-busy="true">
      <span className="sr-only">{t('post.loading')}</span>

      <div className="nx-card p-16">
        <div className="flex items-center gap-8">
          <div className="nx-skeleton size-40 rounded-full" />
          <div className="space-y-4">
            <div className="nx-skeleton h-16 w-48" />
            <div className="nx-skeleton h-12 w-64" />
          </div>
        </div>
        <div className="mt-12 space-y-6">
          <div className="nx-skeleton h-16 w-full" />
          <div className="nx-skeleton h-16 w-full" />
          <div className="nx-skeleton h-16 w-64" />
        </div>
        <div className="mt-16 flex gap-16 border-t border-border pt-12">
          <div className="nx-skeleton h-16 w-40" />
          <div className="nx-skeleton h-16 w-40" />
        </div>
      </div>

      <div className="nx-skeleton h-24 w-48" />
      <div className="nx-card p-16">
        <div className="nx-skeleton h-64 w-full" />
      </div>

      {[0, 1, 2].map((row) => (
        <div key={row} className="flex gap-8 py-12">
          <div className="nx-skeleton size-32 rounded-full" />
          <div className="flex-1 space-y-4">
            <div className="nx-skeleton h-12 w-64" />
            <div className="nx-skeleton h-16 w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}
