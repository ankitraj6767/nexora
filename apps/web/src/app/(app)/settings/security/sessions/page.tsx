import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { absoluteTime, relativeTime } from '@/lib/format';
import { RevokeOthersButton, SessionRowActions } from './SessionActions';

export const metadata: Metadata = { title: 'Where you’re signed in' };

interface SessionView {
  sessionId: string;
  platform?: string;
  appVersion?: string;
  approximateCity?: string;
  createdAt: string;
  lastSeenAt?: string;
  current: boolean;
  authMethods: string[];
}

interface SigninView {
  at: string;
  outcome: string;
  platform?: string;
  approximateCity?: string;
  newDevice: boolean;
  currentSession: boolean;
}

const PLATFORM: Record<string, string> = {
  web: 'Web browser',
  android: 'Android app',
  ios: 'iPhone app',
  admin: 'Staff console',
};

function platformName(platform: string | undefined): string {
  return platform ? (PLATFORM[platform] ?? platform) : 'Unknown device';
}

/** What the sign-in outcome means to a person, not to the ledger. */
function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case 'SUCCESS':
      return 'Signed in';
    case 'FAILED_CREDENTIALS':
      return 'Wrong password';
    case 'FAILED_MFA':
      return 'Wrong second-step code';
    case 'FAILED_LOCKED':
      return 'Blocked — account temporarily locked';
    case 'THROTTLED':
      return 'Blocked — too many attempts';
    case 'FAILED_STATE':
      return 'Refused — account not active';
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
  let sessions: SessionView[] | null = null;
  let signins: SigninView[] = [];
  let error: string | null = null;

  try {
    [sessions, signins] = await Promise.all([
      api<SessionView[]>('/api/v1/auth/sessions'),
      api<SigninView[]>('/api/v1/auth/signins?limit=20'),
    ]);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : 'We could not load your devices.';
  }

  const others = (sessions ?? []).filter((session) => !session.current);

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings/security"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Security
        </Link>
        <h1 className="mt-4 text-xl">Where you’re signed in</h1>
      </div>

      {error || !sessions ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{error ?? 'We could not load your devices.'}</p>
          <Link href="/settings/security/sessions" className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : (
        <>
          <section aria-labelledby="devices" className="space-y-8">
            <div className="flex items-center justify-between gap-8">
              <h2 id="devices" className="text-base font-semibold">
                Devices
              </h2>
              {/* Always mounted: after a revocation the list revalidates to zero others, and unmounting
                  here would discard the confirmation the moment it was earned. */}
              <RevokeOthersButton count={others.length} />
            </div>
            <ul className="nx-card divide-y divide-border">
              {sessions.map((session) => (
                <li
                  key={session.sessionId}
                  className="flex items-center justify-between gap-8 p-12"
                >
                  <span className="min-w-0">
                    <span className="block text-sm text-text">
                      {platformName(session.platform)}
                      {session.current ? (
                        <span className="ms-8 rounded-full bg-accent-subtle px-8 py-2 text-2xs font-medium text-accent-text">
                          This device
                        </span>
                      ) : null}
                    </span>
                    <span className="block text-xs text-text-muted">
                      {session.approximateCity ? `${session.approximateCity} · ` : ''}
                      Active{' '}
                      <time
                        dateTime={session.lastSeenAt ?? session.createdAt}
                        title={absoluteTime(session.lastSeenAt ?? session.createdAt)}
                      >
                        {relativeTime(session.lastSeenAt ?? session.createdAt)}
                      </time>
                      {' · '}signed in {relativeTime(session.createdAt)}
                    </span>
                  </span>
                  <SessionRowActions sessionId={session.sessionId} current={session.current} />
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="signins" className="space-y-8">
            <h2 id="signins" className="text-base font-semibold">
              Recent sign-in activity
            </h2>
            {signins.length === 0 ? (
              <p className="nx-card p-16 text-sm text-text-muted">
                No sign-in activity recorded yet.
              </p>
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
                        {outcomeLabel(signin.outcome)}
                        {signin.newDevice ? ' · new device' : ''}
                        {signin.currentSession ? ' · this session' : ''}
                      </span>
                      <span className="block text-xs text-text-muted">
                        {platformName(signin.platform)}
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
              Don’t recognise something? Sign out that device and{' '}
              <Link
                href="/settings/security"
                className="nx-focusable rounded-sm text-accent-text hover:underline"
              >
                change your password
              </Link>
              .
            </p>
          </section>
        </>
      )}
    </div>
  );
}
