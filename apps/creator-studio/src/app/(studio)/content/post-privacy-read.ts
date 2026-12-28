import { checkedPrivacy, REPLY_OPTIONS, pageReplyScopeAllowed } from './post-privacy';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Describe only saved settings, not eligibility or effective access for another viewer. */
export function readPostPrivacyLabel(raw: Record<string, unknown>): string {
  const stored = checkedPrivacy(raw);
  if (!stored) return 'Reply and reshare settings unavailable.';
  const ordinaryAuthor =
    typeof raw.authorId === 'string' && UUID.test(raw.authorId) && raw.authorPage == null;
  const pageAuthor =
    raw.authorId == null &&
    raw.authorPage !== null &&
    typeof raw.authorPage === 'object' &&
    !Array.isArray(raw.authorPage) &&
    typeof (raw.authorPage as Record<string, unknown>).pageId === 'string' &&
    UUID.test((raw.authorPage as Record<string, unknown>).pageId as string);
  const label = REPLY_OPTIONS.find((option) => option.value === stored.replySettings)?.label;
  const reply =
    pageReplyScopeAllowed(stored.replySettings) || ordinaryAuthor
      ? label
      : pageAuthor
        ? 'Legacy account-relationship setting (not page followers or friends)'
        : 'Account relationship scope unavailable';
  return (
    'Reply setting: ' +
    reply +
    '. Reshare setting: ' +
    (stored.allowReshare ? 'Allowed' : 'Not allowed') +
    '.'
  );
}
