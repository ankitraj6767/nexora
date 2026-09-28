import { cache } from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { absoluteTime } from '@/lib/format';
import { NOINDEX, publicMetadata } from '@/lib/seo';
import {
  categoryLabel,
  formatCell,
  formatDay,
  formatDuration,
  isReportId,
  type TransparencyDimension,
} from '@/lib/transparency';
import type { TransparencyCell, TransparencyReportView } from '@/lib/types';
import { getFormatLocale, getT } from '@/i18n/server';
import type { Translator } from '@/i18n/translate';

/**
 * One published report — `GET /api/v1/transparency/reports/{id}`, anonymous.
 *
 * `cache()` so the metadata and the page share one read. A draft answers 404 exactly like an unknown id, and
 * so does anything that is not a UUID; both become this app's not-found page. Any other failure is thrown to
 * the error boundary, which offers a retry, rather than being passed off as "no such report".
 */
const loadReport = cache(async (reportId: string): Promise<TransparencyReportView | null> => {
  if (!isReportId(reportId)) {
    return null;
  }
  try {
    return await api<TransparencyReportView>(
      `/api/v1/transparency/reports/${encodeURIComponent(reportId)}`,
      { anonymous: true },
    );
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
      return null;
    }
    throw error;
  }
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ reportId: string }>;
}): Promise<Metadata> {
  const { reportId } = await params;
  const [t, locale, report] = await Promise.all([getT(), getFormatLocale(), loadReport(reportId)]);
  if (!report) {
    return { title: t('errors.notFoundTitle'), robots: NOINDEX };
  }
  return publicMetadata({
    title: t('transparency.reportTitle', {
      start: formatDay(report.periodStart, locale),
      end: formatDay(report.periodEnd, locale),
    }),
    description: t('transparency.metaDescription', { brand: brand.name }),
    path: `/transparency/${report.id}`,
    type: 'article',
    publishedTime: report.publishedAt,
    indexable: true,
  });
}

/** A labelled figure in a section's summary row. */
function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-surface-sunken p-12">
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="mt-4 text-lg font-semibold tabular-nums text-text">{value}</dd>
    </div>
  );
}

