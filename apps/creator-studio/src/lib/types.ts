import type { CommentGifPreview } from './comment-gif-preview';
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

import type { ProfileView } from '@nexora/contracts';

/**
 * `GET /api/v1/users/me` — `profiles/api/ProfileView` read by its own account.
 *
 * `canSchedulePosts` is the viewer's `posts:schedule:write:own` (CREATOR and BUSINESS), present on self-reads
 * only. It is additive on the server and not yet in the generated contract, so it is declared here. Absent
 * means "not told", which the composer treats as not allowed — the server refuses a schedule without the
 * permission either way.
 */
export type OwnProfileView = ProfileView & { canSchedulePosts?: boolean };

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
/**
 * `posts/api/PostView.AuthorPage` — the page a post was published as.
 *
 * Present on exactly the posts published as a page. Carries no owner and no operator: the server does not
 * send which person published for a page, so the studio cannot display it even for its own author.
 */
export interface PostAuthorPage {
  pageId: string;
  slug: string;
  name: string;
  verified: boolean;
  avatarMediaId?: string;
}

/** `PostView.state`. Anything but `PUBLISHED` is only ever seen by the author (or community moderators). */
export type PostState = 'PUBLISHED' | 'SCHEDULED' | 'PENDING_APPROVAL';

export interface PostView {
  id: string;
  /** Absent from older servers; treat absent as `PUBLISHED`. */
  state?: PostState;
  /** When a `SCHEDULED` post will publish. Absent for every other state. */
  scheduledFor?: string;
  /**
   * Absent on a post published as a page, along with the handle and display name.
   *
   * Optional because the wire type is: the server withholds the operator's identity on a page post, so a
   * component that treats these as strings renders `undefined`. Read `authorPage` first.
   */
  authorId?: string;
  authorHandle?: string;
  authorDisplayName?: string;
  /** The page that published it, absent for a post by the account itself. */
  authorPage?: PostAuthorPage;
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

/**
 * `GET /api/v1/posts/{postId}/insights` — `posts/domain/PostInsightsService.Insights`.
 *
 * Readable by the post's author, or by a role holder on the page it was published as; everybody else gets
 * `404 POST_NOT_FOUND`. Every figure is a total since publication, read at `asOf` — not a windowed snapshot.
 * `shares` is the post's maintained counter; `reposts` and `quotes` are counted live, so where
 * `reposts + quotes` disagrees with `shares` the counted pair is the one to believe.
 *
 * `impressions` is how many times the post was reported shown to somebody other than its author, at most once
 * per viewer per seven-day seen-marker window, lagging real time by about a minute. `uniqueViewers` is a
 * HyperLogLog estimate of distinct accounts among those (±3% at large counts) and never exceeds `impressions`.
 * Both are Java `long`s, so always present. Counting began with migration V1044: posts older than that carry
 * only the markers still inside the window at the time, so their totals under-read.
 *
 * Per-type reactions and saves are absent on purpose: the reaction split is on `ReactionState`, and saves are
 * never surfaced to the author.
 */
export interface PostInsights {
  postId: string;
  reactions: number;
  comments: number;
  shares: number;
  reposts: number;
  quotes: number;
  impressions: number;
  uniqueViewers: number;
  asOf: string;
}

// ---------------------------------------------------------------- creators

/**
 * `creators/api/CreatorDashboard.Performance`.
 *
 * `engagementRate` is **absent** when nothing was seen, rather than zero. That distinction is the point of
 * the field: zero reads as "nobody engaged" when the truth is "nobody saw it", and the two call for
 * opposite responses. Render "—" for the absent case, never "0%".
 */
export interface CreatorPerformance {
  posts: number;
  reactions: number;
  comments: number;
  shares: number;
  /** Reconciled rather than exact — the only figure here that is not a count of deliberate actions. */
  impressions: number;
  engagementRate?: number;
}

/** `creators/api/CreatorDashboard.PageLine`. */
export interface CreatorPageLine {
  pageId: string;
  slug: string;
  name: string;
  category: string;
  state: PageState;
  verified: boolean;
  followerCount: number;
  role: PageRole;
  /**
   * Whether this creator may post as this page right now — role and page state together.
   *
   * Computed on the server, so the studio never infers it from `role` and `state`. This is the value the
   * composer's identity selector filters on: offering a page here that would be refused on submit is the
   * defect the field exists to prevent.
   */
  canPublish: boolean;
  performance: CreatorPerformance;
}

/**
 * `GET /api/v1/creators/me/dashboard` — every page the caller holds a role on, with engagement.
 *
 * There are no audience demographics, and their absence is deliberate rather than pending: inferring them
 * needs a lawful basis this product has not established, and the platform stores no such attributes to
 * aggregate. Do not add placeholder charts for them.
 *
 * `totalFollowers` is a sum across pages, not a reach figure — somebody following three of these pages is
 * counted three times. Label it as a total.
 */
export interface CreatorDashboard {
  from: string;
  to: string;
  pages: CreatorPageLine[];
  totals: CreatorPerformance;
  totalFollowers: number;
}

/** One UTC day of `creators/api/CreatorFollowerSeries.Point`. */
export interface FollowerSeriesDay {
  /** `LocalDate`, `YYYY-MM-DD`. */
  date: string;
  /** Follows that began that day, including ones since removed. */
  gained: number;
  /** Active follows that ended that day — unfollows, and follows removed by a block. */
  lost: number;
  /** `gained - lost`; may be negative. */
  net: number;
  /**
   * Followers at the end of that day, reconstructed backwards from today's live count by the nets.
   *
   * **Absent** (Jackson `non_null`) once that reconstruction would go below zero: unfollows from before loss
   * tracking began (V1048) and followers removed by account erasure were never counted, so the server cannot
   * rebuild the count that far back and refuses to invent one. Once a day is absent, every earlier day is too.
   */
  total?: number;
}
/**
 * `GET /api/v1/creators/me/followers/series?days=` — the caller's own follower movement, one point per UTC day,
 * oldest first, with no gaps. `days` defaults to 30 and is clamped to 1..90. Owner-only and counts only: nothing
 * says who followed or unfollowed. Needs `analytics:creator-insights:read:own` (CREATOR, BUSINESS).
 */
export interface CreatorFollowerSeries {
  from: string;
  /** Always today (UTC). */
  to: string;
  /** The live follower count now — what the last day's `total` starts from. */
  followers: number;
  days: FollowerSeriesDay[];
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
  contactAddress?: string;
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

/** `GET /api/v1/meta/config` — product limits and optional capabilities for Creator Studio. */
export interface MetaConfig {
  productName: string;
  postBodyMaxChars: number;
  commentBodyMaxChars: number;
  mediaPerPostMax: number;
  pollOptionsMax?: number;
  pageSizeMax: number;
  /** Whether this deployment can send the SMS codes used by account phone verification. */
  capabilities?: { phoneSignIn?: boolean };
}

/** `GET /api/v1/meta/reaction-types` — `MetaController.ReactionType`, the configurable catalogue. */
export interface ReactionType {
  key: string;
  iconKey: string;
  sortOrder: number;
}

// ---------------------------------------------------------------- communities

/** Mirrors `communities/api/CommunityRole`. Only `MODERATOR` and `OWNER` can moderate. */
export type CommunityRole = 'MEMBER' | 'MODERATOR' | 'OWNER';

/**
 * `communities/api/CommunityView`, the fields the studio reads.
 *
 * `viewerRole` is absent for a non-member. `memberCount` and `postCount` are maintained counters, not a
 * live `COUNT(*)`, so they can lag a moment behind a join or a removal.
 */
export interface CommunityView {
  id: string;
  slug: string;
  name: string;
  description?: string;
  visibility: string;
  category?: string;
  memberCount: number;
  postCount: number;
  approvalRequired: boolean;
  postApprovalRequired: boolean;
  viewerRole?: CommunityRole;
  quarantined: boolean;
  createdAt: string;
}

/** `communities/api/JoinRequestView`. `message` is the applicant's own words, shown to moderators only. */
export interface JoinRequestView {
  id: string;
  communityId: string;
  userId: string;
  handle?: string;
  displayName?: string;
  message?: string;
  state: string;
  createdAt: string;
}

// ---------------------------------------------------------------- engagement

/** One UTC day of `creators/api/CreatorEngagementSeries.Point`; `date` is absent on the window's `totals`. */
export interface EngagementPoint {
  date?: string;
  /** Reactions given that day and not since removed. */
  reactions: number;
  /** Published, live comments and replies written that day. */
  comments: number;
  /** Live reposts and quotes published that day. */
  shares: number;
  /** Times the account's posts were shown to somebody else, counted that day. Zero before V1071. */
  impressions: number;
}

/**
 * `GET /api/v1/creators/me/engagement/series?days=` — engagement on the caller's own posts, one point per UTC day,
 * oldest first, no gaps. `days` defaults to 30 and is clamped to 1..90. Counts only. Needs
 * `analytics:creator-insights:read:own` (CREATOR, BUSINESS).
 *
 * Reactions, comments and shares cover the most recent `postsCovered` posts; `postsTruncated` is true at the
 * server's ceiling (500), so activity on older posts is not in those three. Impressions cover every post.
 */
export interface CreatorEngagementSeries {
  from: string;
  to: string;
  postsCovered: number;
  postsTruncated: boolean;
  totals: EngagementPoint;
  days: (EngagementPoint & { date: string })[];
}

// ---------------------------------------------------------------- comments

/** `comments/api/CommentView` — the fields the studio reads. */
export interface CommentView {
  id: string;
  postId: string;
  authorId: string;
  authorHandle?: string;
  authorDisplayName?: string;
  parentCommentId?: string;
  depth: number;
  /** Absent when the comment is collapsed by the viewer's muted keywords. */
  body?: string;
  gifPreview?: CommentGifPreview;
  collapsed?: boolean;
  reactionCount: number;
  replyCount: number;
  state: 'PUBLISHED' | 'HELD' | 'HIDDEN';
  pinned: boolean;
  isOwn: boolean;
  /** True when the viewer wrote the post, which is what every moderation route checks. */
  canModerate: boolean;
  editedAt?: string;
  createdAt: string;
  replies: CommentView[];
}

/** Why a comment is held. The commenter is never told `RESTRICTED` or `LIMITED`. */
export type HeldReason = 'CONTROLS' | 'RESTRICTED' | 'LIMITED';

/** `GET /api/v1/creators/me/comments/held` — `creators/api/CreatorHeldComment`, in a `Page` envelope. */
export interface CreatorHeldComment {
  commentId: string;
  postId: string;
  authorId: string;
  authorHandle?: string;
  authorDisplayName?: string;
  parentCommentId?: string;
  depth: number;
  body: string;
  gifPreview?: CommentGifPreview;
  heldReason: HeldReason;
  createdAt: string;
  editedAt?: string;
  /** Absent for a media-only post, or when the post can no longer be read. */
  postExcerpt?: string;
  /** The page the post was published as; absent for a post by the account itself. */
  postPageName?: string;
}

/** Mirrors `privacy/api/PrivacyLevel`. */
export type PrivacyLevel =
  | 'EVERYONE'
  | 'FOLLOWERS'
  | 'FRIENDS'
  | 'FRIENDS_OF_FRIENDS'
  | 'CLOSE_FRIENDS'
  | 'NO_ONE';

/**
 * `GET/PATCH /api/v1/comments/controls` — per account, covering every post the account writes.
 *
 * `holdForReviewFrom` names who is **trusted** to comment without review; `NO_ONE` means nobody is held. The
 * editor phrases it as "hold comments from people outside…" so nobody has to reason about the enum.
 */
export interface CommentControls {
  whoCanComment: PrivacyLevel;
  holdForReviewFrom: PrivacyLevel;
  blockedKeywords: string[];
}

/** `GET /api/v1/graph/restrictions` — `GraphController.ListedAccountView`. */
export interface ListedAccount {
  userId: string;
  handle?: string;
  displayName?: string;
  since?: string;
}

// ---------------------------------------------------------------- media

/** `media/api/MediaView.Rendition`. Signed for minutes; never cache past `expiresAt`. */
export interface MediaRendition {
  variant: string;
  url: string;
  expiresAt?: string;
  width?: number;
  height?: number;
  byteSize?: number;
  contentType?: string;
}

/** `media/api/MediaView`. `renditions` is empty unless `status` is `READY`. */
export interface MediaView {
  id: string;
  /** `IMAGE`, `VIDEO`, `GIF`, `AUDIO` or `DOCUMENT`; a string so a new kind renders rather than breaks. */
  kind: string;
  /** `PENDING`, `UPLOADED`, `PROCESSING`, `READY`, `FAILED` or `REJECTED`. */
  status: string;
  contentType?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  altText?: string;
  blurhash?: string;
  renditions: MediaRendition[];
  failureCode?: string;
}

/** `GET /api/v1/media/mine` — `media/domain/MediaLibraryService.LibraryItem`, in a `Page` envelope. */
export interface MediaLibraryItem {
  media: MediaView;
  /**
   * What claims the asset: `POST`, `COMMENT`, `MESSAGE`, `STORY`, `PROFILE_AVATAR`, `PROFILE_COVER`,
   * `PAGE_AVATAR` or `COMMUNITY_BANNER`. Absent when nothing does (an unattached upload is reaped after a day).
   */
  attachedToType?: string;
  attachedToId?: string;
  byteSize?: number;
  createdAt: string;
}

/** `POST /api/v1/media/tickets` — `MediaService.UploadTicket`. `headers` must be sent exactly. */
export interface UploadTicket {
  assetId: string;
  ticketId: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  expiresAt: string;
}

// ---------------------------------------------------------------- monetization

export type ReadinessKey =
  | 'PROFESSIONAL_ACCOUNT'
  | 'ACCOUNT_AGE'
  | 'FOLLOWERS'
  | 'VERIFIED_EMAIL'
  | 'VERIFIED_PHONE'
  | 'SECOND_FACTOR'
  | 'GOOD_STANDING'
  | 'COMMUNITY_GUIDELINES';

export interface ReadinessCheck {
  /** A {@link ReadinessKey}; typed as a string so a check added on the server still renders. */
  key: string;
  status: 'MET' | 'NOT_MET' | 'NOT_TRACKED';
  required: boolean;
  /** Days old, or followers, for the two numeric checks. */
  current?: number;
  threshold?: number;
}

/**
 * `GET /api/v1/creators/me/monetization-readiness`. `available` is always false: there is no monetization
 * programme, no payouts and no earnings. Render it as a checklist of account facts and nothing more.
 */
export interface MonetizationReadiness {
  available: false;
  ready: boolean;
  checks: ReadinessCheck[];
  evaluatedAt: string;
}
