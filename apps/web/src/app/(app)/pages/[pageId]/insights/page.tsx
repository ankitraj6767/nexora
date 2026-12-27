import type { Metadata } from 'next';
import { getFormatLocale, getT } from '@/i18n/server';
import { api, ApiError } from '@/lib/api';
import { NOINDEX } from '@/lib/seo';
import type { PageInsights } from '@/lib/types';
import { ManageHeader, ManageRefused, loadManagedPage } from '../manage';
import { ReconcileButton } from './ReconcileButton';
import { PageInsightsScope } from './PageInsightsScope';
import { getViewer } from '@/lib/viewer';
import { pageSettingsId } from '@/lib/page-settings-receipt';
import {
  exactPageInsights,
  pageInsightsScope,
  PAGE_INSIGHT_WINDOWS as WINDOWS,
} from '@/lib/page-insights-receipt';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('pages.insights.title'), robots: NOINDEX };
}

/** The windows offered. The server accepts 1–90 days and defaults to 28. */
const DEFAULT_WINDOW = 28;

/**
 * A page's audience numbers, for its role holders (analysts included).
 *
 * <h2>Only what is measured, labelled as what it is</h2>
 * `GET /pages/{id}/insights` reports follower growth and nothing else. New follows are *gross*: an unfollow
 * deletes its row and leaves nothing to count, so while the server says `netGrowthOnly` this page says so in
 * words beside the number rather than letting "+40" read as net growth. Post performance and demographics are
 * named as not measured rather than shown as zeros — a zero would present a missing measurement as a result.
 *
 * Day boundaries are UTC on the server, so two admins in different zones see the same chart; the table's
 * dates are the server's calendar dates, not re-localised.
 */
