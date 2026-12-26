/**
 * The shapes this console reads from the API.
 *
 * Auth types come from `@nexora/contracts`, which is generated from the API's own OpenAPI document —
 * so they cannot drift. The admin and moderation types below are hand-written, and that is tracked
 * debt rather than a choice: springdoc emits every generated field as optional (it cannot infer
 * non-nullability from a Java record), which turns every field access into a narrowing exercise on
 * screens that are mostly tables.
 *
 * The tradeoff is recorded in TODO.md. What makes it survivable is that these are *read* shapes on a
 * console: a drifted field renders as blank rather than corrupting data, and the Playwright suite
 * asserts the fields the screens actually depend on. The same shortcut on a write path would not be
 * acceptable, which is why the request bodies below are the narrowest possible.
 */

export type {
  TokenResponse,
  LoginResponse,
  MfaChallengeResponse,
  ProfileView,
} from '@nexora/contracts';

/**
 * `GET /api/v1/auth/mfa`.
 *
 * Reachable by a staff account that cannot satisfy its factor requirement — it carries
 * `@PermitStaffFactorEnrolment` — which is what lets the console distinguish "you have no factor" from
 * "your role needs a hardware one". Both arrive as `403 MFA_REQUIRED` otherwise.
 *
 * @property webauthnAvailable whether this deployment can run a passkey ceremony at all. Derived
 *   server-side from whether a relying-party id and origins are configured, so it cannot claim
 *   passkeys work while they are unconfigured.
 * @property webauthnCredentials how many passkeys the caller has enrolled. Distinct from the flag
 *   above: "passkeys work here" and "you have one" are different facts.
 */
export interface MfaStatus {
  totpEnrolled: boolean;
  recoveryCodesRemaining: number;
  methods: string[];
  webauthnCredentials: number;
  webauthnAvailable: boolean;
}

/** Mirrors `NexoraPrincipal.AccountState`. */
export type AccountState =
  | 'PENDING_VERIFICATION'
  | 'ACTIVE'
  | 'DEACTIVATED'
  | 'SUSPENDED'
  | 'BANNED'
  | 'DELETION_PENDING'
  | 'DELETED';

/** Mirrors `platform.security.Role`. */
export type Role =
  | 'USER'
  | 'CREATOR'
  | 'BUSINESS'
  | 'SUPPORT'
  | 'MODERATOR'
  | 'SENIOR_MODERATOR'
  | 'TRUST_SAFETY_ADMIN'
  | 'ANALYST'
  | 'OPERATIONS_ADMIN'
  | 'ADMIN'
  | 'SUPER_ADMIN'
  | 'SERVICE_ACCOUNT';

// ---------------------------------------------------------------- admin

export interface AdminAccount {
  userId: string;
  handle: string;
  displayName: string;
  state: AccountState;
  ageBand?: string;
  accountType?: string;
  region?: string;
  locale?: string;
  staff: boolean;
  restrictedProcessing: boolean;
  lastActiveAt?: string;
  createdAt: string;
}

export interface RoleGrant {
  grantId: string;
  role: Role;
  grantedBy?: string;
  grantedAt: string;
  expiresAt?: string;
  justification?: string;
  active: boolean;
}

export interface AdminSession {
  sessionId: string;
  platform?: string;
  appVersion?: string;
  approximateCity?: string;
  createdAt: string;
  lastSeenAt: string;
  authMethods: string[];
}

export interface AccountDetail {
  account: AdminAccount;
  roles: RoleGrant[];
  sessions: AdminSession[];
}

export interface StaffMember {
  userId: string;
  handle: string;
  displayName: string;
  state: AccountState;
  grants: RoleGrant[];
}

export interface RoleDescription {
  role: Role;
  rank: number;
  kind: string;
  staff: boolean;
  requiresMfa: boolean;
  requiresWebauthn: boolean;
  grantable: boolean;
  permissions: string[];
}

export interface DashboardOverview {
  computedAt: string;
  totalAccounts: number;
  accountsByState: Record<AccountState, number>;
  registeredLast24h: number;
  registeredLast7d: number;
  activeLast24h: number;
  activeLast7d: number;
  activeLast30d: number;
  staffAccounts: number;
  caveats: string[];
  /**
   * Per figure, keyed by the field name above (`totalAccounts`, `activeLast24h`, …). Additive on the server,
   * so optional here: an older API omits it, and a missing entry renders as no source rather than a guess.
   */
  metricSources?: Record<string, MetricSource>;
}
/** `AdminDashboardService.MetricSource`: read from a rollup row, or computed from the owning table. */
export type MetricSource = 'ROLLUP' | 'LIVE';

/** `IncidentService.View` severity and status (`admin_incident`, V1070). */
export type IncidentSeverity = 'SEV1' | 'SEV2' | 'SEV3' | 'SEV4';
export type IncidentStatus = 'OPEN' | 'MITIGATED' | 'RESOLVED';

