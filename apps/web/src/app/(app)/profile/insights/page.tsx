import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { getFormatLocale, getT } from '@/i18n/server';
import { NOINDEX } from '@/lib/seo';
import {
  checkedFollowerSeries,
  checkedEngagementSeries,
  INSIGHT_WINDOWS,
  selectedInsightWindow,
} from '@/lib/creator-insight-receipt';
import type { InsightWindow } from '@/lib/creator-insight-receipt';
import type { Translator } from '@/i18n/translate';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('profile.insights.title'), robots: NOINDEX };
}
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HANDLE = /^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$/;
type Read<T> = { kind: 'ready'; series: T } | { kind: 'denied' | 'unavailable' };
async function readSeries<T>(
  endpoint: string,
  window: InsightWindow,
  check: (raw: unknown, window: InsightWindow) => T | null,
): Promise<Read<T>> {
  try {
    const series = check(
      await api<unknown>(endpoint, {
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        cache: 'no-store',
      }),
      window,
    );
    return series ? { kind: 'ready', series } : { kind: 'unavailable' };
  } catch (error) {
    return error instanceof ApiError && error.status === 403
      ? { kind: 'denied' }
      : { kind: 'unavailable' };
  }
}
function Notice({
  kind,
  t,
  days,
}: {
  kind: 'denied' | 'unavailable';
  t: Translator;
  days: InsightWindow;
}) {
  return (
    <div role="alert" className="nx-card p-16 space-y-8 text-sm">
      <p>{t(kind === 'denied' ? 'profile.insights.denied' : 'profile.insights.unavailable')}</p>
      {kind === 'unavailable' ? (
        <a href={`/profile/insights?days=${days}`} className="nx-btn-secondary">
          {t('common.retry')}
        </a>
      ) : null}
    </div>
  );
}

