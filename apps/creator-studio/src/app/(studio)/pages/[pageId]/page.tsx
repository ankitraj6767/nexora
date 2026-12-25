import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, apiOrForbidden, ApiError } from '@/lib/api';
import { compactCount, relativeTime, shortDate } from '@/lib/format';
import { PageHeader, PageStatePill, VerifiedBadge } from '@/components/ui';
import { EditPageForm } from './EditPageForm';
import { PageStateControl } from './PageStateControl';
import { VerificationForm } from './VerificationForm';
import { managedPage } from '../page-receipt';
import type { PageMemberView, PageView, VerificationRequestView } from '@/lib/types';

export const metadata: Metadata = { title: 'Manage page' };

function humaniseRole(role: string): string {
  return role.charAt(0) + role.slice(1).toLowerCase();
}

/**
 * Manage one page.
 *
 * The page read is required — a 404 means the page does not exist or the caller cannot see it, which
 * are deliberately indistinguishable. The roster and verification history are admin-gated, so they use
 * `apiOrForbidden`: an editor sees the page and its details but not the management sections, which
 * degrade to nothing rather than taking down the screen.
 */
export default async function ManagePagePage({ params }: { params: Promise<{ pageId: string }> }) {
  const { pageId } = await params;

  let page: PageView;
  try {
    page = await api<PageView>(`/api/v1/pages/${encodeURIComponent(pageId)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  const roster = await apiOrForbidden<PageMemberView[]>(
    `/api/v1/pages/${encodeURIComponent(pageId)}/roles`,
  );
  const verification = await apiOrForbidden<VerificationRequestView[]>(
    `/api/v1/pages/${encodeURIComponent(pageId)}/verification`,
  );

  const editable = managedPage(page);

  return (
    <>
      <PageHeader
        title={page.name}
        description={`/${page.slug}`}
        action={
          <div className="flex items-center gap-8">
            <Link href={`/pages/${page.id}/insights`} className="nx-btn-secondary">
              Insights
            </Link>
            <Link href="/pages" className="nx-btn-ghost">
              All pages
            </Link>
          </div>
        }
      />

      {/* State + headline numbers */}
      <section className="nx-card mb-24 flex flex-wrap items-center gap-16 p-16">
        <div className="flex items-center gap-8">
          {!editable ? <PageStatePill state={page.state} /> : null}
          {page.verified ? <VerifiedBadge /> : null}
        </div>
        <div className="text-sm text-text-muted">
          <span className="nx-num font-semibold text-text">{compactCount(page.followerCount)}</span>{' '}
          followers
        </div>
        {editable ? (
          <div className="ml-auto">
            <PageStateControl page={editable} />
          </div>
        ) : null}
      </section>

      {editable ? (
        <>
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Details
          </h2>
          <div className="mb-24">
            <EditPageForm page={editable} />
          </div>
        </>
      ) : (
        <p className="mb-24 text-sm text-text-muted">
          You have a viewer or analyst role on this page, so you can see its performance but not
          edit its details.
        </p>
      )}

      {/* Role roster */}
      {roster !== null ? (
        <section className="mb-24">
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            People
          </h2>
          {roster.length === 0 ? (
            <p className="text-sm text-text-muted">No additional role holders.</p>
          ) : (
            <div className="nx-card overflow-hidden">
              <table className="nx-table">
                <thead>
                  <tr>
                    <th>Person</th>
                    <th>Role</th>
                    <th>Since</th>
                  </tr>
                </thead>
                <tbody>
                  {roster.map((member) => (
                    <tr key={member.userId}>
                      <td>
                        {member.displayName ?? member.handle ?? member.userId}
                        {member.handle ? (
                          <span className="ml-4 text-text-subtle">@{member.handle}</span>
                        ) : null}
                      </td>
                      <td>{humaniseRole(member.role)}</td>
                      <td className="text-text-subtle">
                        {member.addedAt ? shortDate(member.addedAt) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-8 text-xs text-text-subtle">
            Assigning and removing roles is done from the main app, where people can be searched by
            handle.
          </p>
        </section>
      ) : null}

      {/* Verification */}
      {verification !== null ? (
        <section className="mb-24">
          <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
            Verification
          </h2>
          {page.verified ? (
            <p className="mb-12 text-sm text-success">This page is verified.</p>
          ) : verification.length > 0 ? (
            <div className="mb-12 space-y-8">
              {verification.map((request) => (
                <div
                  key={request.id}
                  className="flex items-center justify-between rounded-md border border-border px-12 py-8 text-sm"
                >
                  <span>{humaniseRole(request.state)}</span>
                  <span className="text-xs text-text-subtle">
                    requested {relativeTime(request.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {editable &&
          page.state === 'PUBLISHED' &&
          !page.verified &&
          !verification.some((request) => request.state === 'PENDING') ? (
            <VerificationForm pageId={page.id} />
          ) : null}
        </section>
      ) : null}
    </>
  );
}
