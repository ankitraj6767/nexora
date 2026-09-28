import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import type { MessageKey, Translator } from '@/i18n/translate';
import { api, ApiError } from '@/lib/api';
import { absoluteTime, relativeTime } from '@/lib/format';
import { AppealForm } from './AppealForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.standing') };
}

interface AccountStatus {
  activeStrikeWeight: number;
  activeStrikes: number;
  nextStrikeExpiry?: string;
  restrictions: { capability: string; expiresAt?: string }[];
  notices: {
    enforcementId: string;
    action: string;
    reason?: string;
    policyRule?: string;
    expiresAt?: string;
    appealable: boolean;
    decisionId?: string;
    createdAt: string;
  }[];
  inGoodStanding: boolean;
}

interface MyAppeal {
  appealId: string;
  decisionId: string;
  status: string;
  outcome?: string;
  outcomeNote?: string;
  slaDeadline?: string;
  createdAt: string;
  decidedAt?: string;
}

/** Plain words for enforcement actions. Unknown codes fall back to a readable form rather than hiding. */
const ACTIONS: Record<string, MessageKey> = {
  NO_ACTION: 'standing.action.NO_ACTION',
  EDUCATIONAL_NOTICE: 'standing.action.EDUCATIONAL_NOTICE',
  WARNING: 'standing.action.WARNING',
  CONTENT_REMOVAL: 'standing.action.CONTENT_REMOVAL',
  CONTENT_LABEL_SENSITIVE: 'standing.action.CONTENT_LABEL_SENSITIVE',
  CONTENT_LABEL_AGE_RESTRICTED: 'standing.action.CONTENT_LABEL_AGE_RESTRICTED',
  CONTENT_REACH_LIMIT: 'standing.action.CONTENT_REACH_LIMIT',
  GEO_RESTRICTION: 'standing.action.GEO_RESTRICTION',
  FEATURE_RESTRICTION: 'standing.action.FEATURE_RESTRICTION',
  MESSAGING_RESTRICTION: 'standing.action.MESSAGING_RESTRICTION',
  TEMPORARY_SUSPENSION: 'standing.action.TEMPORARY_SUSPENSION',
  PERMANENT_BAN: 'standing.action.PERMANENT_BAN',
  COMMUNITY_QUARANTINE: 'standing.action.COMMUNITY_QUARANTINE',
  COMMUNITY_REMOVAL: 'standing.action.COMMUNITY_REMOVAL',
};

function readable(code: string): string {
  return code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ');
}
function lookup(map: Record<string, MessageKey>, code: string, t: Translator): string | undefined {
  const key = map[code];
  return key ? t(key) : undefined;
}
function words(code: string, t: Translator): string {
  return lookup(ACTIONS, code, t) ?? readable(code);
}

const APPEAL_STATUS: Record<string, MessageKey> = {
  RECEIVED: 'standing.appealStatus.RECEIVED',
  IN_REVIEW: 'standing.appealStatus.IN_REVIEW',
  DECIDED: 'standing.appealStatus.DECIDED',
};

const OUTCOME: Record<string, MessageKey> = {
  UPHELD: 'standing.outcome.UPHELD',
  OVERTURNED: 'standing.outcome.OVERTURNED',
  MODIFIED: 'standing.outcome.MODIFIED',
  INVALID: 'standing.outcome.INVALID',
};

/**
 * Account standing: strikes, restrictions, notices, and appeals.
 *
 * Readable in good standing too — a surface that only appears when something is wrong is one people find for
 * the first time at the worst moment. The target of enforcement-notice notifications.
 */
