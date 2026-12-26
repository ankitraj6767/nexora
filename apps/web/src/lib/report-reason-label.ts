import type { MessageKey, Translator } from '@/i18n/translate';

/**
 * Human copy for the reasons the server currently defines.
 *
 * Transcribed from `ReportReason` and verified against a live `GET /reports/reasons`. Deliberately
 * plain and non-clinical: somebody reaching this form is often upset, and "Intimate images shared
 * without consent" is findable in a way that "NCII" is not.
 */
const KNOWN_REASONS = new Set([
  'CHILD_SAFETY',
  'TERRORISM_OR_VIOLENT_EXTREMISM',
  'NON_CONSENSUAL_INTIMATE_IMAGERY',
  'VIOLENT_THREAT',
  'HUMAN_EXPLOITATION',
  'SELF_HARM_OR_SUICIDE',
  'UNDERAGE_USER',
  'HATE_SPEECH',
  'HARASSMENT_OR_BULLYING',
  'HARASSMENT_BRIGADING',
  'HARASSMENT_BLOCK_EVASION',
  'GRAPHIC_VIOLENCE',
  'SEXUAL_SOLICITATION',
  'ADULT_SEXUAL_CONTENT',
  'MALWARE_OR_PHISHING_LINK',
  'SCAM_OR_FRAUD',
  'PRIVACY_VIOLATION',
  'ACCOUNT_COMPROMISED',
  'COORDINATED_INAUTHENTIC_BEHAVIOUR',
  'PLATFORM_MANIPULATION',
  'FAKE_ENGAGEMENT',
  'LEGAL_REMOVAL_REQUEST',
  'REGULATED_GOODS',
  'IMPERSONATION',
  'ANIMAL_ABUSE',
  'EATING_DISORDER_PROMOTION',
  'MISINFORMATION_HARMFUL',
  'CIVIC_INTEGRITY',
  'INTELLECTUAL_PROPERTY',
  'SPAM',
  'OFF_TOPIC_OR_COMMUNITY_RULE',
  'SOMETHING_ELSE',
]);

/** Closed public moderation notice code; unknown text is deliberately not rendered as a reason. */
export function isKnownReportReason(reason: unknown): reason is string {
  return typeof reason === 'string' && KNOWN_REASONS.has(reason);
}

/** Sentence-cases an unknown enum value so a newly added server reason is still readable. */
export function reportReasonLabel(t: Translator, reason: string): string {
  if (KNOWN_REASONS.has(reason)) {
    return t(`report.reasons.${reason}` as MessageKey);
  }
  const words = reason.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