export default async function PageInsightsPage({
  params,
  searchParams,
}: {
  params: Promise<{ pageId: string }>;
  searchParams: Promise<{ days?: string }>;
}) {
  const [{ pageId }, { days: rawDays }] = await Promise.all([params, searchParams]);
  const [page, t, locale, viewer] = await Promise.all([
    loadManagedPage(pageId),
    getT(),
    getFormatLocale(),
    getViewer().catch(() => null),
  ]);
  const count = new Intl.NumberFormat(locale);
  const days = WINDOWS.find((option) => String(option) === rawDays) ?? DEFAULT_WINDOW;

  const scope = pageInsightsScope(
    page,
    pageId,
    viewer?.kind === 'signed-in' ? viewer.me.userId : null,
    days,
  );
  if (
    !scope &&
    viewer?.kind === 'signed-in' &&
    pageSettingsId(viewer.me.userId) &&
    page.id === pageId &&
    pageSettingsId(page.ownerUserId) &&
    page.viewerRole == null
  ) {
    return (
      <div className="space-y-16">
        <ManageHeader page={page} title={t('pages.insights.title')} />
        <ManageRefused page={page} adminOnly={false} />
      </div>
    );
  }

  let insights: PageInsights | null = null;
  let refused = false;
  try {
    if (scope)
      insights = exactPageInsights(
        await api<PageInsights>(`/api/v1/pages/${page.id}/insights?days=${days}`, {
          expectedStatus: 200,
          rejectRedirect: true,
          noRetry: true,
        }),
        pageId,
        days,
      );
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      refused = true;
    }
  }
  if (refused) {
    return (
      <div className="space-y-16">
        <ManageHeader page={page} title={t('pages.insights.title')} />
        <ManageRefused page={page} adminOnly={false} />
      </div>
    );
  }

  const max = insights ? Math.max(1, ...insights.series.map((point) => point.gained)) : 1;
  const peak = insights ? Math.max(0, ...insights.series.map((point) => point.gained)) : 0;

  return (
    <div className="space-y-24">
      <ManageHeader page={page} title={t('pages.insights.title')} lead={t('pages.insights.lead')} />

      <nav aria-label={t('pages.insights.window')} className="flex flex-wrap gap-8">
        {WINDOWS.map((option) => (
          <a
            key={option}
            href={`/pages/${page.id}/insights?days=${option}`}
            aria-current={option === days ? 'page' : undefined}
            className={
              option === days ? 'nx-btn-primary px-12 text-xs' : 'nx-btn-secondary px-12 text-xs'
            }
          >
            {t('pages.insights.days', { count: option })}
          </a>
        ))}
      </nav>

      {insights === null || !scope ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('pages.insights.loadError')}</p>
          <a href={`/pages/${page.id}/insights?days=${days}`} className="nx-btn-secondary mt-12">
            {t('common.retry')}
          </a>
        </div>
      ) : (
        <PageInsightsScope scope={scope} key={JSON.stringify(scope)}>
          <dl className="grid gap-8 sm:grid-cols-2">
            <div className="nx-card p-16">
              <dt className="text-xs text-text-muted">{t('pages.insights.followersNow')}</dt>
              <dd className="mt-2 text-xl font-bold text-text">
                {count.format(insights.followerCount)}
              </dd>
            </div>
            <div className="nx-card p-16">
              <dt className="text-xs text-text-muted">
                {t('pages.insights.gained', { count: days })}
              </dt>
              <dd className="mt-2 text-xl font-bold text-text">
                {count.format(insights.followersGained)}
              </dd>
            </div>
          </dl>
          {insights.netGrowthOnly ? (
            <p className="rounded-md bg-surface-sunken px-12 py-8 text-xs text-text-muted">
              {t('pages.insights.grossCaveat')}
            </p>
          ) : null}

          <section aria-labelledby="growth-heading" className="space-y-8">
            <h2 id="growth-heading" className="text-base font-semibold text-text">
              {t('pages.insights.chartTitle')}
            </h2>
            {insights.series.every((point) => point.gained === 0) ? (
              <p className="nx-card p-24 text-center text-sm text-text-muted">
                {t('pages.insights.empty')}
              </p>
            ) : (
              <figure className="nx-card p-16">
                {/* Decorative bars; the table below carries the same numbers for assistive technology. */}
                <div aria-hidden="true" className="flex h-96 items-end gap-2">
                  {insights.series.map((point) => (
                    <div
                      key={point.date}
                      title={`${point.date}: ${point.gained}`}
                      className={`flex-1 rounded-sm ${point.gained === 0 ? 'bg-border' : 'bg-accent'}`}
                      style={{ height: `${Math.max(2, (point.gained / max) * 100)}%` }}
                    />
                  ))}
                </div>
                <figcaption className="mt-8 text-2xs text-text-subtle">
                  {t('pages.insights.chartSummary', { count: insights.series.length, peak })}
                </figcaption>
              </figure>
            )}
            <details className="nx-card p-12 text-sm">
              <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-text">
                {t('pages.insights.showTable')}
              </summary>
              <table className="mt-8 w-full text-start text-xs">
                <caption className="sr-only">{t('pages.insights.chartTitle')}</caption>
                <thead>
                  <tr className="text-text-muted">
                    <th scope="col" className="py-4 text-start font-medium">
                      {t('pages.insights.tableDate')}
                    </th>
                    <th scope="col" className="py-4 text-end font-medium">
                      {t('pages.insights.tableGained')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {insights.series.map((point) => (
                    <tr key={point.date}>
                      <td className="py-4">
                        <time dateTime={point.date}>{point.date}</time>
                      </td>
                      <td className="py-4 text-end tabular-nums">{point.gained}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
            <p className="text-2xs text-text-subtle">{t('pages.insights.utcNote')}</p>
          </section>

          <section aria-labelledby="not-measured-heading" className="nx-card space-y-4 p-16">
            <h2 id="not-measured-heading" className="text-sm font-semibold text-text">
              {t('pages.insights.notMeasured')}
            </h2>
            <ul className="list-disc space-y-2 ps-16 text-xs text-text-muted">
              <li>{t('pages.insights.notMeasuredUnfollows')}</li>
              <li>{t('pages.insights.notMeasuredPosts')}</li>
              <li>{t('pages.insights.notMeasuredDemographics')}</li>
            </ul>
          </section>

          {scope.role === 'ADMIN' ? (
            <section aria-labelledby="reconcile-heading" className="nx-card space-y-8 p-16">
              <h2 id="reconcile-heading" className="text-sm font-semibold text-text">
                {t('pages.insights.reconcileTitle')}
              </h2>
              <p className="text-xs text-text-muted">{t('pages.insights.reconcileHint')}</p>
              <ReconcileButton scope={scope} />
            </section>
          ) : null}
        </PageInsightsScope>
      )}
    </div>
  );
}
