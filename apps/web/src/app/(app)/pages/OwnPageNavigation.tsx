import type { Translator } from '@/i18n/translate';
/** Opaque native list position only, independent for managed and followed directories. */
export function OwnPageNavigation({
  base,
  nextCursor,
  older,
  t,
}: {
  base: '/pages/managed' | '/pages/directory/following';
  nextCursor: string | null;
  older: boolean;
  t: Translator;
}) {
  if (!older && !nextCursor) return null;
  return (
    <nav
      aria-label={t('pages.ownDirectory.navigation')}
      className="flex flex-wrap items-center gap-8"
    >
      {older ? (
        <a href={base} className="nx-btn-secondary">
          {t('pages.ownDirectory.first')}
        </a>
      ) : null}
      {nextCursor ? (
        <a href={`${base}?cursor=${encodeURIComponent(nextCursor)}`} className="nx-btn-secondary">
          {t('pages.ownDirectory.older')}
        </a>
      ) : null}
    </nav>
  );
}
