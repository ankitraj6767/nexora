import type { Metadata } from 'next';
import { Suspense } from 'react';
import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { exactCount, shortDateTime } from '@/lib/format';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { checkedReadiness } from './readiness-receipt';
import type { MetaConfig, ReadinessCheck } from '@/lib/types';

export const metadata: Metadata = { title: 'Monetization' };

/** The copy for each check: what it measures, and what to do when it is not met. */
const CHECK_COPY: Record<string, { title: string; unmet: string }> = {
  PROFESSIONAL_ACCOUNT: {
    title: 'Creator or business account',
    unmet:
      'Your account is a personal account. Creator tools are granted to creator and business accounts.',
  },
  ACCOUNT_AGE: {
    title: 'Account age',
    unmet: 'Your account needs to be a little older. This one only takes time.',
  },
  FOLLOWERS: {
    title: 'Followers',
    unmet: 'Followers of your own account count here; page followers are separate.',
  },
  VERIFIED_EMAIL: {
    title: 'Verified email address',
    unmet: 'Add and verify an email address in the main app’s account settings.',
  },
  VERIFIED_PHONE: {
    title: 'Verified phone number',
    unmet: '',
  },
  SECOND_FACTOR: {
    title: 'Two-step sign-in',
    unmet: 'Turn on a passkey or an authenticator app in the main app’s security settings.',
  },
  GOOD_STANDING: {
    title: 'Good standing',
    unmet:
      'Your account has an active strike. Strikes expire on their own, and a successful appeal removes one straight away.',
  },
  COMMUNITY_GUIDELINES: {
    title: 'Community guidelines',
    unmet: '',
  },
};

const PHONE_STATUS_UNKNOWN =
  'We couldn’t confirm whether phone verification is available right now.';

async function phoneVerificationGuidance(): Promise<string> {
  const config = await api<MetaConfig>('/api/v1/meta/config', {
    anonymous: true,
    expectedStatus: 200,
    cache: 'no-store',
  }).catch(() => null);
  const available = config?.capabilities?.phoneSignIn;
  if (available === true) {
    return 'Add and verify a phone number in the main app’s account settings.';
  }
  if (available === false) {
    return 'Phone verification isn’t available on this deployment.';
  }
  return PHONE_STATUS_UNKNOWN;
}

async function PhoneGuidance({ text }: { text: Promise<string> }) {
  return <p className="mt-4 text-xs text-text-muted">{await text}</p>;
}

function measure(check: ReadinessCheck): string | null {
  if (check.current === undefined || check.threshold === undefined) {
    return null;
  }
  if (check.key === 'ACCOUNT_AGE') {
    return `${exactCount(check.current)} of ${exactCount(check.threshold)} days`;
  }
  return `${exactCount(check.current)} of ${exactCount(check.threshold)}`;
}

function StatusMark({ check }: { check: ReadinessCheck }) {
  switch (check.status) {
    case 'MET':
      return <span className="nx-pill-success">Met</span>;
    case 'NOT_MET':
      return <span className="nx-pill-warning">Not yet</span>;
    default:
      return <span className="nx-pill-neutral">Not tracked</span>;
  }
}

/**
 * Monetization readiness: how the account measures against the thresholds a programme would set.
 *
 * Stated first and plainly: monetization is not available. There are no payouts, no earnings and nothing to apply
 * for, and nothing on this page is a number of money. Every check is computed by the server from real account
 * facts (`GET /creators/me/monetization-readiness`); the thresholds are configuration. Community guidelines are
 * "not tracked" because nothing records that anybody read them, and a tick for it would be invented.
 */
export default async function MonetizationPage() {
  let denied = false;
  let raw: unknown;
  try {
    raw = await api<unknown>('/api/v1/creators/me/monetization-readiness', {
      expectedStatus: 200,
      cache: 'no-store',
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.isForbidden) denied = true;
    else if (error.isUnauthenticated) await redirectUnauthenticated();
    else throw error;
  }
  const readiness = checkedReadiness(raw);
  // Account verification and the ability to send a new code are separate facts. This optional
  // read belongs to the phone row only; leave the rest of the authorized checklist able to stream.
  const phoneGuidance = readiness?.checks.some(
    (check) => check.key === 'VERIFIED_PHONE' && check.status === 'NOT_MET',
  )
    ? phoneVerificationGuidance()
    : null;

  return (
    <>
      <PageHeader
        title="Monetization"
        description="Where your account stands against the requirements for earning on the platform."
      />

      <div role="note" className="nx-card mb-24 border-l-4 border-warning p-16">
        <h2 className="text-lg">Monetization is not available yet</h2>
        <p className="mt-4 text-sm text-text-muted">
          There are no payouts or earnings, and there is nothing to apply for. This checklist shows
          how your account measures up so you know where you stand; meeting it does not start
          earning anything.
        </p>
      </div>

      {denied ? (
        <AccessNotice what="the monetization checklist" />
      ) : readiness === null ? (
        <ErrorNote message="We couldn't confirm the complete readiness checklist right now. No readiness conclusion can be made." />
      ) : (
        <>
          <p className="mb-12 text-sm text-text">
            {readiness.ready
              ? 'Your account meets every required check.'
              : `${readiness.checks.filter((check) => check.required && check.status !== 'MET').length} required ${
                  readiness.checks.filter((check) => check.required && check.status !== 'MET')
                    .length === 1
                    ? 'check is'
                    : 'checks are'
                } not met yet.`}
          </p>
          <ul className="nx-card divide-y divide-border" aria-label="Readiness checklist">
            {readiness.checks.map((check) => {
              const copy = CHECK_COPY[check.key] ?? { title: check.key, unmet: '' };
              const numbers = measure(check);
              return (
                <li key={check.key} className="flex flex-wrap items-start gap-12 px-16 py-12">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-8">
                      <span className="text-sm font-medium text-text">{copy.title}</span>
                      {!check.required ? (
                        <span className="text-xs text-text-subtle">optional</span>
                      ) : null}
                    </div>
                    {numbers ? (
                      <p className="nx-num mt-2 text-xs text-text-muted">{numbers}</p>
                    ) : null}
                    {check.status === 'NOT_MET' &&
                    check.key === 'VERIFIED_PHONE' &&
                    phoneGuidance ? (
                      <Suspense
                        fallback={
                          <p className="mt-4 text-xs text-text-muted">{PHONE_STATUS_UNKNOWN}</p>
                        }
                      >
                        <PhoneGuidance text={phoneGuidance} />
                      </Suspense>
                    ) : check.status === 'NOT_MET' && copy.unmet ? (
                      <p className="mt-4 text-xs text-text-muted">{copy.unmet}</p>
                    ) : null}
                    {check.status === 'NOT_TRACKED' ? (
                      <p className="mt-4 text-xs text-text-muted">
                        We don’t record whether you’ve read the community guidelines, so this isn’t
                        checked. Following them is what keeps your account in good standing.
                      </p>
                    ) : null}
                  </div>
                  <StatusMark check={check} />
                </li>
              );
            })}
          </ul>
          <p className="mt-8 text-xs text-text-subtle">
            Checked{' '}
            <time dateTime={readiness.evaluatedAt}>{shortDateTime(readiness.evaluatedAt)}</time>.
            Requirements may change before monetization exists.
          </p>
        </>
      )}
    </>
  );
}
