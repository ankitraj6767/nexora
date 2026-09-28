import Link from 'next/link';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { isInviteToken } from '@/lib/invite-cookie';
import { NOINDEX } from '@/lib/seo';
import { hasSession } from '@/lib/session';
import type { InvitePreview } from '@/lib/types';
import { getT } from '@/i18n/server';
import { Avatar } from '@/app/(app)/Avatar';
import { acceptInvite } from '../../actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return {
    title: t('join.metaTitle', { brand: brand.name }),
    // An invite is a private link between two people, not a page for an index — and its URL is a bearer
    // token, so it is also kept out of the Referer of anything this page loads or links to.
    robots: NOINDEX,
    referrer: 'no-referrer',
  };
}

type Lookup =
  | { kind: 'live'; preview: InvitePreview }
  | { kind: 'invalid' }
  | { kind: 'rate-limited' }
  | { kind: 'error' };

/**
 * The anonymous preview — `GET /api/v1/invites/{token}`, served by `profiles`.
 *
 * The server answers one uniform 404 for every link that is not live (unknown, revoked, expired, used up, or
 * an inviter who is no longer active), so this page cannot and does not say which. A token that is not even
 * token-shaped is treated the same way without spending a request on it.
 */
async function lookup(token: string): Promise<Lookup> {
  if (!isInviteToken(token)) {
    return { kind: 'invalid' };
  }
  try {
    const preview = await api<InvitePreview>(`/api/v1/invites/${encodeURIComponent(token)}`, {
      anonymous: true,
    });
    return preview?.displayName ? { kind: 'live', preview } : { kind: 'invalid' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 404 || error.status === 400) {
        return { kind: 'invalid' };
      }
      if (error.status === 429) {
        return { kind: 'rate-limited' };
      }
    }
    return { kind: 'error' };
  }
}

/**
 * Where an invite link lands: "X invited you", and a way in.
 *
 * <h2>The token stays out of the page</h2>
 * It is in the address bar — that is what a link is — but nowhere in the rendered text or markup. The call to
 * action is an inline Server Action that closes over the token (Next encrypts closed-over values), and the
 * action stores it in a short-lived httpOnly cookie scoped to `/register` before sending the visitor there.
 * The registration form then sends it as `inviteToken`; the server silently ignores one that has stopped
 * being live in the meantime, so nothing here needs to re-check it.
 *
 * Works without JavaScript: the form is a plain POST to the action.
 */
export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [t, signedIn, result] = await Promise.all([getT(), hasSession(), lookup(token)]);

  if (result.kind !== 'live') {
    // No retry link: its href would have to spell the token out in the markup. Reloading does the same.
    const body =
      result.kind === 'rate-limited'
        ? t('join.rateLimited')
        : result.kind === 'error'
          ? t('common.genericError')
          : t('join.invalidBody');
    return (
      <div className="space-y-16 text-center">
        <h1 className="text-xl">
          {result.kind === 'invalid' ? t('join.invalidTitle') : t('join.loadError')}
        </h1>
        <p
          className="text-sm text-text-muted"
          role={result.kind === 'invalid' ? undefined : 'alert'}
        >
          {body}
        </p>
        {signedIn ? (
          <Link href="/feed" className="nx-btn-secondary w-full">
            {t('errors.goToFeed')}
          </Link>
        ) : (
          <div className="flex flex-col gap-8">
            <Link href="/register" className="nx-btn-primary w-full">
              {t('auth.createAccount')}
            </Link>
            <Link href="/login" className="nx-btn-ghost w-full">
              {t('auth.signInSubmit')}
            </Link>
          </div>
        )}
      </div>
    );
  }

  const { preview } = result;
  const name = preview.displayName;

  async function continueWithInvite(): Promise<void> {
    'use server';
    await acceptInvite(token);
  }

  return (
    <div className="space-y-16 text-center">
      <div className="flex justify-center">
        <Avatar displayName={name} size="lg" image={preview.avatar} />
      </div>
      <div>
        <h1 className="text-xl">{t('join.invitedYou', { name, brand: brand.name })}</h1>
        {preview.handle ? <p className="mt-4 text-sm text-text-muted">@{preview.handle}</p> : null}
      </div>

      {signedIn ? (
        <>
          <p className="text-sm text-text-muted">
            <span className="block font-medium text-text">{t('join.signedInTitle')}</span>
            {t('join.signedInBody')}
          </p>
          <div className="flex flex-col gap-8">
            {preview.handle ? (
              <Link
                href={`/u/${encodeURIComponent(preview.handle)}`}
                className="nx-btn-primary w-full"
              >
                {t('join.viewInviter', { name })}
              </Link>
            ) : null}
            <Link href="/feed" className="nx-btn-secondary w-full">
              {t('errors.goToFeed')}
            </Link>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-text-muted">{t('join.lead', { name })}</p>
          <form action={continueWithInvite}>
            <button type="submit" className="nx-btn-primary w-full">
              {t('join.cta')}
            </button>
          </form>
          <p className="text-sm text-text-muted">
            {t('auth.haveAccount')}{' '}
            <Link
              href="/login"
              className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
            >
              {t('auth.signInSubmit')}
            </Link>
          </p>
        </>
      )}
    </div>
  );
}
