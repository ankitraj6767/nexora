import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { INVITATION_COOKIE, INVITATION_PATH } from '@/lib/invitation';
import { hasSession } from '@/lib/session';
import type { MfaStatus, ProfileView } from '@/lib/types';
import { AcceptForm } from './AcceptForm';

export const metadata: Metadata = { title: 'Accept a staff invitation' };

const SIGN_IN = `/login?next=${encodeURIComponent(INVITATION_PATH)}`;

/**
 * Where a staff invitation link lands: `/staff/accept?token=…`, which `middleware.ts` turns into this bare
 * path plus an httpOnly cookie. The token is never rendered — not in markup, not in a link, not in the
 * sign-in return.
 *
 * <h2>Who can be here</h2>
 * Any signed-in account: the invitee is not staff yet, which is why this sits outside the console shell
 * (see `(invitation)/layout.tsx`). Without a session it sends the reader to sign in and back. What
 * authorises the grant is the server's: the token, this account's verified primary email matching the
 * invited address, and the factor the *session* carries.
 *
 * <h2>The factor rule, stated before the click</h2>
 * The server answers `MFA_REQUIRED` rather than granting when the session lacks the role's factor, and it
 * does not say which role the link is for until it is accepted. So the page explains both rules up front
 * and shows which factors this account has, from `GET /auth/mfa`.
 */
export default async function AcceptInvitationPage() {
  if (!(await hasSession())) {
    redirect(SIGN_IN);
  }
  const hasLink = Boolean((await cookies()).get(INVITATION_COOKIE)?.value);

  const [profile, factors] = await Promise.all([
    whoAmI(),
    // Context, not a condition: when it cannot be read the page says so and acceptance is still offered.
    api<MfaStatus>('/api/v1/auth/mfa').catch(() => null),
  ]);
  if (profile.status === 'signed-out') {
    redirect(SIGN_IN);
  }

  return (
    <div className="space-y-16">
      <div>
        <h1 className="text-xl">Accept a staff invitation</h1>
        <p className="mt-4 text-sm text-text-muted">
          {profile.status === 'ok' && profile.me.handle ? (
            <>
              Signed in as <strong className="text-text">@{profile.me.handle}</strong>. The role is
              granted to this account, so its verified primary email must be the address the
              invitation was sent to.
            </>
          ) : (
            'The role is granted to the account you are signed in to, so its verified primary email must be the address the invitation was sent to.'
          )}
        </p>
      </div>

      {profile.status === 'factor' ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {profile.message}
        </p>
      ) : null}

      <section aria-labelledby="factor-heading" className="rounded-md border border-border p-12">
        <h2 id="factor-heading" className="text-sm font-semibold text-text">
          Sign in with the factor your role needs
        </h2>
        <ul className="mt-8 list-disc space-y-4 pl-16 text-sm text-text-muted">
          <li>
            <strong className="text-text">Trust &amp; safety admin</strong> and{' '}
            <strong className="text-text">Admin</strong> need a passkey.
          </li>
          <li>Every other staff role needs an authenticator app (TOTP) or a passkey.</li>
          <li>
            The session you accept from must have been signed in <em>with</em> that factor. If it
            wasn&rsquo;t, the server refuses the acceptance and nothing is granted.
          </li>
        </ul>
        <p className="mt-8 text-xs text-text-subtle">
          This console signs in with an authenticator code; passkey sign-in is not wired up here
          yet, so a passkey-only role cannot be accepted from this console until it is. Factors are
          enrolled from your account&rsquo;s security settings in the {brand.name} app.
        </p>
        {factors ? (
          <dl className="mt-8 space-y-2 text-xs text-text-muted">
            <div>
              <dt className="inline font-medium">Authenticator app: </dt>
              <dd className="inline">{factors.totpEnrolled ? 'enrolled' : 'not enrolled'}</dd>
            </div>
            <div>
              <dt className="inline font-medium">Passkeys: </dt>
              <dd className="inline">
                {factors.webauthnAvailable
                  ? `${factors.webauthnCredentials} enrolled`
                  : 'not available in this deployment'}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="mt-8 text-xs text-text-subtle">
            Which factors this account has could not be read.
          </p>
        )}
      </section>

      {hasLink ? (
        <AcceptForm handle={profile.status === 'ok' ? profile.me.handle : undefined} />
      ) : (
        <p role="alert" className="rounded-md bg-surface-sunken px-12 py-8 text-sm text-text-muted">
          There is no invitation link in this browser, or it was remembered for more than an hour.
          Open the link from your invitation email again.
        </p>
      )}
    </div>
  );
}

type WhoAmI =
  | { status: 'ok'; me: ProfileView }
  | { status: 'factor'; message: string }
  | { status: 'signed-out' };

/**
 * `GET /users/me`, with the one refusal that must not end the page kept distinct.
 *
 * An account that already holds a staff role without its factor is refused `MFA_REQUIRED` on everything —
 * including acceptance — and the useful thing is to say so here, not to bounce it to the console's
 * factor-required screen and lose the invitation.
 */
async function whoAmI(): Promise<WhoAmI> {
  try {
    return { status: 'ok', me: await api<ProfileView>('/api/v1/users/me') };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) {
        return { status: 'signed-out' };
      }
      if (error.needsStrongerFactor) {
        return {
          status: 'factor',
          message: `This session is refused by the staff factor rule for a role your account already holds: ${error.message} Accepting will be refused the same way until you sign in with that factor.`,
        };
      }
    }
    throw error;
  }
}
