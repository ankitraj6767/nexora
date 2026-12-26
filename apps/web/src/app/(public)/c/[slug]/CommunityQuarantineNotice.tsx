import type { Translator } from '@/i18n/translate';
import type { MemberQuarantineNotice } from '@/lib/community-quarantine-notice';
import { reportReasonLabel } from '@/lib/report-reason-label';
import { absoluteTime } from '@/lib/format';

/** Displays only the closed member notice from the current community projection. Staff notes,
 * report/case identity and the owner's remediation are not present on this surface. */
export function CommunityQuarantineNotice({
  notice,
  owner,
  t,
}: {
  notice: MemberQuarantineNotice;
  owner: boolean;
  t: Translator;
}) {
  return (
    <div className="mt-8 space-y-4 text-xs text-text">
      <p>
        {t('communities.page.quarantineReason', {
          reason: reportReasonLabel(t, notice.reasonCode),
        })}
      </p>
      <p>{t('communities.page.quarantineEnd', { when: absoluteTime(notice.expiresAt) })}</p>
      {owner ? (
        <a href="/settings/standing" className="nx-focusable underline">
          {t('communities.page.quarantineOwnerReview')}
        </a>
      ) : null}
    </div>
  );
}