/** `IncidentService.View`. Times are ISO instants; the mitigation and resolution times follow the status. */
export interface Incident {
  id: string;
  title: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  startedAt: string;
  mitigatedAt: string | null;
  resolvedAt: string | null;
  summary: string | null;
  /** `RB-NN` from docs/operations/RUNBOOKS.md. */
  runbookId: string | null;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

/** `IncidentService.Summary`: unresolved incidents; `bySeverity` has every severity, zeros included. */
export interface IncidentSummary {
  open: number;
  mitigated: number;
  bySeverity: Record<IncidentSeverity, number>;
}

export interface AuditEntry {
  id: string;
  occurredAt: string;
  actorId: string;
  actorRoles: string[];
  actorType: string;
  action: string;
  outcome: string;
  targetType?: string;
  targetId?: string;
  targetUserId?: string;
  justification?: string;
  requestId?: string;
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
}

export interface ChainBreak {
  shardKey: number;
  sequenceNo: number;
  /** Seal findings have no corresponding event row or timestamp. */
  eventId?: string;
  occurredAt?: string;
  detail: string;
}

export type SealStatus =
  | 'OK'
  | 'UNSEALED'
  | 'TRUNCATED'
  | 'REWRITTEN'
  | 'LEDGER_BROKEN'
  | 'ARCHIVE_MISMATCH';
export interface SealCheck {
  shardKey: number;
  status: SealStatus;
  sealsChecked: number;
  lastSealIndex: number;
  lastSealedSeq: number;
  dbTipSeq: number;
  unsealedRows: number;
  archiveChecked: boolean;
  detail: string;
}

export interface ChainVerification {
  intact: boolean;
  rowsChecked: number;
  shardsChecked: number;
  breaks: ChainBreak[];
  /** True for independently cross-checked sealed tips, not unsealed rows beyond the latest seal. */
  headProtected: boolean;
  archiveEnabled: boolean;
  archiveCrossChecked: boolean;
  seals: SealCheck[];
}

// ---------------------------------------------------------------- moderation

export interface QueueSummary {
  queueName: string;
  depth: number;
  overdue: number;
  hourlyCeiling: number;
}

export interface CaseSummary {
  caseId: string;
  reason: string;
  severity: number;
  queueName: string;
  priorityScore: number;
  escalated: boolean;
  status: string;
  targetType: string;
  targetId: string;
  distinctReporters: number;
  slaDeadline: string;
  overdue: boolean;
  createdAt: string;
}

/** Carries no reporter id, by design on the server. */
export interface ReportedDetail {
  reason: string;
  detail?: string;
  withdrawn: boolean;
  createdAt: string;
}

export interface SubjectContext {
  userId: string;
  handle: string;
  activeStrikeWeight: number;
  visibleStrikes: number;
  priorCases: number;
  distinctRecentReporters: number;
}

export interface PriorDecision {
  decisionId: string;
  action: string;
  policyRule: string;
  reversed: boolean;
  createdAt: string;
  requiresConfirmation?: boolean;
  confirmed?: boolean;
  /** True for old unsupported quarantine records; absent is unknown during rolling versions. */
  legacyUnsupportedQuarantine?: boolean;
}

export interface CaseDetail {
  summary: CaseSummary;
  policyVersion?: number;
  minimumRole?: string;
  reports: ReportedDetail[];
  /** Absent for a case about content with no resolvable author (`CaseService.detail`). */
  subject?: SubjectContext;
  assignedToYou: boolean;
  priorDecisions: PriorDecision[];
}

export interface ClaimedCase {
  detail: CaseDetail;
  /** Must be presented with the decision. A stale one is a 409; see the decision form. */
  lockToken: string;
  lockExpiresAt: string;
}

export interface DecisionOutcome {
  decisionId: string;
  action: string;
  policyRule: string;
  labelsApplied: string[];
  restrictionsApplied: string[];
  strikeIssued: boolean;
  awaitingConfirmation: boolean;
}

/** Minimal original decision evidence, supplied only to an eligible independent appeal reviewer. */
export interface OriginalAppealDecision {
  caseId: string;
  action: string;
  policyRule: string;
  durationSeconds?: number | null;
}

export interface QueuedAppeal {
  appealId: string;
  decisionId: string;
  status: string;
  slaDeadline: string;
  overdue: boolean;
  statement?: string;
  structuredReason?: string;
  createdAt: string;
  /** Absence on an older API is not authorization to offer review actions. */
  canAssign?: boolean;
  canDecide?: boolean;
  originalDecision?: OriginalAppealDecision | null;
}

/** `DecisionService.Pending` — a severe decision applied and waiting for a second approver. */
export interface PendingDecision {
  decisionId: string;
  caseId: string;
  action: string;
  policyRule: string;
  createdAt: string;
}

/** Mirrors `AppealEntity.Outcome`. */
export type AppealOutcome = 'UPHELD' | 'OVERTURNED' | 'MODIFIED' | 'INVALID';

/** `AppealService.Decided`. */
export interface AppealDecided {
  appealId: string;
  outcome: AppealOutcome;
  originalReversed: boolean;
}

/** `AdminUserService.ContactDetails`. `email` is absent for a tombstone with no primary address. */
export interface ContactDetails {
  userId: string;
  email?: string;
}

/** `AdminStaffController.RevokedResponse`. */
export interface RoleRevoked {
  role: Role;
  revoked: boolean;
}

// ---------------------------------------------------------------- operations

/**
 * `FeatureFlagController.FlagView`.
 *
 * Carries the rule *count*; the rules themselves are `GET /admin/flags/{key}/rules` (`FlagRules`).
 */
export interface FlagView {
  key: string;
  type: string;
  enabled: boolean;
  rolloutPercent: number;
  killSwitch: boolean;
  ruleCount: number;
  fullyRolledOut: boolean;
}

/** `featureflags.api.RuleDimension`. */
export type FlagRuleDimension =
  | 'USER_ID'
  | 'PLATFORM'
  | 'COUNTRY'
  | 'APP_VERSION'
  | 'ROLE'
  | 'TRUST_LEVEL'
  | 'REGION';

/** `featureflags.api.RuleOperator`. `GTE`/`LT` only for app version and trust level. */
export type FlagRuleOperator = 'IN' | 'NOT_IN' | 'GTE' | 'LT';

/** `FeatureFlagController.RuleView`: one rule, in evaluation order. */
export interface FlagRule {
  dimension: FlagRuleDimension;
  operator: FlagRuleOperator;
  values: string[];
  /** What the flag answers when this rule matches. */
  result: boolean;
}

/** `FeatureFlagController.RulesView`. `evaluable` is false for a kill switch, which ignores targeting. */
export interface FlagRules {
  flagKey: string;
  evaluable: boolean;
  rules: FlagRule[];
}

/** `featureflags.api.StaleFlag`. `fullyRolledOutAt` is an ISO instant sent as a string. */
export interface StaleFlag {
  key: string;
  description?: string;
  fullyRolledOutAt?: string;
}

/** `PageService.VerificationRequestView`. Carries no page name; the page is read separately. */
export interface VerificationRequest {
  id: string;
  pageId: string;
  requestedBy: string;
  state: string;
  decisionNote?: string;
  createdAt: string;
  decidedAt?: string;
}

/** The fields of the public `PageView` this console reads. */
export interface PageSummary {
  id: string;
  slug: string;
  name: string;
  category: string;
  state: string;
  verified: boolean;
  followerCount: number;
}

// ---------------------------------------------------------------- analytics

/**
 * `analytics.api.MetricPoint`.
 *
 * `sampleSize` is absent for a metric that is not actor-scoped. `dimension` is `"all"` for the
 * undifferentiated total, never null.
 */
export interface MetricPoint {
  date: string;
  dimension: string;
  value: number;
  sampleSize?: number;
}

/**
 * `AnalyticsController.MetricResponse`.
 *
 * `counterMetrics` is always populated for a primary metric — the server has no parameter to omit it —
 * and empty when the requested metric is itself a counter-metric.
 */
export interface MetricResponse {
  metric: string;
  kind: 'PRIMARY' | 'COUNTER';
  series: MetricPoint[];
  counterMetrics: Record<string, MetricPoint[]>;
}

/** `AnalyticsController.CohortView`. Cohorts under the minimum bucket size are filtered server-side. */
export interface CohortView {
  cohortDate: string;
  dayOffset: number;
  cohortSize: number;
  retained: number;
  retentionRate: number;
}

/** Mirrors `DecisionEntity.Action`. Ordered least to most severe, which is how the form renders. */
export const DECISION_ACTIONS = [
  'NO_ACTION',
  'EDUCATIONAL_NOTICE',
  'CONTENT_LABEL_SENSITIVE',
  'CONTENT_LABEL_AGE_RESTRICTED',
  'CONTENT_REACH_LIMIT',
  'CONTENT_REMOVAL',
  'WARNING',
  'FEATURE_RESTRICTION',
  'TEMPORARY_SUSPENSION',
  'PERMANENT_BAN',
] as const;

export type DecisionAction = (typeof DECISION_ACTIONS)[number];

/** Actions that require `durationSeconds`. A "temporary" action with no end is a permanent one. */
export const DURATION_REQUIRED: readonly DecisionAction[] = [
  'FEATURE_RESTRICTION',
  'TEMPORARY_SUSPENSION',
];

// ---------------------------------------------------------------- platform envelopes

/**
 * `platform.pagination.Page` — every cursor-paged list.
 *
 * `totalCount` is serialised even when null (`@JsonInclude(ALWAYS)`) and null means "not provided", never
 * zero. `nextCursor` is null at the end of the list.
 */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  totalCount: number | null;
}

