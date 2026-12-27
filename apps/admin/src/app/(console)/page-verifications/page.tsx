import type { Metadata } from 'next';
import { humanise, relativeTime, shortId, timestamp } from '@/lib/format';
import { Panel, ReadFailure, Empty } from '../Panel';
import { DecideVerification } from './VerificationControls';
import RevokeVerification from './RevokeVerification';
import {
  readVerificationPage,
  readVerificationQueue,
  VERIFICATION_QUEUE_LIMIT,
} from './verification-list-read';

export const metadata: Metadata = { title: 'Page verification' };

/**
 * The page verification queue.
 *
 * <h2>Oldest first, and not re-sorted</h2>
 * The server orders the queue by age — the only defensible order for a queue somebody has to clear — and
 * this screen keeps it. Sorting by follower count would put large pages first, which is exactly the
 * bias a verification process should not have.
 *
 * <h2>The page is read separately, and may not be readable</h2>
 * `VerificationRequestView` carries a page id and no name. The name comes from the separately authorized page read. A refused, missing or unavailable read
 * keeps the exact pending request, without inferring a draft or other private state.
 *
 * Every route here needs `pages:verification:decide:any` (`TRUST_SAFETY_ADMIN`, `ADMIN`), both of which
 * require a passkey — so in practice this screen refuses every role that can currently sign in with an
 * authenticator code. It is built against the real routes regardless, and the refusal names the permission.
 */
export default async function PageVerificationsPage() {
  const queue = await readVerificationQueue();
  const pages =
    queue.status === 'ok'
      ? await Promise.all(queue.data.map((request) => readVerificationPage(request.pageId)))
      : [];

  return (
    <>
      <h1 className="mb-16 text-xl">Page verification</h1>

      <Panel
        title="Waiting for a decision"
        description={`Oldest first. Up to ${VERIFICATION_QUEUE_LIMIT} pending requests in this view.`}
      >
        {queue.status !== 'ok' ? (
          <ReadFailure result={queue} permission="pages:verification:decide:any" />
        ) : queue.data.length === 0 ? (
          <Empty hint="A page's admins request verification from Creator Studio.">
            No verification requests are waiting.
          </Empty>
        ) : (
          <ul className="divide-y divide-border">
            {queue.data.map((request, index) => {
              const result = pages[index];
              const page = result?.status === 'ok' ? result.data : null;
              const name = page?.name ?? `page ${shortId(request.pageId)}`;
              return (
                <li key={request.id} className="px-16 py-12 text-sm">
                  <div className="flex flex-wrap items-center gap-8">
                    <span className="font-medium text-text">{name}</span>
                    {page ? (
                      <span className="text-text-muted">
                        /{page.slug} · {page.category} · {page.followerCount} follower(s)
                      </span>
                    ) : (
                      <span className="text-text-subtle" title={request.pageId}>
                        {result?.status === 'not-found'
                          ? 'Page details were not found or are not visible.'
                          : result?.status === 'forbidden'
                            ? 'Page details were denied.'
                            : 'Page details are unavailable.'}
                      </span>
                    )}
                    <span className="nx-pill-neutral">{humanise(request.state)}</span>
                    <time
                      className="ml-auto text-xs text-text-subtle"
                      dateTime={request.createdAt}
                      title={timestamp(request.createdAt)}
                    >
                      requested {relativeTime(request.createdAt)}
                    </time>
                  </div>
                  <p className="mt-4 text-xs text-text-muted">
                    Requested by{' '}
                    <span title={request.requestedBy}>{shortId(request.requestedBy)}</span>
                  </p>
                  <details className="mt-8">
                    <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                      Decide
                    </summary>
                    <div className="mt-8 rounded-md border border-border p-12">
                      <DecideVerification
                        target={{
                          requestId: request.id,
                          pageId: request.pageId,
                          requestedBy: request.requestedBy,
                          createdAt: request.createdAt,
                        }}
                        pageName={name}
                      />
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel
        title="Revoke a badge"
        description="For a verified page later found to be impersonating somebody. Needs pages:verification:decide:any."
      >
        <RevokeVerification />
      </Panel>
    </>
  );
}
