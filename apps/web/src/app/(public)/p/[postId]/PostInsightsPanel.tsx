import type { PostInsights } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { getFormatLocale, getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';

/**
 * The author's own numbers for one post — `GET /posts/{postId}/insights`.
 *
 * Rendered only for the author, and only when the read succeeded: everybody else gets `404 POST_NOT_FOUND`
 * (indistinguishable from a missing post), and the page drops the panel on that rather than showing an error,
 * since there is nothing the reader could do about it.
 *
 * A description list, so each number is read with its label. `asOf` is shown because these are a snapshot, not
 * a live counter.
 */
const METRICS = [
  { key: 'impressions', label: 'postInsights.impressions' },
  { key: 'uniqueViewers', label: 'postInsights.uniqueViewers' },
  { key: 'reactions', label: 'postInsights.reactions' },
  { key: 'comments', label: 'postInsights.comments' },
  { key: 'shares', label: 'postInsights.shares' },
  { key: 'reposts', label: 'postInsights.reposts' },
  { key: 'quotes', label: 'postInsights.quotes' },
] as const satisfies readonly { key: keyof PostInsights; label: MessageKey }[];

export async function PostInsightsPanel({ insights }: { insights: PostInsights }) {
  const [t, locale] = await Promise.all([getT(), getFormatLocale()]);
  const number = new Intl.NumberFormat(locale);
  return (
    <section aria-labelledby="post-insights-heading" className="nx-card p-16">
      <div className="flex flex-wrap items-baseline justify-between gap-8">
        <h2 id="post-insights-heading" className="text-base font-semibold text-text">
          {t('postInsights.title')}
        </h2>
        <p className="text-xs text-text-muted">
          {t('postInsights.onlyYou')}{' '}
          <time dateTime={insights.asOf} title={absoluteTime(insights.asOf, locale)}>
            {t('postInsights.asOf', { time: relativeTime(insights.asOf, locale) })}
          </time>
        </p>
      </div>
      <dl className="mt-12 grid grid-cols-2 gap-8 sm:grid-cols-4">
        {METRICS.map((metric) => (
          <div key={metric.key} className="rounded-md bg-surface-sunken p-8">
            <dt className="text-xs text-text-muted">{t(metric.label)}</dt>
            <dd className="text-lg font-semibold text-text">
              {number.format(insights[metric.key])}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-8 text-xs text-text-subtle">{t('postInsights.viewsNote')}</p>
    </section>
  );
}
