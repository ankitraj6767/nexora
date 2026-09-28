import Link from 'next/link';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { absoluteTime } from '@/lib/format';
import { publicMetadata } from '@/lib/seo';
import { formatDay } from '@/lib/transparency';
import type { Page, TransparencyReportSummary } from '@/lib/types';
import { getFormatLocale, getT } from '@/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return publicMetadata({
    title: t('transparency.title'),
    description: t('transparency.metaDescription', { brand: brand.name }),
    path: '/transparency',
    // Public by design: aggregate counts only, small cells suppressed, drafts never listed.
    indexable: true,
  });
}

/**
 * Published transparency reports — `GET /api/v1/transparency/reports`, newest first, as a cursor `Page`.
 *
 * Read anonymously even for a signed-in reader: the list is the same for everybody, and a public page built
 * from a personal request is how a public surface starts depending on who is looking.
 */
export default async function TransparencyPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const { cursor } = await searchParams;
  const [t, locale] = await Promise.all([getT(), getFormatLocale()]);

  let page: Page<TransparencyReportSummary> | null = null;
  let error: string | null = null;
  try {
    const query = new URLSearchParams({ limit: '20' });
    if (cursor) {
      query.set('cursor', cursor);
    }
    page = await api<Page<TransparencyReportSummary>>(
      `/api/v1/transparency/reports?${query.toString()}`,
      { anonymous: true },
    );
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('transparency.loadError');
  }

  return (
    <div className="space-y-16">
      <header>
        <h1 className="text-xl">{t('transparency.title')}</h1>
        <p className="mt-4 max-w-prose text-sm text-text-muted">{t('transparency.lead')}</p>
      </header>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/transparency" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {page && page.items.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('transparency.empty')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('transparency.emptyBody')}
          </p>
        </div>
      ) : null}

      {page && page.items.length > 0 ? (
        <>
          <ul className="nx-card divide-y divide-border">
            {page.items.map((report) => (
              <li key={report.id}>
                <Link
                  href={`/transparency/${report.id}`}
                  className="nx-focusable flex items-center justify-between gap-16 p-16 hover:bg-surface-hover"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-text">
                      {t('transparency.period', {
                        start: formatDay(report.periodStart, locale),
                        end: formatDay(report.periodEnd, locale),
                      })}
                    </span>
                    <time
                      dateTime={report.publishedAt}
                      className="mt-2 block text-xs text-text-muted"
                    >
                      {t('transparency.publishedOn', {
                        date: absoluteTime(report.publishedAt, locale),
                      })}
                    </time>
                  </span>
                  <span
                    aria-hidden="true"
                    className="inline-block shrink-0 text-text-subtle rtl:-scale-x-100"
                  >
                    →
                  </span>
                </Link>
              </li>
            ))}
          </ul>

          {page.nextCursor ? (
            <div className="flex justify-center pb-32">
              <Link
                href={`/transparency?cursor=${encodeURIComponent(page.nextCursor)}`}
                className="nx-btn-secondary"
              >
                {t('common.more')}
              </Link>
            </div>
          ) : (
            <p className="pb-32 text-center text-sm text-text-muted">{t('common.endOfList')}</p>
          )}
        </>
      ) : null}
    </div>
  );
}