/** A category breakdown, every row as published (suppressed rows included), then its total when it has one. */
function Breakdown({
  t,
  locale,
  caption,
  dimension,
  rows,
  total,
}: {
  t: Translator;
  locale: string;
  caption: string;
  dimension: TransparencyDimension;
  rows: Record<string, TransparencyCell> | undefined;
  total?: TransparencyCell;
}) {
  const entries = Object.entries(rows ?? {});
  if (entries.length === 0) {
    return null;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="pb-8 text-start text-sm font-semibold text-text">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-xs text-text-muted">
            <th scope="col" className="py-8 pe-16 text-start font-normal">
              {t('transparency.category')}
            </th>
            <th scope="col" className="py-8 text-end font-normal">
              {t('transparency.count')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {entries.map(([name, cell]) => (
            <tr key={name}>
              <th scope="row" className="py-8 pe-16 text-start font-normal text-text">
                {categoryLabel(t, dimension, name)}
              </th>
              <td className="py-8 text-end tabular-nums text-text">{formatCell(cell, locale)}</td>
            </tr>
          ))}
        </tbody>
        {total !== undefined ? (
          <tfoot>
            <tr className="border-t border-border">
              <th scope="row" className="py-8 pe-16 text-start font-semibold text-text">
                {t('transparency.total')}
              </th>
              <td className="py-8 text-end font-semibold tabular-nums text-text">
                {formatCell(total, locale)}
              </td>
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

function Section({
  id,
  title,
  lead,
  children,
}: {
  id: string;
  title: string;
  lead: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="nx-card space-y-16 p-16">
      <div>
        <h2 id={id} className="text-lg">
          {title}
        </h2>
        <p className="mt-4 text-sm text-text-muted">{lead}</p>
      </div>
      {children}
    </section>
  );
}

/**
 * A published transparency report, every section of its body.
 *
 * Indexable: it is public by design and carries aggregates only. Figures are rendered exactly as published —
 * a suppressed cell stays `"<10"` — with the note on what that means above the first table, where somebody
 * reading down the page meets it before the first "<10".
 */
export default async function TransparencyReportPage({
  params,
}: {
  params: Promise<{ reportId: string }>;
}) {
  const { reportId } = await params;
  const [t, locale, report] = await Promise.all([getT(), getFormatLocale(), loadReport(reportId)]);
  if (!report) {
    notFound();
  }

  const { body } = report;
  const threshold =
    report.suppressionThreshold > 0
      ? report.suppressionThreshold
      : (body.suppressionThreshold ?? 10);
  const marker = `<${threshold}`;
  const cell = (value: TransparencyCell | undefined) => formatCell(value, locale);

  return (
    <article className="space-y-16">
      <header>
        <Link
          href="/transparency"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('transparency.backToList')}
        </Link>
        <h1 className="mt-4 text-xl">
          {t('transparency.reportTitle', {
            start: formatDay(report.periodStart, locale),
            end: formatDay(report.periodEnd, locale),
          })}
        </h1>
        <p className="mt-4 text-xs text-text-muted">
          <time dateTime={report.publishedAt}>
            {t('transparency.publishedOn', { date: absoluteTime(report.publishedAt, locale) })}
          </time>
        </p>
      </header>

      <aside
        aria-labelledby="suppression-note"
        className="rounded-md border border-border bg-surface-sunken p-12"
      >
        <h2 id="suppression-note" className="text-sm font-semibold text-text">
          {t('transparency.suppressionTitle', { marker })}
        </h2>
        <p className="mt-4 text-sm text-text-muted">
          {t('transparency.suppressionBody', { k: threshold, marker })}
        </p>
      </aside>

      {body.reports ? (
        <Section
          id="section-reports"
          title={t('transparency.reports')}
          lead={t('transparency.reportsLead')}
        >
          <Breakdown
            t={t}
            locale={locale}
            caption={t('transparency.byReason')}
            dimension="reason"
            rows={body.reports.breakdown}
            total={body.reports.total}
          />
        </Section>
      ) : null}

      {body.cases ? (
        <Section
          id="section-cases"
          title={t('transparency.cases')}
          lead={t('transparency.casesLead')}
        >
          <Breakdown
            t={t}
            locale={locale}
            caption={t('transparency.bySource')}
            dimension="source"
            rows={body.cases.breakdown}
            total={body.cases.total}
          />
        </Section>
      ) : null}

      {body.decisions ? (
        <Section
          id="section-decisions"
          title={t('transparency.decisions')}
          lead={t('transparency.decisionsLead')}
        >
          <dl className="grid grid-cols-2 gap-8">
            <Figure label={t('transparency.decisionsTotal')} value={cell(body.decisions.total)} />
            <Figure label={t('transparency.reversed')} value={cell(body.decisions.reversed)} />
          </dl>
          <Breakdown
            t={t}
            locale={locale}
            caption={t('transparency.byAction')}
            dimension="action"
            rows={body.decisions.byAction}
            total={body.decisions.total}
          />
          <Breakdown
            t={t}
            locale={locale}
            caption={t('transparency.byReason')}
            dimension="reason"
            rows={body.decisions.byReason}
            total={body.decisions.total}
          />
        </Section>
      ) : null}

      {body.appeals ? (
        <Section
          id="section-appeals"
          title={t('transparency.appeals')}
          lead={t('transparency.appealsLead')}
        >
          <dl className="grid grid-cols-1 gap-8 sm:grid-cols-3">
            <Figure label={t('transparency.filed')} value={cell(body.appeals.filed)} />
            <Figure label={t('transparency.decided')} value={cell(body.appeals.decided)} />
            <Figure label={t('transparency.overturned')} value={cell(body.appeals.overturned)} />
          </dl>
          <Breakdown
            t={t}
            locale={locale}
            caption={t('transparency.byOutcome')}
            dimension="outcome"
            rows={body.appeals.byOutcome}
            total={body.appeals.decided}
          />
        </Section>
      ) : null}

      {body.timeToDecision ? (
        <Section
          id="section-time"
          title={t('transparency.timeToDecision')}
          lead={t('transparency.timeToDecisionLead')}
        >
          <dl className="grid grid-cols-2 gap-8">
            <Figure
              label={t('transparency.decidedCases')}
              value={cell(body.timeToDecision.decidedCases)}
            />
            <Figure
              label={t('transparency.median')}
              value={
                typeof body.timeToDecision.medianSeconds === 'number'
                  ? formatDuration(body.timeToDecision.medianSeconds, locale)
                  : '—'
              }
            />
          </dl>
          {typeof body.timeToDecision.medianSeconds !== 'number' ? (
            <p className="text-xs text-text-muted">{t('transparency.medianWithheld')}</p>
          ) : null}
        </Section>
      ) : null}

      {body.geoRestrictions ? (
        <Section id="section-geo" title={t('transparency.geo')} lead={t('transparency.geoLead')}>
          <dl className="grid grid-cols-2 gap-8">
            <Figure label={t('transparency.geoTotal')} value={cell(body.geoRestrictions.total)} />
            <Figure
              label={t('transparency.geoLegal')}
              value={cell(body.geoRestrictions.fromLegalNotices)}
            />
          </dl>
        </Section>
      ) : null}
    </article>
  );
}
