import Link from 'next/link';
import type { StoryHighlightView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { StoryThumb } from './StoryThumb';

/**
 * A profile's highlights row: one ring per highlight, each opening the highlight viewer.
 *
 * Rendered only for a signed-in reader — stories and highlights are never anonymous — and only with what the
 * server returned for this viewer, which already dropped highlights they can see nothing of. `highlights === null`
 * means the read failed; the row then says so with a retry link rather than vanishing, because an absent row and
 * a broken one are different facts. The owner gets a "New" ring leading to the archive, where highlights are made.
 */
export async function HighlightsRow({
  highlights,
  isSelf,
  retryHref,
}: {
  highlights: StoryHighlightView[] | null;
  isSelf: boolean;
  retryHref: string;
}) {
  const t = await getT();

  if (highlights === null) {
    return (
      <section
        aria-labelledby="profile-highlights"
        className="nx-card flex items-center justify-between gap-12 p-12"
      >
        <h2 id="profile-highlights" className="sr-only">
          {t('stories.highlights.title')}
        </h2>
        <p role="alert" className="text-sm text-text-muted">
          {t('stories.highlights.loadError')}
        </p>
        <Link href={retryHref} className="nx-btn-secondary">
          {t('common.retry')}
        </Link>
      </section>
    );
  }

  if (highlights.length === 0 && !isSelf) {
    return null;
  }

  return (
    <section aria-labelledby="profile-highlights">
      <h2 id="profile-highlights" className="sr-only">
        {t('stories.highlights.title')}
      </h2>
      <ul className="flex gap-12 overflow-x-auto pb-4">
        {isSelf ? (
          <li className="shrink-0">
            <Link
              href="/stories/archive"
              className="nx-focusable flex w-80 flex-col items-center gap-4 rounded-lg p-4 text-center hover:bg-surface-hover"
            >
              <span
                aria-hidden="true"
                className="flex size-64 items-center justify-center rounded-full border-2 border-dashed border-border-strong text-xl text-text-muted"
              >
                +
              </span>
              <span className="w-full truncate text-2xs text-text">
                {t('stories.highlights.new')}
              </span>
            </Link>
          </li>
        ) : null}
        {highlights.map((highlight) => (
          <li key={highlight.id} className="shrink-0">
            <Link
              href={`/stories/highlights/${highlight.id}`}
              aria-label={t('stories.highlights.open', {
                title: highlight.title,
                count: highlight.storyCount,
              })}
              className="nx-focusable flex w-80 flex-col items-center gap-4 rounded-lg p-4 text-center hover:bg-surface-hover"
            >
              <span className="rounded-full p-2 ring-2 ring-border">
                <StoryThumb
                  kind={highlight.cover?.kind ?? 'TEXT'}
                  media={highlight.cover?.media}
                  background={highlight.cover?.background}
                  className="size-64 rounded-full"
                />
              </span>
              <span className="w-full truncate text-2xs text-text">{highlight.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