/** `NexoraException.FieldError` — one entry of `error.details` on a `400 VALIDATION_FAILED`. */
export interface FieldError {
  field: string;
  code: string;
  message: string;
}

// ---------------------------------------------------------------- announcements

export type AnnouncementSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

/** Derived server-side from `startsAt`, `endsAt` and `withdrawnAt`; never stored. */
export type AnnouncementStatus = 'ACTIVE' | 'SCHEDULED' | 'ENDED' | 'WITHDRAWN';

/** `AnnouncementService.Target`. Empty lists mean "everyone" on that axis. */
export interface AnnouncementTarget {
  platforms: string[];
  countries: string[];
  locales: string[];
}

/**
 * `AnnouncementService.StaffView`.
 *
 * `dismissals` is present only on the single read (`GET /admin/announcements/{id}`), never on the list.
 */
export interface Announcement {
  id: string;
  title: string;
  body: string;
  severity: AnnouncementSeverity;
  target: AnnouncementTarget;
  startsAt: string;
  endsAt?: string;
  dismissible: boolean;
  status: AnnouncementStatus;
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
  updatedBy?: string;
  withdrawnAt?: string;
  dismissals?: number;
}

// ---------------------------------------------------------------- approvals

export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';

/** `ApprovalService.View`. `action` is `ROLE_GRANT` or `ACCOUNT_BAN`. */
export interface Approval {
  id: string;
  action: 'ROLE_GRANT' | 'ACCOUNT_BAN';
  scope: string;
  targetUserId: string;
  role?: Role;
  grantExpiresAt?: string;
  requesterId: string;
  justification: string;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  deciderId?: string;
  decidedAt?: string;
  decisionNote?: string;
  executedAt?: string;
}

