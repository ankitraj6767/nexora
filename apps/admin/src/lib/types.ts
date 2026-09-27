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
  eventId: string;
  occurredAt: string;
  detail: string;
}

export interface ChainVerification {
  intact: boolean;
  rowsChecked: number;
  shardsChecked: number;
  breaks: ChainBreak[];
  /**
   * False, always, and rendered rather than hidden. The chain has no head known independently of the
   * database being checked, so verification cannot detect rows removed from the end of a shard. A
   * console that showed only `intact: true` would be reporting a stronger claim than the server made.
   */
  headProtected: boolean;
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
}

export interface CaseDetail {
  summary: CaseSummary;
  policyVersion?: number;
  minimumRole?: string;
  reports: ReportedDetail[];
  subject: SubjectContext;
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

export interface QueuedAppeal {
  appealId: string;
  decisionId: string;
  status: string;
  slaDeadline: string;
  overdue: boolean;
  statement?: string;
  structuredReason?: string;
  createdAt: string;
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
 * Carries the rule *count*, not the rules: there is no endpoint that returns a flag's targeting rules, so
 * the console can say whether targeting explains a flag's answer but not what the targeting is.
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
