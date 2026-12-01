import Link from 'next/link';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import type { InviteView, Page } from '@/lib/types';
import { getViewer } from '@/lib/viewer';
import { getFormatLocale, getT } from '@/i18n/server';
import { InviteLinksPanel } from './InviteLinksPanel';
import { projectInvitePage, recoverOwnedInviteList, type InviteListRead } from './invite-readback';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('invites.title') };
}

/**
 * The viewer's invite links — `GET /api/v1/invites`, newest first, as a cursor `Page`.
 *
 * Paged by `?cursor=` like `/scheduled`, so "More" is a plain link that works before hydration. The list never
 * has a token to show (only its hash is stored), which is why the create form is the only place a URL appears.
 */
export default async function InvitesPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const [t, locale] = await Promise.all([getT(), getFormatLocale()]);

  const query = new URLSearchParams({ limit: '20' });
  if (cursor) query.set('cursor', cursor);
  let initial: InviteListRead;
  try {
    const page = await api<Page<InviteView>>(`/api/v1/invites?${query.toString()}`);
    initial = { page: projectInvitePage(page) };
  } catch (error) {
    initial = {
      page: null,
      error: error instanceof ApiError ? error.message : t('invites.loadError'),
    };
  }

  // The layout resolves this same authenticated viewer through a request-scoped cache. Later cursor pages
  // stay exactly as rendered: the newly minted row belongs on the first page, not inside an older page.
  const viewer = cursor ? null : await getViewer();
  const originalOwner = viewer?.kind === 'signed-in' ? (viewer.me.userId ?? null) : null;
  async function recover(inviteId: string) {
    'use server';
    // Next seals this server-captured owner; the client supplies only the confirmed mint ID.
    return recoverOwnedInviteList(originalOwner, inviteId);
  }

  return (
    <div className="space-y-16">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('invites.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('invites.lead', { brand: brand.name })}</p>
      </div>

      <InviteLinksPanel
        key={cursor ?? ''}
        initial={initial}
        locale={locale}
        recover={originalOwner ? recover : undefined}
      />
    </div>
  );
}
