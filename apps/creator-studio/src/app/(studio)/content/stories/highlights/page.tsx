import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { isUuid } from '../../post-receipt';
import { readOwnHighlights } from './actions';
import { RenameHighlightForm } from './RenameHighlightForm';
export const metadata: Metadata = {
  title: 'Story highlights',
  robots: { index: false, follow: false },
};
const path = '/content/stories/highlights';
const LABEL = {
  PUBLIC: 'Public',
  FOLLOWERS: 'Followers',
  FRIENDS: 'Friends',
  CLOSE_FRIENDS: 'Close friends',
};
export default async function OwnHighlightsPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string | string[] }>;
}) {
  const { edit } = await searchParams;
  const invalid = edit !== undefined && !isUuid(edit);
  const result = invalid ? null : await readOwnHighlights();
  const selected =
    result?.status === 'ready' && edit ? result.items.find((row) => row.id === edit) : undefined;
  return (
    <>
      <PageHeader
        title="Story highlights"
        description="Review your own current profile highlights and rename them."
        action={
          <Link href="/content/stories" prefetch={false} className="nx-btn-secondary">
            Back to story history
          </Link>
        }
      />
      {invalid ? (
        <>
          <ErrorNote message="This selected highlight is unavailable." />
          <Link href={path} prefetch={false} className="nx-btn-secondary">
            View highlights
          </Link>
        </>
      ) : result?.status === 'denied' ? (
        <AccessNotice what="your highlights" />
      ) : result?.status !== 'ready' ? (
        <>
          <ErrorNote message="Your current highlights could not be confirmed." />
          <Link
            href={path + (typeof edit === 'string' ? '?edit=' + edit : '')}
            prefetch={false}
            className="nx-btn-secondary"
          >
            Try again
          </Link>
        </>
      ) : (
        <>
          {edit && !selected ? (
            <p role="alert" className="mb-12 text-sm text-danger">
              This highlight is not in the current own list.
            </p>
          ) : null}
          {selected ? (
            <RenameHighlightForm key={selected.owner + ':' + selected.id} initial={selected} />
          ) : null}
          <p className="my-12 text-sm text-text-muted">
            In current profile order, up to 100 highlights. Counts describe the stories visible to
            your own account, not other viewers.
          </p>
          {result.items.length === 0 ? (
            <p className="nx-card p-16 text-sm text-text-muted">
              No highlights in your current list.
            </p>
          ) : (
            <ul className="space-y-8">
              {result.items.map((row) => (
                <li key={row.id} className="nx-card space-y-8 p-12">
                  <h2 className="break-words font-semibold">{row.title.trim() || 'Highlight'}</h2>
                  <p className="text-sm text-text-muted">
                    {LABEL[row.audience]} · {row.storyCount}{' '}
                    {row.storyCount === 1 ? 'story' : 'stories'}
                  </p>
                  <Link
                    href={path + '?edit=' + row.id}
                    prefetch={false}
                    className="nx-btn-secondary"
                  >
                    Rename highlight
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
