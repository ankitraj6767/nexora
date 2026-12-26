import Link from 'next/link';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import type { InviteView, Page } from '@/lib/types';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from '../security/passkey-session';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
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

  const viewer = await getViewer().catch(() => null);
  const originalOwner =
    viewer?.kind === 'signed-in' && viewer.me.isSelf === true ? viewer.me.userId : null;
  const binding = originalOwner ? await currentPasskeyBinding(originalOwner) : null;
  const scope =
    originalOwner && binding && (await verifyCurrentStepUpScope(originalOwner, binding)).ok
      ? { userId: originalOwner, binding }
      : null;
  const query = new URLSearchParams({ limit: '20' });
  if (cursor) query.set('cursor', cursor);
  let initial: InviteListRead = { page: null, error: t('invites.loadError') };
  if (scope) {
    try {
      const page = await api<Page<InviteView>>(`/api/v1/invites?${query.toString()}`, {
        noRetry: true,
        rejectRedirect: true,
        expectedStatus: 200,
        boundedJsonBytes: 65536,
      });
      initial = { page: projectInvitePage(page) };
    } catch (error) {
      initial = {
        page: null,
        error: error instanceof ApiError ? error.message : t('invites.loadError'),
      };
    }
  }
  async function recover(inviteId: string) {
    'use server';
    if (!scope || !(await verifyCurrentStepUpScope(scope.userId, scope.binding)).ok) return null;
    return recoverOwnedInviteList(scope.userId, inviteId);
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
        key={(scope ? scope.userId + ':' + scope.binding : 'unavailable') + ':' + (cursor ?? '')}
        owner={scope}
        cursor={cursor}
        initial={initial}
        locale={locale}
        recover={scope && !cursor ? recover : undefined}
      />
    </div>
  );
}
