import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { absoluteTime, relativeTime } from '@/lib/format';
import { getT } from '@/i18n/server';
import type { MessageKey, Translator } from '@/i18n/translate';
import { RevokeOthersButton, SessionRowActions } from './SessionActions';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding, sessionBindingForId } from '../passkey-session';
import {
  readSessionViews,
  readSigninViews,
  type SessionView,
  type SigninView,
} from './session-receipts';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('security.sessions.title') };
}

const PLATFORM: Record<string, MessageKey> = {
  web: 'security.sessions.platform.web',
  android: 'security.sessions.platform.android',
  ios: 'security.sessions.platform.ios',
  admin: 'security.sessions.platform.admin',
};

function platformName(t: Translator, platform: string | null | undefined): string {
  if (!platform) {
    return t('security.sessions.platform.unknown');
  }
  const key = PLATFORM[platform];
  return key ? t(key) : platform;
}

/** What the sign-in outcome means to a person, not to the ledger. */
function outcomeLabel(t: Translator, outcome: string): string {
  switch (outcome) {
    case 'SUCCESS':
      return t('security.sessions.outcome.success');
    case 'FAILED_CREDENTIALS':
      return t('security.sessions.outcome.failedCredentials');
    case 'FAILED_MFA':
      return t('security.sessions.outcome.failedMfa');
    case 'FAILED_LOCKED':
      return t('security.sessions.outcome.failedLocked');
    case 'THROTTLED':
      return t('security.sessions.outcome.throttled');
    case 'FAILED_STATE':
      return t('security.sessions.outcome.failedState');
    default:
      return outcome.replace(/_/g, ' ').toLowerCase();
  }
}

/**
 * Sessions and recent sign-ins. The target of the new-device alert (`/settings/security/sessions`), so
 * "sign out that device" has to be one click from the email.
 *
 * Location is shown only when the server has one. None is guessed: a wrong city on a security screen sends
 * somebody hunting for an intruder who is not there, or reassures them about one who is.
 */
export default async function SessionsPage() {
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const userId = viewer?.kind === 'signed-in' ? viewer.me.userId : undefined;
  const binding = typeof userId === 'string' ? await currentPasskeyBinding(userId) : null;
  let sessions: SessionView[] | null = null;
  let signins: SigninView[] | null = null;
  let error: string | null = null;

  try {
    if (!userId || !binding) throw new Error('Account view unavailable');
    const exact = { expectedStatus: 200, noRetry: true, rejectRedirect: true } as const;
    [sessions, signins] = await Promise.all([
      api<unknown>('/api/v1/auth/sessions', { ...exact, boundedJsonBytes: 262144 }).then(
        readSessionViews,
      ),
      api<unknown>('/api/v1/auth/signins?limit=20', { ...exact, boundedJsonBytes: 65536 })
        .then(readSigninViews)
        .catch((caught: unknown) => {
          // A temporary history outage must not hide independently authorized device controls.
          // Nontransient errors, particularly authorization denials, still fail the whole view closed.
          if (
            caught instanceof ApiError &&
            (caught.status === 429 || (caught.status >= 500 && caught.status < 600))
          ) {
            return null;
          }
          throw caught;
        }),
    ]);
    const current = sessions?.find((session) => session.current);
    if (!current || sessionBindingForId(userId, current.sessionId) !== binding) {
      sessions = null;
      signins = null;
    }
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('security.sessions.loadError');
  }

  const others = (sessions ?? []).filter((session) => !session.current);

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings/security"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.security')}
        </Link>
        <h1 className="mt-4 text-xl">{t('security.sessions.title')}</h1>
      </div>

      {error || !sessions || !userId || !binding ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{error ?? t('security.sessions.loadError')}</p>
          <Link href="/settings/security/sessions" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : (
        <>
          <section aria-labelledby="devices" className="space-y-8">
            <div className="flex items-center justify-between gap-8">
              <h2 id="devices" className="text-base font-semibold">
                {t('security.sessions.devices')}
              </h2>
              {/* Always mounted: after a revocation the list revalidates to zero others, and unmounting
                  here would discard the confirmation the moment it was earned. */}
              <RevokeOthersButton
                key={binding}
                userId={userId}
                binding={binding}
                count={others.length}
              />
            </div>
            <ul className="nx-card divide-y divide-border">
              {sessions.map((session) => (
                <li
                  key={session.sessionId}
                  className="flex items-center justify-between gap-8 p-12"
                >
                  <span className="min-w-0">
                    <span className="block text-sm text-text">
                      {platformName(t, session.platform)}
                      {session.current ? (
                        <span className="ms-8 rounded-full bg-accent-subtle px-8 py-2 text-2xs font-medium text-accent-text">
                          {t('security.sessions.thisDevice')}
                        </span>
                      ) : null}
                    </span>
                    <span className="block text-xs text-text-muted">
                      {session.approximateCity ? `${session.approximateCity} · ` : ''}
                      {t('security.sessions.active')}{' '}
                      <time
                        dateTime={session.lastSeenAt ?? session.createdAt}
                        title={absoluteTime(session.lastSeenAt ?? session.createdAt)}
                      >
                        {relativeTime(session.lastSeenAt ?? session.createdAt)}
                      </time>
                      {' · '}
                      {t('security.sessions.signedInAgo', {
                        time: relativeTime(session.createdAt),
                      })}
                    </span>
                  </span>
                  <SessionRowActions
                    key={binding + session.sessionId}
                    userId={userId}
                    binding={binding}
                    sessionId={session.sessionId}
                    current={session.current}
                  />
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="signins" className="space-y-8">
            <h2 id="signins" className="text-base font-semibold">
              {t('security.sessions.recent')}
            </h2>
            {signins === null ? (
              <div className="nx-card p-16">
                <p role="alert" className="text-sm text-text">
                  {t('security.sessions.historyLoadError')}
                </p>
                <form action="/settings/security/sessions" method="get">
                  <button type="submit" className="nx-btn-secondary mt-8">
                    {t('common.retry')}
                  </button>
                </form>
              </div>
            ) : signins.length === 0 ? (
              <p className="nx-card p-16 text-sm text-text-muted">{t('security.sessions.none')}</p>
            ) : (
              <ul className="nx-card divide-y divide-border">
                {signins.map((signin) => (
                  <li
                    key={`${signin.at}-${signin.outcome}`}
                    className="flex items-center justify-between gap-8 p-12"
                  >
                    <span className="min-w-0">
                      <span
                        className={`block text-sm ${signin.outcome === 'SUCCESS' ? 'text-text' : 'text-danger'}`}
                      >
                        {outcomeLabel(t, signin.outcome)}
                        {signin.newDevice ? ` · ${t('security.sessions.newDevice')}` : ''}
                        {signin.currentSession ? ` · ${t('security.sessions.thisSession')}` : ''}
                      </span>
                      <span className="block text-xs text-text-muted">
                        {platformName(t, signin.platform)}
                        {signin.approximateCity ? ` · ${signin.approximateCity}` : ''}
                      </span>
                    </span>
                    <time
                      dateTime={signin.at}
                      title={absoluteTime(signin.at)}
                      className="shrink-0 text-xs text-text-muted"
                    >
                      {relativeTime(signin.at)}
                    </time>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-text-subtle">
              {t('security.sessions.unrecognised')}{' '}
              <Link
                href="/settings/security"
                className="nx-focusable rounded-sm text-accent-text hover:underline"
              >
                {t('security.sessions.changePassword')}
              </Link>
              {t('security.sessions.unrecognisedEnd')}
            </p>
          </section>
        </>
      )}
    </div>
  );
}
