import type { Metadata } from 'next';
import Link from 'next/link';
import { api, apiOrForbidden } from '@/lib/api';
import { compactCount } from '@/lib/format';
import { PageHeader, StatTile, EmptyState, PageStatePill } from '@/components/ui';
import type { Page, PageView, ProfileView } from '@/lib/types';

export const metadata: Metadata = { title: 'Audience' };

/**
 * The audience overview: personal following plus every page's followers in one place.
 *
 * Aggregated from data the studio already has access to — the profile and `GET /pages/mine` — rather
 * than a bespoke analytics endpoint. Per-page growth lives on each page's own insights screen, which
 * this links to; a cross-page time series would need a demographics join the platform deliberately
 * does not offer.
 */
export default async function AudiencePage() {
  const me = await api<ProfileView>('/api/v1/users/me');
  const pages = (await apiOrForbidden<Page<PageView>>('/api/v1/pages/mine?limit=50'))?.items ?? [];

  const pageFollowers = pages.reduce((sum, page) => sum + page.followerCount, 0);
  const personalFollowers = me.followerCount != null ? Number(me.followerCount) : 0;

  return (
    <>
      <PageHeader
        title="Audience"
        description="Your combined reach across your profile and pages."
      />

      <div className="mb-24 grid grid-cols-2 gap-12 sm:grid-cols-4">
        <StatTile value={personalFollowers} label="Profile followers" />
        <StatTile value={pageFollowers} label="Page followers" />
        <StatTile value={personalFollowers + pageFollowers} label="Combined" />
        <StatTile value={pages.length} label="Pages" />
      </div>

      <h2 className="mb-12 text-sm font-semibold uppercase tracking-wide text-text-muted">
        By page
      </h2>

      {pages.length === 0 ? (
        <EmptyState
          title="No pages yet"
          body="Create a page to build an audience separate from your personal profile."
          action={
            <Link href="/pages/new" className="nx-btn-primary">
              Create a page
            </Link>
          }
        />
      ) : (
        <div className="nx-card overflow-hidden">
          <table className="nx-table">
            <thead>
              <tr>
                <th>Page</th>
                <th>State</th>
                <th className="text-right">Followers</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {pages
                .slice()
                .sort((a, b) => b.followerCount - a.followerCount)
                .map((page) => (
                  <tr key={page.id}>
                    <td>
                      <Link href={`/pages/${page.id}`} className="nx-focusable font-medium">
                        {page.name}
                      </Link>
                      <span className="ml-4 text-text-subtle">/{page.slug}</span>
                    </td>
                    <td>
                      <PageStatePill state={page.state} />
                    </td>
                    <td className="nx-num text-right">{compactCount(page.followerCount)}</td>
                    <td className="text-right">
                      <Link
                        href={`/pages/${page.id}/insights`}
                        className="nx-btn-ghost px-8 text-xs"
                      >
                        Insights
                      </Link>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
