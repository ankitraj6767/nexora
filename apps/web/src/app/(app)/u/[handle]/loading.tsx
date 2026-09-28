import { getT } from '@/i18n/server';

/**
 * Profile skeleton.
 *
 * Mirrors the real layout's geometry — cover band, overlapping avatar, two text lines, a count row and
 * three post cards — so the page does not jump when content replaces it. A generic centred spinner is
 * cheaper to write and produces exactly that jump.
 *
 * `aria-busy` with an sr-only label rather than a visually hidden live region: this is a whole-page
 * placeholder, so announcing "Loading profile" once is right, and animating shapes are meaningless to
 * a screen reader. The `.nx-skeleton` sweep is already disabled under `prefers-reduced-motion`.
 */
export default async function ProfileLoading() {
  const t = await getT();
  return (
    <div className="space-y-16" aria-busy="true">
      <span className="sr-only">{t('profile.loading')}</span>

      <div className="nx-card overflow-hidden">
        <div className="nx-skeleton h-64 rounded-none sm:h-96" />
        <div className="p-16 sm:p-24">
          <div className="-mt-40 flex items-end justify-between gap-16 sm:-mt-48">
            <div className="nx-skeleton size-96 rounded-full ring-4 ring-surface" />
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
          <div className="mt-16 flex gap-16 border-t border-border pt-16">
            <div className="nx-skeleton h-16 w-40" />
            <div className="nx-skeleton h-16 w-40" />
            <div className="nx-skeleton h-16 w-40" />
          </div>
        </div>
      </div>

      {[0, 1, 2].map((row) => (
        <div key={row} className="nx-card p-16">
          <div className="flex items-center gap-8">
            <div className="nx-skeleton size-40 rounded-full" />
            <div className="space-y-4">
              <div className="nx-skeleton h-16 w-48" />
              <div className="nx-skeleton h-12 w-32" />
            </div>
          </div>
          <div className="mt-12 space-y-6">
            <div className="nx-skeleton h-16 w-full" />
            <div className="nx-skeleton h-16 w-80" />
          </div>
        </div>
      ))}
    </div>
  );
}
