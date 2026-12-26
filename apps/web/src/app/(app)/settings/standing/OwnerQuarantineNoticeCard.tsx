import type { Translator } from '@/i18n/translate';
import type { OwnerQuarantineNotice } from './standing-view';

/** Own account-status projection only. The existing appeal control remains separately gated. */
export function OwnerQuarantineNoticeCard({
  notice,
  t,
}: {
  notice: OwnerQuarantineNotice;
  t: Translator;
}) {
  return (
    <section
      aria-label={t('standing.ownerQuarantineTitle')}
      className="mt-8 rounded-md border border-border p-12 space-y-8"
    >
      <h3 className="text-sm font-semibold text-text">{t('standing.ownerQuarantineTitle')}</h3>
      <p className="text-xs text-text-muted break-all">
        {t('standing.ownerQuarantineReference', { id: notice.communityId })}
      </p>
      <p className="text-xs font-medium text-text">{t('standing.ownerQuarantineExplanation')}</p>
      <p className="whitespace-pre-wrap break-words text-sm text-text">{notice.ownerExplanation}</p>
      <p className="text-xs font-medium text-text">{t('standing.ownerQuarantineRemediation')}</p>
      <p className="whitespace-pre-wrap break-words text-sm text-text">{notice.ownerRemediation}</p>
    </section>
  );
}