// ---------------------------------------------------------------- dead letters

/**
 * `DeadLetterQueueService.Entry`. Carries no payload by design; the single read adds it.
 *
 * `consumerName` absent means the event failed before reaching any handler — a producer-side fault.
 */
export interface DeadLetterEntry {
  id: string;
  originalEventId: string;
  eventType: string;
  aggregateType?: string;
  aggregateId?: string;
  consumerName?: string;
  error?: string;
  attempts: number;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolutionNote?: string;
}

/** `DeadLetterQueueService.Detail`. `replayable` = unresolved and the outbox row exists unpublished. */
export interface DeadLetterDetail {
  entry: DeadLetterEntry;
  payload?: unknown;
  outboxRowExists: boolean;
  outboxPublished: boolean;
  outboxAttempts?: number;
  replayable: boolean;
}

export interface DeadLetterBreakdown {
  eventType: string;
  consumerName?: string;
  count: number;
}

/** `DeadLetterQueueService.Queue` — `GET /admin/dead-letters/summary`. */
export interface DeadLetterQueue {
  unresolved: number;
  oldestCreatedAt?: string;
  breakdown: DeadLetterBreakdown[];
  entries: DeadLetterEntry[];
  note?: string;
}

// ---------------------------------------------------------------- runtime configuration

/**
 * `RuntimeConfigService.Setting`.
 *
 * `min`/`max` are inclusive and, for `DURATION` settings, rendered as ISO-8601 durations. `override` is
 * absent when the default applies. `version` is the optimistic-concurrency token for `expectedVersion`.
 */
export interface RuntimeSetting {
  key: string;
  type: 'INTEGER' | 'DURATION';
  description: string;
  min: string;
  max: string;
  defaultValue: string;
  override?: string;
  effectiveValue: string;
  rateLimit: boolean;
  updatedAt?: string;
  updatedBy?: string;
  version: number;
}

/** `RuntimeConfigService.HistoryEntry`. `newValue` absent is a revert to the default. */
export interface ConfigHistoryEntry {
  id: string;
  key: string;
  oldValue?: string;
  newValue?: string;
  version: number;
  reason?: string;
  changedBy: string;
  changedAt: string;
}

// ---------------------------------------------------------------- security review

export type SignalStatus = 'OPEN' | 'ACKNOWLEDGED' | 'DISMISSED';

