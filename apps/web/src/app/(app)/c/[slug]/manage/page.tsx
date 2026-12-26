import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { CommunityRuleView, CommunityView } from '@/lib/types';
import { canAdminister } from '@/lib/communities';
import { SettingsForm } from './SettingsForm';
import { RulesEditor } from './RulesEditor';
import { DangerZone } from './DangerZone';
import { exactRules } from '@/lib/community-rule-receipt';
import { CommunityManageScope } from './CommunityManageScope';
import { getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('communityManage.metaTitle') };
}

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
  const t = await getT();

  let community: CommunityView;
  try {
    community = await api<CommunityView>(`/api/v1/communities/by-slug/${encodeURIComponent(slug)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  const rules = exactRules(
    await api<CommunityRuleView[]>(`/api/v1/communities/${community.id}/rules`, {
      expectedStatus: 200,
      rejectRedirect: true,
    }).catch(() => null),
  );

  if (!canAdminister(community)) {
    return (
      <section className="space-y-16">
        <Header slug={community.slug} name={community.name} />
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">{t('communityManage.ownerOnlyTitle')}</p>
          <p className="mx-auto mt-8 max-w-prose text-xs text-text-muted">
            {t('communityManage.ownerOnlyBody')}
          </p>
          <Link href={`/c/${community.slug}`} className="nx-btn-secondary mt-16">
            {t('communities.backToCommunity')}
          </Link>
        </div>
      </section>
    );
  }

  return (
    <CommunityManageScope
      key={`${community.id}:${community.ownerId}`}
      communityId={community.id}
      slug={community.slug}
      viewerId={community.ownerId}
    >
      <section className="space-y-24">
        <Header slug={community.slug} name={community.name} />

        <div className="nx-card p-16">
          <p className="nx-label">{t('communityManage.address')}</p>
          <p className="text-sm text-text">@{community.slug}</p>
          <p className="mt-4 text-2xs text-text-subtle">
            {/*
            Not a disabled input. A greyed-out field reads as "not yet" and invites somebody to look for the way to
            enable it; a sentence explains that there is not one.
          */}
            {t('communityManage.addressPermanent')}
          </p>
        </div>

        <SettingsForm
          key={`${community.ownerId}:${community.id}`}
          community={community}
          viewerId={community.ownerId}
        />

        <RulesEditor
          key={`${community.ownerId}:${community.id}`}
          communityId={community.id}
          slug={community.slug}
          viewerId={community.ownerId}
          rules={rules}
        />

        <DangerZone community={community} viewerId={community.ownerId} />
      </section>
    </CommunityManageScope>
  );
}

async function Header({ slug, name }: { slug: string; name: string }) {
  const t = await getT();
  return (
    <div className="flex items-center gap-12">
      <Link
        href={`/c/${slug}`}
        aria-label={t('communities.backToCommunity')}
        className="nx-btn-ghost px-8"
      >
        <span aria-hidden="true">←</span>
      </Link>
      <div className="min-w-0">
        <h1 className="truncate text-xl font-bold text-text">{t('communityManage.title')}</h1>
        <p className="truncate text-xs text-text-muted">{name}</p>
      </div>
    </div>
  );
}
