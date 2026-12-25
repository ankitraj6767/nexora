import type { Metadata } from 'next';
import { apiOrForbidden, ApiError, api } from '@/lib/api';
import { humanise, relativeTime, shortId, timestamp } from '@/lib/format';
import type { PageSummary, VerificationRequest } from '@/lib/types';
import { Panel, NoAccess, Empty } from '../Panel';
import { DecideVerification } from './VerificationControls';
import RevokeVerification from './RevokeVerification';
import { exactPage } from './verification-receipt';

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
 * `VerificationRequestView` carries a page id and no name. The name comes from the public page read,
 * which answers `404` for a page in `DRAFT` — deliberately, since a draft stays secret everywhere. Such a
 * row shows the id and says why, rather than failing the whole queue.
 *
 * Every route here needs `pages:verification:decide:any` (`TRUST_SAFETY_ADMIN`, `ADMIN`), both of which
 * require a passkey — so in practice this screen refuses every role that can currently sign in with an
 * authenticator code. It is built against the real routes regardless, and the refusal names the permission.
 */
export default async function PageVerificationsPage() {
  const queue = await apiOrForbidden<VerificationRequest[]>(
    '/api/v1/admin/page-verifications?limit=50',
  );

  const pages =
    queue === null
      ? []
      : await Promise.all(
          queue.map(async (request) => {
            try {
              const raw = await api<PageSummary>(
                `/api/v1/pages/${encodeURIComponent(request.pageId)}`,
                { expectedStatus: 200 },
              );
              return typeof raw?.slug === 'string'
                ? exactPage(raw, raw.slug, request.pageId)
                : null;
            } catch (error) {
              if (error instanceof ApiError && (error.status === 404 || error.isForbidden)) {
                return null;
              }
              throw error;
            }
          }),
        );

  return (
    <>
      <h1 className="mb-16 text-xl">Page verification</h1>

      <Panel title="Waiting for a decision" description="Oldest first.">
        {queue === null ? (
          <NoAccess permission="pages:verification:decide:any" />
        ) : queue.length === 0 ? (
          <Empty hint="A page's admins request verification from Creator Studio.">
            No verification requests are waiting.
          </Empty>
        ) : (
          <ul className="divide-y divide-border">
            {queue.map((request, index) => {
              const page = pages[index];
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
                        not publicly readable — probably still a draft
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
