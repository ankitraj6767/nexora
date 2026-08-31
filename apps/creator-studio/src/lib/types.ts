/**
 * The API response shapes Creator Studio consumes.
 *
 * Auth types come from `@nexora/contracts`, generated from the API's own OpenAPI document, so they
 * cannot drift. The rest are hand-written transcriptions of the Java records — the same tracked debt
 * `apps/web` and `apps/admin` carry, and survivable for the same reason: these are read shapes on a
 * dashboard, so a drifted field renders blank rather than corrupting anything. Write bodies are kept
 * as narrow as possible.
 *
 * Optionality mirrors the server: Jackson uses `default-property-inclusion: non_null`, so a null field
 * is <em>absent</em> from the JSON rather than present-and-null. Typing those as `| null` would be
 * wrong and would mask the real "withheld vs empty" distinction the server draws deliberately.
 */

export type {
  TokenResponse,
  LoginResponse,
  MfaChallengeResponse,
  ProfileView,
} from '@nexora/contracts';

// ---------------------------------------------------------------- posts

export type Audience = 'PUBLIC' | 'FOLLOWERS' | 'FRIENDS' | 'CLOSE_FRIENDS' | 'PRIVATE' | 'CUSTOM';

/** One span inside a post body: a mention, hashtag, link or cashtag. Offsets are code points. */
export interface EntitySpan {
  kind: 'MENTION' | 'HASHTAG' | 'LINK' | 'CASHTAG';
  start: number;
  end: number;
  targetUserId?: string;
  hashtag?: string;
  url?: string;
  resolved: boolean;
}

/**
 * `posts/api/PostView`. The engagement counts (`reactionCount`, `commentCount`, `shareCount`) are the
 * studio's primary content-performance signal — they are on every post the author reads through
 * `GET /posts/mine`, so a content library needs no extra call per row to show how a post did.
 */
export interface PostView {
  id: string;
  authorId: string;
  authorHandle: string;
  authorDisplayName: string;
  kind: string;
  body: string;
  audience: Audience;
  replySettings: string;
  allowReshare: boolean;
  entities: EntitySpan[];
  locationName?: string;
  feeling?: string;
  language?: string;
  reactionCount: number;
  commentCount: number;
  shareCount: number;
  viewerReaction?: string;
  canReply: boolean;
  isOwn: boolean;
  editedAt?: string;
  createdAt: string;
  communityId?: string;
  pendingApproval: boolean;
}

/**
 * `GET /api/v1/reactions/{type}/{id}` — `ReactionController.ReactionStateResponse`.
 *
 * `breakdown` carries non-zero entries only, keyed by reaction type. Drives the per-post reaction mix
 * on the insights screen. `total` is a `long` on the server, so it is a plain number here.
 */
export interface ReactionState {
  total: number;
  breakdown: Record<string, number>;
  ownReaction?: string;
}

// ---------------------------------------------------------------- pages

/** Mirrors `pages/api/PageState`. */
export type PageState = 'DRAFT' | 'PUBLISHED' | 'UNPUBLISHED';

/** Mirrors `pages/api/PageRole`. `EDITOR` < `ADMIN` < `OWNER` in capability. */
export type PageRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'ANALYST';

/**
 * `pages/api/PageView`.
 *
 * `contactEmail` and the other contact fields are null for a non-role-holder <em>or</em> for a draft
 * page — the two are deliberately indistinguishable. `canPublish` is computed from the role and the
 * state together on the server, so the studio never infers it.
 */
export interface PageView {
  id: string;
  slug: string;
  name: string;
  category: string;
  description?: string;
  ownerUserId: string;
  avatarMediaId?: string;
  coverMediaId?: string;
  contactEmail?: string;
  contactPhone?: string;
  websiteUrl?: string;
  ctaType?: string;
  ctaUrl?: string;
  state: PageState;
  verified: boolean;
  followerCount: number;
  viewerRole?: PageRole;
  viewerFollows: boolean;
  canPublish: boolean;
  createdAt: string;
}

/** One roster entry — `pages/api/PageMemberView`. */
export interface PageMemberView {
  userId: string;
  handle?: string;
  displayName?: string;
  role: PageRole;
  addedAt?: string;
}

/**
 * `pages/api/PageInsights`.
 *
 * Follower growth and nothing else, by design. `netGrowthOnly` is always true today and is on the wire
 * so this client labels the chart as gross additions rather than hardcoding the caveat — unfollows
 * delete the row, so churn is not derivable. `series` is daily gross additions, oldest first, in UTC.
 */
export interface PageInsights {
  pageId: string;
  from: string;
  to: string;
  followerCount: number;
  followersGained: number;
  netGrowthOnly: boolean;
  series: { date: string; gained: number }[];
}

/** `POST /pages/{id}/insights/reconcile` — `PageController.ReconcileReceipt`. */
export interface ReconcileReceipt {
  drift: number;
  alreadyCorrect: boolean;
}

/** One verification request — `PageService.VerificationRequestView`. */
export interface VerificationRequestView {
  id: string;
  pageId: string;
  state: string;
  evidence?: string[];
  createdAt: string;
  decidedAt?: string;
}

// ---------------------------------------------------------------- platform envelopes

/**
 * The platform's generic page envelope — `platform/pagination/Page`.
 *
 * `pages/mine`, `pages/following` and `pages/discover` all use it. `totalCount` is serialised even when
 * null and must never be treated as zero.
 */
export interface Page<T> {
  items: T[];
  nextCursor?: string | null;
  totalCount?: number | null;
}

/** `GET /api/v1/meta/config` — product limits, needed to render the composer honestly. */
export interface MetaConfig {
  productName: string;
  postBodyMaxChars: number;
  commentBodyMaxChars: number;
  mediaPerPostMax: number;
  pageSizeMax: number;
}

/** `GET /api/v1/meta/reaction-types` — `MetaController.ReactionType`, the configurable catalogue. */
export interface ReactionType {
  key: string;
  iconKey: string;
  sortOrder: number;
}
