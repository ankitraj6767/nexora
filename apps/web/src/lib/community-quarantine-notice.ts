import type { CommunityView } from './types';
import type { Viewer } from './viewer';
import { isKnownReportReason } from './report-reason-label';

const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
export type MemberQuarantineNotice = { reasonCode: string; expiresAt: string };
export function memberQuarantineNotice(
  community: CommunityView,
  viewer: Viewer,
  now = Date.now(),
): MemberQuarantineNotice | null {
  // The API projects this only for an actual active non-banned member. Check the current viewer's
  // shell defensively and do not derive a notice from the bare quarantined boolean or arbitrary codes.
  if (
    viewer.kind !== 'signed-in' ||
    viewer.me.isSelf !== true ||
    community.quarantined !== true ||
    community.canRead !== true ||
    community.viewerBanned !== false ||
    !['OWNER', 'MODERATOR', 'MEMBER'].includes(community.viewerRole ?? '')
  )
    return null;
  const notice = community.quarantineNotice;
  if (
    !notice ||
    !isKnownReportReason(notice.reasonCode) ||
    typeof notice.expiresAt !== 'string' ||
    !UTC_INSTANT.test(notice.expiresAt)
  )
    return null;
  const expires = Date.parse(notice.expiresAt);
  if (
    !Number.isFinite(expires) ||
    !Number.isFinite(now) ||
    expires <= now ||
    new Date(expires).toISOString().slice(0, 19) !== notice.expiresAt.slice(0, 19)
  )
    return null;
  return { reasonCode: notice.reasonCode, expiresAt: notice.expiresAt };
}
