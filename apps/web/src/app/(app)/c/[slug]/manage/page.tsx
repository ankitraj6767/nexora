import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { CommunityRuleView, CommunityView } from '@/lib/types';
import { canAdminister } from '@/lib/communities';
import { SettingsForm } from './SettingsForm';
import { RulesEditor } from './RulesEditor';
import { DangerZone } from './DangerZone';

export const metadata: Metadata = { title: 'Community settings' };

/**
 * Owner-only settings.
 *
 * <h2>The gate is checked here as well as on the server, and that is not redundant</h2>
 * The server refuses every write on this page to a non-owner, which is the authoritative decision (`adr/0007`).
 * Checking `viewerRole` here as well is purely so a moderator who follows a link gets an explanation instead of a
 * form whose every button fails — it withholds nothing that the server would have disclosed, because a moderator
 * can already read all of this.
 *
 * <h2>The slug is deliberately not editable</h2>
 * The API has no field for it. Changing a community's address would break every link anybody has shared, and the
 * old address would either 404 or become claimable by somebody else. Shown read-only so its absence reads as a
 * decision rather than an omission.
 */
export default async function ManagePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  let community: CommunityView;
  try {
    community = await api<CommunityView>(`/api/v1/communities/by-slug/${encodeURIComponent(slug)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  const rules = await api<CommunityRuleView[]>(`/api/v1/communities/${community.id}/rules`).catch(
    () => null,
  );

  if (!canAdminister(community)) {
    return (
      <section className="space-y-16">
        <Header slug={community.slug} name={community.name} />
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">Only the owner can change settings</p>
          <p className="mx-auto mt-8 max-w-prose text-xs text-text-muted">
            Moderators can review join requests, manage members and write announcements. Changing
            the community&rsquo;s name, visibility or rules is the owner&rsquo;s.
          </p>
          <Link href={`/c/${community.slug}`} className="nx-btn-secondary mt-16">
            Back to the community
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-24">
      <Header slug={community.slug} name={community.name} />

      <div className="nx-card p-16">
        <p className="nx-label">Address</p>
        <p className="text-sm text-text">@{community.slug}</p>
        <p className="mt-4 text-2xs text-text-subtle">
          {/*
            Not a disabled input. A greyed-out field reads as "not yet" and invites somebody to look for the way to
            enable it; a sentence explains that there is not one.
          */}
          A community&rsquo;s address is permanent. Changing it would break every link anybody has
          shared, and would free the old address for somebody else to claim.
        </p>
      </div>

      <SettingsForm community={community} />

      <RulesEditor communityId={community.id} slug={community.slug} rules={rules ?? []} />

      <DangerZone community={community} />
    </section>
  );
}

function Header({ slug, name }: { slug: string; name: string }) {
  return (
    <div className="flex items-center gap-12">
      <Link href={`/c/${slug}`} aria-label="Back to the community" className="nx-btn-ghost px-8">
        <span aria-hidden="true">←</span>
      </Link>
      <div className="min-w-0">
        <h1 className="truncate text-xl font-bold text-text">Settings</h1>
        <p className="truncate text-xs text-text-muted">{name}</p>
      </div>
    </div>
  );
}
