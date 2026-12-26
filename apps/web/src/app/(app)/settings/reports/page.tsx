import type { Metadata } from 'next';
import type { MessageKey } from '@/i18n/translate';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { absoluteTime } from '@/lib/format';
import { reportReasonLabel } from '@/lib/report-reason-label';
import { loadOwnReportHistory, type OwnReportEntry } from './report-history';
import { ReportHistoryOwnerScope } from './ReportHistoryOwnerScope';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('reportHistory.title') };
}
const STATUS: Record<OwnReportEntry['status'], MessageKey> = {
  RECEIVED: 'reportHistory.received',
  UNDER_REVIEW: 'reportHistory.underReview',
  REVIEWED: 'reportHistory.reviewed',
};

const TARGET: Record<string, MessageKey> = {
  POST: 'reportHistory.post',
  PROFILE: 'reportHistory.profile',
  COMMENT: 'reportHistory.comment',
  MESSAGE: 'reportHistory.message',
  STORY: 'reportHistory.story',
  COMMUNITY: 'reportHistory.community',
};

export default async function ReportsPage() {
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const viewerId =
    viewer?.kind === 'signed-in' && viewer.me.isSelf === true ? viewer.me.userId : undefined;
  const rows = viewerId ? await loadOwnReportHistory(viewerId) : null;
  return (
    <div className="space-y-16">
      <div>
        <a href="/settings" className="nx-focusable text-sm text-text-muted hover:underline">
          {t('settings.back')}
        </a>
        <h1 className="mt-4 text-xl">{t('reportHistory.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('reportHistory.lead')}</p>
      </div>
      {viewerId && rows !== null ? (
        <ReportHistoryOwnerScope key={viewerId} viewerId={viewerId}>
          {rows.length === 0 ? (
            <div className="nx-card p-24">
              <p className="text-sm text-text">{t('reportHistory.empty')}</p>
            </div>
          ) : (
            <ul className="nx-card divide-y divide-border">
              {rows.map((row) => (
                <li key={row.reportId} className="space-y-4 p-12">
                  <p className="text-sm font-semibold text-text">
                    {reportReasonLabel(t, row.reason)}
                  </p>
                  <p className="text-xs text-text-muted">
                    {t(TARGET[row.targetType] ?? 'reportHistory.otherTarget')}
                  </p>
                  <time dateTime={row.createdAt} className="block text-xs text-text-muted">
                    {absoluteTime(row.createdAt)}
                  </time>
                  <p className="text-sm text-text">
                    {t(row.withdrawn ? 'reportHistory.withdrawn' : STATUS[row.status])}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </ReportHistoryOwnerScope>
      ) : (
        <div role="alert" className="nx-card p-24">
          <p className="text-sm text-text">{t('reportHistory.loadError')}</p>
          <a href="/settings/reports" className="nx-btn-secondary mt-12">
            {t('common.retry')}
          </a>
        </div>
      )}
    </div>
  );
}