export default async function StandingPage() {
  const t = await getT();
  let status: AccountStatus | null = null;
  let appeals: MyAppeal[] = [];
  let error: string | null = null;
  try {
    [status, appeals] = await Promise.all([
      api<AccountStatus>('/api/v1/account-status'),
      api<MyAppeal[]>('/api/v1/appeals?limit=50'),
    ]);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('standing.loadError');
  }

  const appealedDecisions = new Set(appeals.map((appeal) => appeal.decisionId));

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.standing')}</h1>
      </div>

      {error || !status ? (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{error ?? t('standing.loadError')}</p>
          <Link href="/settings/standing" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : (
        <>
          <section className="nx-card p-16" aria-labelledby="summary-heading">
            <h2 id="summary-heading" className="text-base font-semibold">
              {status.inGoodStanding ? t('standing.good') : t('standing.actionOnAccount')}
            </h2>
            <p className="mt-4 text-sm text-text-muted">
              {status.activeStrikes === 0
                ? t('standing.noStrikes')
                : t('standing.strikes', { count: status.activeStrikes })}
              {status.nextStrikeExpiry
                ? t('standing.nextExpiry', { when: relativeTime(status.nextStrikeExpiry) })
                : ''}
            </p>
            {status.restrictions.length > 0 ? (
              <ul className="mt-12 space-y-4 text-sm">
                {status.restrictions.map((restriction) => (
                  <li key={`${restriction.capability}-${restriction.expiresAt ?? ''}`}>
                    <span className="font-medium text-text">
                      {words(restriction.capability, t)}
                    </span>
                    <span className="text-text-muted">
                      {restriction.expiresAt
                        ? t('standing.until', { date: absoluteTime(restriction.expiresAt) })
                        : t('standing.noEnd')}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section aria-labelledby="notices-heading" className="space-y-8">
            <h2 id="notices-heading" className="text-base font-semibold">
              {t('standing.decisions')}
            </h2>
            {status.notices.length === 0 ? (
              <p className="nx-card p-16 text-sm text-text-muted">{t('standing.noDecisions')}</p>
            ) : (
              <ul className="space-y-8">
                {status.notices.map((notice) => (
                  <li key={notice.enforcementId} className="nx-card p-16">
                    <p className="text-sm font-semibold text-text">{words(notice.action, t)}</p>
                    <p className="mt-2 text-xs text-text-muted">
                      <time dateTime={notice.createdAt} title={absoluteTime(notice.createdAt)}>
                        {relativeTime(notice.createdAt)}
                      </time>
                      {notice.policyRule ? t('standing.rule', { rule: notice.policyRule }) : ''}
                      {notice.expiresAt
                        ? t('standing.ends', { date: absoluteTime(notice.expiresAt) })
                        : ''}
                    </p>
                    {notice.reason ? (
                      <p className="mt-8 text-sm text-text">{words(notice.reason, t)}</p>
                    ) : null}
                    {notice.appealable && notice.decisionId ? (
                      appealedDecisions.has(notice.decisionId) ? (
                        <p className="mt-8 text-xs text-text-muted">{t('standing.appealed')}</p>
                      ) : (
                        <AppealForm decisionId={notice.decisionId} />
                      )
                    ) : (
                      <p className="mt-8 text-xs text-text-subtle">{t('standing.notAppealable')}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="appeals-heading" className="space-y-8">
            <h2 id="appeals-heading" className="text-base font-semibold">
              {t('standing.yourAppeals')}
            </h2>
            {appeals.length === 0 ? (
              <p className="nx-card p-16 text-sm text-text-muted">{t('standing.noAppeals')}</p>
            ) : (
              <ul className="space-y-8">
                {appeals.map((appeal) => (
                  <li key={appeal.appealId} className="nx-card p-16">
                    <p className="text-sm font-semibold text-text">
                      {appeal.outcome
                        ? (lookup(OUTCOME, appeal.outcome, t) ?? words(appeal.outcome, t))
                        : (lookup(APPEAL_STATUS, appeal.status, t) ?? words(appeal.status, t))}
                    </p>
                    <p className="mt-2 text-xs text-text-muted">
                      {t('standing.filed', { when: relativeTime(appeal.createdAt) })}
                      {!appeal.decidedAt && appeal.slaDeadline
                        ? t('standing.reviewDue', { date: absoluteTime(appeal.slaDeadline) })
                        : ''}
                      {appeal.decidedAt
                        ? t('standing.decided', { when: relativeTime(appeal.decidedAt) })
                        : ''}
                    </p>
                    {appeal.outcomeNote ? (
                      <p className="mt-8 whitespace-pre-wrap text-sm text-text">
                        {appeal.outcomeNote}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