/** Own, aggregated native counts. The two permissioned series may fail independently. */
export default async function OwnCreatorInsights({
  searchParams,
}: {
  searchParams: Promise<{ days?: string | string[] }>;
}) {
  const days = selectedInsightWindow((await searchParams).days);
  const [viewer, t, locale] = await Promise.all([
    getViewer().catch(() => null),
    getT(),
    getFormatLocale(),
  ]);
  const own =
    viewer?.kind === 'signed-in' &&
    viewer.me.isSelf === true &&
    typeof viewer.me.userId === 'string' &&
    UUID.test(viewer.me.userId)
      ? viewer.me
      : null;
  const back =
    own && typeof own.handle === 'string' && HANDLE.test(own.handle)
      ? `/u/${encodeURIComponent(own.handle)}`
      : '/settings/profile';
  const count = new Intl.NumberFormat(locale);
  const [followers, engagement] =
    own && days !== null
      ? await Promise.all([
          readSeries(
            `/api/v1/creators/me/followers/series?days=${days}`,
            days,
            checkedFollowerSeries,
          ),
          readSeries(
            `/api/v1/creators/me/engagement/series?days=${days}`,
            days,
            checkedEngagementSeries,
          ),
        ])
      : [null, null];
  return (
    <div className="space-y-24">
      <header>
        <a href={back} className="nx-focusable text-sm text-accent-text underline">
          {t(back === '/settings/profile' ? 'profile.publicPage.edit' : 'profile.insights.back')}
        </a>
        <h1 className="mt-8 text-xl">{t('profile.insights.title')}</h1>
        <p className="mt-8 text-sm text-text-muted">{t('profile.insights.lead')}</p>
      </header>
      <nav aria-label={t('profile.insights.window')} className="flex flex-wrap gap-8">
        {INSIGHT_WINDOWS.map((option) => (
          <a
            key={option}
            href={`/profile/insights?days=${option}`}
            aria-current={days === option ? 'page' : undefined}
            className={days === option ? 'nx-btn-primary' : 'nx-btn-secondary'}
          >
            {t('profile.insights.days', { count: option })}
          </a>
        ))}
      </nav>
      {!own ? (
        <div role="alert" className="nx-card p-16 space-y-8">
          <p>{t('profile.insights.ownerUnavailable')}</p>
          <a
            href={`/profile/insights${days === null ? '' : `?days=${days}`}`}
            className="nx-btn-secondary"
          >
            {t('common.retry')}
          </a>
        </div>
      ) : days === null ? (
        <div role="alert" className="nx-card p-16">
          {t('profile.insights.invalidWindow')}
        </div>
      ) : (
        <>
          <section aria-labelledby="followers-insights" className="space-y-12">
            <h2 id="followers-insights" className="text-base font-semibold">
              {t('profile.insights.followers')}
            </h2>
            {followers?.kind === 'ready' ? (
              <>
                <div className="nx-card p-16">
                  <p className="text-sm text-text-muted">{t('profile.insights.followersNow')}</p>
                  <p className="text-xl font-semibold">
                    {count.format(followers.series.followers)}
                  </p>
                  <p className="mt-8 text-xs text-text-muted">
                    {t('profile.insights.utcRange', {
                      from: followers.series.from,
                      to: followers.series.to,
                    })}
                  </p>
                </div>
                <div className="nx-card overflow-x-auto">
                  <table className="w-full text-start text-sm">
                    <caption className="p-12 text-start text-xs text-text-muted">
                      {t('profile.insights.followHistory')}
                    </caption>
                    <thead>
                      <tr>
                        {(['date', 'gained', 'lost', 'net', 'total'] as const).map((key) => (
                          <th scope="col" key={key} className="p-8 text-start">
                            {t(`profile.insights.${key}`)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {followers.series.days.map((row) => (
                        <tr key={row.date} className="border-t border-border">
                          <th scope="row" className="p-8 whitespace-nowrap text-start font-normal">
                            {row.date}
                          </th>
                          <td className="p-8">{count.format(row.gained)}</td>
                          <td className="p-8">{count.format(row.lost)}</td>
                          <td className="p-8">{count.format(row.net)}</td>
                          <td className="p-8">
                            {row.total === undefined
                              ? t('profile.insights.historyUnavailable')
                              : count.format(row.total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <Notice kind={followers?.kind ?? 'unavailable'} t={t} days={days} />
            )}
          </section>
          <section aria-labelledby="engagement-insights" className="space-y-12">
            <h2 id="engagement-insights" className="text-base font-semibold">
              {t('profile.insights.engagement')}
            </h2>
            {engagement?.kind === 'ready' ? (
              <>
                <p className="text-xs text-text-muted">
                  {t('profile.insights.utcRange', {
                    from: engagement.series.from,
                    to: engagement.series.to,
                  })}
                </p>
                <dl className="grid grid-cols-2 gap-8">
                  {(['reactions', 'comments', 'shares', 'impressions'] as const).map((key) => (
                    <div className="nx-card p-16" key={key}>
                      <dt className="text-xs text-text-muted">{t(`profile.insights.${key}`)}</dt>
                      <dd className="mt-2 text-xl font-semibold">
                        {count.format(engagement.series.totals[key])}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="text-sm text-text-muted">
                  {t('profile.insights.coverage', { count: engagement.series.postsCovered })}{' '}
                  {engagement.series.postsTruncated ? t('profile.insights.truncated') : null}{' '}
                  {t('profile.insights.impressionsNote')}
                </p>
                <div className="nx-card overflow-x-auto">
                  <table className="w-full text-start text-sm">
                    <caption className="p-12 text-start text-xs text-text-muted">
                      {t('profile.insights.engagementDays')}
                    </caption>
                    <thead>
                      <tr>
                        {(['date', 'reactions', 'comments', 'shares', 'impressions'] as const).map(
                          (key) => (
                            <th scope="col" key={key} className="p-8 text-start">
                              {t(`profile.insights.${key}`)}
                            </th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {engagement.series.days.map((row) => (
                        <tr className="border-t border-border" key={row.date}>
                          <th scope="row" className="p-8 whitespace-nowrap text-start font-normal">
                            {row.date}
                          </th>
                          {(['reactions', 'comments', 'shares', 'impressions'] as const).map(
                            (key) => (
                              <td className="p-8" key={key}>
                                {count.format(row[key])}
                              </td>
                            ),
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <Notice kind={engagement?.kind ?? 'unavailable'} t={t} days={days} />
            )}
          </section>
        </>
      )}
    </div>
  );
}