/** `SecurityReviewService.SignalView`. */
export interface SecuritySignal {
  id: string;
  type: string;
  subjectType: string;
  subjectUserId?: string;
  score: number;
  detector: string;
  detail: Record<string, string>;
  occurrences: number;
  status: SignalStatus;
  triagedBy?: string;
  triagedAt?: string;
  triageNote?: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface SignalTypeCount {
  type: string;
  signals: number;
  occurrences: number;
  accounts: number;
}

export interface SignalTopAccount {
  userId: string;
  signals: number;
  occurrences: number;
  lastSeenAt: string;
}

/** `SecurityReviewService.GroupSummary`. */
export interface SignalGroupSummary {
  group: 'SUSPICIOUS_LOGINS' | 'SUSPECTED_BOTS' | 'ATO_SEQUENCES' | 'RATE_LIMIT_VIOLATIONS';
  types: string[];
  signals: number;
  occurrences: number;
  open: number;
  lastSeenAt?: string;
  byType: SignalTypeCount[];
  topAccounts: SignalTopAccount[];
}

/** `SecurityReviewService.Summary` — `GET /admin/security/summary`. */
export interface SecuritySummary {
  windowStart: string;
  generatedAt: string;
  groups: SignalGroupSummary[];
}

/** Mirrors `NexoraPrincipal.TrustLevel`. `TR` is restricted. */
export type TrustLevel = 'T0' | 'T1' | 'T2' | 'T3' | 'TR';

/** `RiskScorer.Factor`. */
export interface RiskFactor {
  code: string;
  points: number;
  evidence: number;
}

/** `AccountRiskService.OverrideView`. */
export interface RiskOverride {
  trustLevel: TrustLevel;
  reason: string;
  setBy: string;
  createdAt: string;
  expiresAt: string;
  previousLevel?: TrustLevel;
}

/** `AccountRiskService.RiskView` — `GET /admin/security/accounts/{userId}/risk`. */
export interface AccountRisk {
  userId: string;
  score: number;
  computedLevel: TrustLevel;
  effectiveLevel: TrustLevel;
  factors: RiskFactor[];
  signalCount: number;
  stale: boolean;
  computedAt?: string;
  override?: RiskOverride;
  thresholds: { restricted: number; low: number; t2MaxScore: number; t3MaxScore: number };
}

export type LinkVerdict = 'BLOCKED' | 'SUSPICIOUS' | 'ALLOWED';

/** `LinkReputationService.Entry`. */
export interface LinkReputationEntry {
  id: string;
  domain: string;
  verdict: LinkVerdict;
  reason: string;
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
  expiresAt?: string;
}

/** `LinkReputationService.CheckResult`. `matched` is absent when no entry decides the host. */
export interface LinkCheckResult {
  host: string;
  candidates: string[];
  /** `NONE` when no entry decides the host. */
  verdict: LinkVerdict | 'NONE';
  matched?: LinkReputationEntry;
}

// ---------------------------------------------------------------- data requests

export type DataRequestType = 'EXPORT' | 'DELETION' | 'CORRECTION' | 'RESTRICTION' | 'OBJECTION';

export type DataRequestStatus =
  | 'RECEIVED'
  | 'VERIFIED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'PARTIALLY_FULFILLED'
  | 'REJECTED'
  | 'CANCELLED';

/**
 * `DataRequestAdminService.View`. Lifecycle only, never content.
 *
 * `canCancel`, `canExpedite` and `canRerun` are the server's own answer for this request's state, so the
 * console offers exactly the transitions that would be accepted.
 */
export interface DataRequest {
  id: string;
  userId: string;
  type: DataRequestType;
  status: DataRequestStatus;
  createdAt: string;
  graceEndsAt?: string;
  startedAt?: string;
  completedAt?: string;
  exportAvailable: boolean;
  exportExpiresAt?: string;
  failureReason?: string;
  canCancel: boolean;
  canExpedite: boolean;
  canRerun: boolean;
}
// ---------------------------------------------------------------- moderation browse
/** Mirrors `ModerationBrowseService.CASE_STATUSES`. */
export const CASE_STATUSES = ['OPEN', 'IN_REVIEW', 'DECIDED', 'CLOSED', 'REOPENED'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
/** The report browser's `status` filter: `WITHDRAWN`, or the linked case's status. */
export const REPORT_STATUSES = ['WITHDRAWN', ...CASE_STATUSES] as const;
/** Mirrors `ModerationBrowseService.TARGET_TYPES` — what the report and case lists accept. */
export const LIST_TARGET_TYPES = [
  'POST',
  'COMMENT',
  'MESSAGE',
  'STORY',
  'SHORT_VIDEO',
  'PROFILE',
  'COMMUNITY',
  'PAGE',
] as const;
/**
 * `StaffTargetResolver.LOOKUP_SUPPORTED`, with `USER` as the server's alias for `PROFILE`. What the content
 * lookup accepts; `MESSAGE` is always a `403` there and is not offered.
 */
export const LOOKUP_TARGET_TYPES = [
  'POST',
  'COMMENT',
  'STORY',
  'SHORT_VIDEO',
  'MEDIA',
  'PAGE',
  'COMMUNITY',
  'PROFILE',
] as const;
export type LookupTargetType = (typeof LOOKUP_TARGET_TYPES)[number];
/**
 * `StaffTargetResolver.SUPPORTED`: what a staff-raised case accepts. Short videos and media assets are
 * lookup-only — a case is opened on the post they belong to, which is also what users report.
 */
export const CASE_TARGET_TYPES = [
  'POST',
  'COMMENT',
  'STORY',
  'PAGE',
  'COMMUNITY',
  'PROFILE',
] as const;
export type CaseTargetType = (typeof CASE_TARGET_TYPES)[number];
/** `ReportController.ReasonOption` — `GET /api/v1/reports/reasons`. */
export interface ReasonOption {
  reason: string;
  isCatchAll: boolean;
}
/**
 * `ModerationBrowseService.ReportView`. No reporter id and no reporter text, by design on the server.
 *
 * `status` is `WITHDRAWN` or the linked case's status; `caseStatus` is always the case's.
 */
export interface ReportView {
  reportId: string;
  reason: string;
  targetType: string;
  targetId: string;
  subjectUserId?: string;
  caseId?: string;
  status: string;
  caseStatus?: string;
  withdrawn: boolean;
  withdrawnAt?: string;
  createdAt: string;
}
/** `ModerationBrowseService.AppealState`. */
export interface DecisionAppealState {
  appealId: string;
  status: string;
  outcome?: string;
}
/**
 * `ModerationBrowseService.DecisionView`.
 *
 * `decidedBy` is absent — withheld, not unknown — unless the caller holds `audit:log:search` or made the
 * decision; `decidedByYou` is always present. The server's `decided_by` column is `NOT NULL`, so its absence
 * never means "no reviewer".
 */
export interface DecisionView {
  decisionId: string;
  caseId: string;
  action: string;
  caseReason: string;
  policyRule: string;
  policyVersion: number;
  subjectUserId?: string;
  decidedBy?: string;
  decidedByYou: boolean;
  createdAt: string;
  reversed: boolean;
  reversedAt?: string;
  requiresConfirmation: boolean;
  confirmed: boolean;
  legacyUnsupportedQuarantine?: boolean;
  appeal?: DecisionAppealState;
}
/** `ModerationBrowseService.LabelView`. At most one active per target. */
export interface SafetyLabel {
  labelId: string;
  labelType: string;
  reason?: string;
  caseId?: string;
  appliedAt: string;
}
/**
 * `ModerationBrowseService.ContentSnapshot` — `GET /moderation/content/{type}/{id}`.
 *
 * `content` is type-specific (`PostCaseSnapshots.Snapshot`, `CommentCaseSnapshots.Snapshot`,
 * `StoryCaseSnapshots.Snapshot`, `PageAccess.Summary`, `CommunityAccess.Summary` or
 * `StaffTargetResolver.AccountFacts`), so it is kept as untrusted JSON and rendered field by field.
 */
export interface ContentSnapshot {
  targetType: string;
  targetId: string;
  ownerId?: string;
  content?: Record<string, unknown>;
  labels: SafetyLabel[];
  openCases: CaseSummary[];
  readAt: string;
  /** `StaffTargetResolver.ContentContext`: a comment's post, parent and depth, or a repost's original. */
  context?: ContentContext;
  /** The target's own media with short-lived signed URLs, in author order. */
  media?: MediaView[];
  /** The target has media and the caller lacks `media:asset:read:case`. */
  mediaWithheld?: boolean;
}
/** `StaffTargetResolver.ContentContext`. Snapshots are untrusted JSON, rendered field by field. */
export interface ContentContext {
  parentPost?: Record<string, unknown>;
  parentComment?: Record<string, unknown>;
  /** 0 top-level, 1 a reply, 2 a reply to a reply… */
  threadDepth?: number;
  /** The walk stopped early, so `threadDepth` is a floor. */
  threadDepthCapped?: boolean;
  originalPost?: Record<string, unknown>;
}
/** `media.api.MediaView.Rendition`. `url` is signed and expires at `expiresAt`. */
export interface MediaRendition {
  variant: string;
  url: string;
  expiresAt: string;
  width?: number;
  height?: number;
  contentType?: string;
}
/** `media.api.MediaView`. */
export interface MediaView {
  id: string;
  kind: string;
  status: string;
  contentType?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  altText?: string;
  renditions: MediaRendition[];
  failureCode?: string;
}
/**
 * `CaseNoteService.NoteView` — `GET /moderation/cases/{id}/notes`. Append-only: there is no edit or delete.
 * `kind` is `COMMENT` (a reviewer's note, or a staff-raised case's reason) or `ESCALATION`.
 */
export interface CaseNote {
  noteId: string;
  authorId: string;
  authorHandle?: string;
  byYou: boolean;
  kind: string;
  body: string;
  fromQueue?: string;
  toQueue?: string;
  createdAt: string;
}
/**
 * `CaseMessageService.CaseMessage`. `senderId` is present only on the subject's messages: in a one-to-one
 * conversation the other participant is the reporter, so everybody else is a per-response label (`OTHER_1`…).
 */
export interface CaseMessage {
  messageId: string;
  senderId?: string;
  sender: string;
  bySubject: boolean;
  kind: string;
  body?: string;
  reported: boolean;
  unsent: boolean;
  sentAt: string;
  editedAt?: string;
}
/** `CaseMessageService.CaseMessages` — `GET /moderation/cases/{id}/messages`. */
export interface CaseMessages {
  caseId: string;
  group: boolean;
  before: number;
  after: number;
  windowFrom: string;
  windowTo: string;
  reportedAt: string;
  messages: CaseMessage[];
  readAt: string;
}
/**
 * `StaffCaseService.Opened` — `POST /moderation/cases`. `201` with `created: true`, `200` with the case
 * already open on the target otherwise. `summary` is absent when that existing case sits outside the caller's
 * queues or opt-outs.
 */
export interface StaffCaseOpened {
  created: boolean;
  caseId: string;
  summary?: CaseSummary;
  contained: boolean;
}

// ------------------------------------------------------------------ transparency reports

/** `DRAFT` until the second, deliberate publish step; `PUBLISHED` is served by the anonymous routes. */
export type TransparencyReportStatus = 'DRAFT' | 'PUBLISHED';

/**
 * `TransparencyStatistics.Cell` as serialised: the count, or the suppression marker (`"<10"`) when the
 * count was under the threshold. A suppressed cell carries no value at all, so it is rendered verbatim.
 */
export type TransparencyCell = number | string;

/** A total and its breakdown. The breakdown lists every known category, including empty ones. */
export interface TransparencyTable {
  total: TransparencyCell;
  breakdown: Record<string, TransparencyCell>;
}

/** `TransparencyStatistics.Decisions`. `reversed`: decided in the period, reversed since. */
export interface TransparencyDecisions {
  total: TransparencyCell;
  byAction: Record<string, TransparencyCell>;
  byReason: Record<string, TransparencyCell>;
  reversed: TransparencyCell;
}

export interface TransparencyAppeals {
  filed: TransparencyCell;
  decided: TransparencyCell;
  overturned: TransparencyCell;
  byOutcome: Record<string, TransparencyCell>;
}

/** `medianSeconds` is null when too few cases were decided for a median to be published. */
export interface TransparencyTimeToDecision {
  decidedCases: TransparencyCell;
  medianSeconds: number | null;
}

/** `GEO_RESTRICTION` decisions; `fromLegalNotices` is those raised by a legal notice or legal-removal report. */
export interface TransparencyGeoRestrictions {
  total: TransparencyCell;
  fromLegalNotices: TransparencyCell;
}

/** `TransparencyStatistics.Report` — the stored snapshot a report's `body` holds. */
export interface TransparencyReportBody {
  periodStart: string;
  periodEnd: string;
  suppressionThreshold: number;
  reports: TransparencyTable;
  cases: TransparencyTable;
  decisions: TransparencyDecisions;
  appeals: TransparencyAppeals;
  timeToDecision: TransparencyTimeToDecision;
  geoRestrictions: TransparencyGeoRestrictions;
}

/** `TransparencyReportService.StaffSummary` — one row of `GET /admin/transparency-reports`. */
export interface TransparencyReportSummary {
  id: string;
  /** ISO dates (`YYYY-MM-DD`), both inclusive, UTC. */
  periodStart: string;
  periodEnd: string;
  status: TransparencyReportStatus;
  generatedAt: string;
  publishedAt?: string | null;
}

/** `TransparencyReportService.StaffView` — the single read, and the answer to generate and publish. */
export interface TransparencyReport extends TransparencyReportSummary {
  suppressionThreshold: number;
  generatedBy: string;
  publishedBy?: string | null;
  body: TransparencyReportBody;
}

/** `RankingVariant`. `CONTROL` is the shipped weights; `TREATMENT` is the personalised ranking. */
export type RankingVariant = 'CONTROL' | 'TREATMENT';

/**
 * `FeedExperimentService.DailyAggregate` — one day's counts for one variant.
 *
 * `negative` is hides plus not-interested. `negativePerImpression` is null on a day with no impressions,
 * rather than a misleading zero.
 */
export interface FeedExperimentDay {
  /** ISO date (`YYYY-MM-DD`), UTC. */
  day: string;
  variant: RankingVariant;
  pagesServed: number;
  itemsServed: number;
  impressions: number;
  hidePost: number;
  hideAuthor: number;
  notInterested: number;
  negative: number;
  negativePerImpression: number | null;
}

/** `FeedExperimentService.GuardrailConfig` — `nexora.feed.personalisation.guardrail`. */
export interface FeedGuardrailConfig {
  enabled: boolean;
  windowDays: number;
  minImpressions: number;
  maxRelativeIncrease: number;
  minNegativeEvents: number;
}

/**
 * `FeedExperimentService.GuardrailState` — the persisted row.
 *
 * `lastOutcome` is a `GuardrailDecision.Outcome` name (`WITHIN_THRESHOLD`, `REGRESSION`,
 * `INSUFFICIENT_DATA`) or the worker's idle outcomes (`FLAG_OFF`, `FLAG_MISSING`).
 */
export interface FeedGuardrailState {
  flagKey: string;
  state: 'ARMED' | 'TRIPPED';
  armedFrom: string | null;
  lastEvaluatedAt: string | null;
  lastOutcome: string | null;
  controlImpressions: number;
  controlNegative: number;
  treatmentImpressions: number;
  treatmentNegative: number;
  controlRate: number | null;
  treatmentRate: number | null;
  trippedAt: string | null;
  detail: string | null;
}

/** `FeedExperimentService.Overview` — `GET /admin/feed/experiments`. */
export interface FeedExperimentOverview {
  flagKey: string;
  /** `nexora.feed.personalisation.enabled`. */
  experimentEnabled: boolean;
  /** The flag's master switch now. */
  flagEnabled: boolean;
  rolloutPercent: number;
  guardrailConfig: FeedGuardrailConfig;
  /** Null until the guardrail has evaluated once. */
  guardrail: FeedGuardrailState | null;
  /** Newest day first, up to two rows per day (one per variant). */
  days: FeedExperimentDay[];
  /** Pass as `before` for older days; null when there are none. */
  nextCursor: string | null;
}

/** The names `GET /admin/dashboard/series` accepts (`AdminDashboardSeriesService.SeriesMetric`). */
export type DashboardSeriesMetric =
  | 'dau'
  | 'wau'
  | 'mau'
  | 'new_registrations'
  | 'report_rate_per_1k'
  | 'activation_rate'
  | 'feed_ctr'
  | 'time_spent_minutes_per_actor'
  | 'feed_composition_followed_share'
  | 'feed_composition_follow_share'
  | 'feed_composition_friend_share'
  | 'feed_composition_community_share'
  | 'feed_composition_page_share'
  | 'feed_composition_recommendation_share'
  | 'weighted_video_watch_minutes_per_viewer'
  | 'dau_mau_ratio'
  | 'posts_created'
  | 'comments_created'
  | 'short_videos_created'
  | 'messages_sent'
  | 'reports_filed'
  | 'moderation_decisions'
  | 'follows_created'
  | 'friendships_created'
  | 'posts_per_dau'
  | 'comments_per_dau'
  | 'messages_per_dau'
  | 'retention_d1'
  | 'retention_d7'
  | 'retention_d30';

/** `AdminDashboardSeriesService.Point`. `sampleSize` is distinct actors, or the cohort size. */
export interface DashboardSeriesPoint {
  date: string;
  value: number;
  sampleSize: number | null;
}

/** `AdminDashboardSeriesService.Series`. */
export interface DashboardSeries {
  metric: DashboardSeriesMetric;
  /** The rollup table read: `analytics_daily_metric` or `analytics_cohort`. */
  source: string;
  from: string;
  to: string;
  points: DashboardSeriesPoint[];
  /** Cohort dates dropped under the minimum-bucket rule. Always 0 for metric series, which refuse instead. */
  withheldDays: number;
  caveats: string[];
}

// ------------------------------------------------------------------ staff accounts

/**
 * `StaffAccountService.InvitationView.status`. `EXPIRED` is derived by the server for a `PENDING` row whose
 * link has lapsed; it is never stored, so it is not a filter the list accepts.
 */
export type StaffInvitationStatus = 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';

/** `Role.isStaff()`: the `STAFF` and `BREAK_GLASS` kinds. What a staff disable removes. */
export const STAFF_ROLES: readonly Role[] = [
  'SUPPORT',
  'MODERATOR',
  'SENIOR_MODERATOR',
  'TRUST_SAFETY_ADMIN',
  'ANALYST',
  'OPERATIONS_ADMIN',
  'ADMIN',
  'SUPER_ADMIN',
];

/** What `GET /admin/staff/invitations?status=` accepts (`StaffAccountService.invitations`). */
export const STAFF_INVITATION_FILTERS = ['PENDING', 'ACCEPTED', 'REVOKED'] as const;

/**
 * `StaffAccountService.InvitationView` — one invitation as the console shows it.
 *
 * Never the address and never the token: `emailHint` (`a•••@example.com`) is all the server keeps in a
 * readable form, and the token exists only in the invitation mail.
 */
export interface StaffInvitation {
  id: string;
  emailHint: string;
  role: Role;
  /** When the granted role would lapse; absent for a permanent grant. */
  grantExpiresAt?: string;
  invitedBy: string;
  justification: string;
  status: StaffInvitationStatus;
  createdAt: string;
  /** When the link stops working. */
  expiresAt: string;
  acceptedAt?: string;
  acceptedUserId?: string;
  /** Set when acceptance opened a `ROLE_GRANT` approval instead of granting. */
  approvalId?: string;
  revokedAt?: string;
}

/** `StaffAccountService.AcceptResult` — `POST /staff/invitations/accept`. */
export interface StaffInvitationAccepted {
  invitationId: string;
  role: Role;
  outcome: 'GRANTED' | 'APPROVAL_PENDING';
  /** Present when `outcome` is `APPROVAL_PENDING`. */
  approvalId?: string;
}

/** `StaffAccountService.DisableResult` — `POST /admin/staff/{userId}/disable`. */
export interface StaffDisabled {
  userId: string;
  rolesRemoved: Role[];
  sessionsRevoked: number;
}

/**
 * `StaffAccountService.EnableResult` — `POST /admin/staff/{userId}/enable`.
 *
 * `skipped` entries are the server's own sentences (`"ADMIN: above your own role"`), shown verbatim.
 */
export interface StaffEnabled {
  userId: string;
  restored: Role[];
  pendingApprovals: string[];
  skipped: string[];
}
