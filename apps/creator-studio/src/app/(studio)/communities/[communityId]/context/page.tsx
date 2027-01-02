import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { shortDateTime } from '@/lib/format';
import { readContext } from './context-read';
import { RuleEditor } from './RuleEditor';

export const metadata: Metadata = {
  title: 'Community rules and announcements',
  robots: { index: false, follow: false },
};
export default async function CommunityContextPage({
  params,
}: {
  params: Promise<{ communityId: string }>;
}) {
  const { communityId } = await params;
  const result = await readContext(communityId);
  if (result.status === 'missing') notFound();
  if (result.status !== 'ready')
    return (
      <>
        <PageHeader title="Community rules and announcements" />
        {result.status === 'denied' ? (
          <AccessNotice what="community management context" />
        ) : (
          <ErrorNote message="Community rules and announcements could not be confirmed. Try again." />
        )}
        {result.status === 'unavailable' ? (
          <Link
            href={`/communities/${encodeURIComponent(communityId)}/context`}
            prefetch={false}
            className="nx-btn-secondary"
          >
            Retry current community
          </Link>
        ) : null}
        <Link href="/communities" className="nx-btn-secondary">
          All communities
        </Link>
      </>
    );
  const back = `/communities/${encodeURIComponent(result.communityId)}`,
    retry = back + '/context';
  return (
    <>
      <PageHeader
        title="Rules and announcements"
        description={result.name}
        action={
          <Link href={back} prefetch={false} className="nx-btn-secondary">
            Back to moderation
          </Link>
        }
      />
      <p className="mb-24 text-sm text-text-muted">
        Read the current rules and announcements while reviewing community activity. Add or edit
        rules here; rule removal and announcement changes remain in the main app.
      </p>
      <section className="mb-24" aria-labelledby="rules-heading">
        <h2 id="rules-heading" className="mb-12 text-sm font-semibold uppercase tracking-wide">
          Community rules
        </h2>
        {result.rules.status === 'denied' ? (
          <AccessNotice what="this community’s rules" />
        ) : result.rules.status === 'unavailable' ? (
          <div className="space-y-8">
            <ErrorNote message="The community’s rules could not be confirmed." />
            <Link href={retry} prefetch={false} className="nx-btn-secondary">
              Retry rules
            </Link>
          </div>
        ) : (
          <RuleEditor
            key={`${result.manager.actor}:${result.communityId}:${result.manager.role}`}
            scope={result.manager}
            initialRules={result.rules.value}
          />
        )}
      </section>
      <section className="mb-24" aria-labelledby="announcements-heading">
        <h2
          id="announcements-heading"
          className="mb-12 text-sm font-semibold uppercase tracking-wide"
        >
          Visible announcements
        </h2>
        <p className="mb-8 text-xs text-text-subtle">
          Up to 20 announcements visible to you, newest first.
        </p>
        {result.announcements.status === 'denied' ? (
          <AccessNotice what="this community’s announcements" />
        ) : result.announcements.status === 'unavailable' ? (
          <div className="space-y-8">
            <ErrorNote message="The community’s announcements could not be confirmed." />
            <Link href={retry} prefetch={false} className="nx-btn-secondary">
              Retry announcements
            </Link>
          </div>
        ) : result.announcements.value.length === 0 ? (
          <p className="nx-card p-16 text-sm text-text-muted">
            No announcements are visible to you.
          </p>
        ) : (
          <ul className="nx-card divide-y divide-border">
            {result.announcements.value.map((row) => (
              <li key={row.id} className="space-y-8 p-16">
                <div className="flex flex-wrap gap-8 text-xs text-text-muted">
                  <time dateTime={row.createdAt}>Posted {shortDateTime(row.createdAt)}</time>
                  {row.pinnedUntil ? (
                    <span>
                      Pin ends{' '}
                      <time dateTime={row.pinnedUntil}>{shortDateTime(row.pinnedUntil)}</time>
                    </span>
                  ) : (
                    <span>Pinned until removed</span>
                  )}
                </div>
                <p className="whitespace-pre-wrap break-words text-sm">{row.body}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
