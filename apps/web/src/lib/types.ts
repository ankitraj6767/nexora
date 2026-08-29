/**
 * The API response shapes this app consumes.
 *
 * Hand-written, and that is a known gap rather than a preference. `packages/contracts` is meant to
 * hold types generated from the server's OpenAPI document, so a field rename fails the build
 * instead of producing `undefined` at runtime. Until that exists these are a faithful transcription
 * of the Java records — `PostView`, `NotificationController.NotificationView` and friends — and
 * they will drift. Recorded in TODO.md.
 *
 * Optionality here mirrors the server exactly: Jackson is configured with
 * `default-property-inclusion: non_null`, so a null field is *absent* from the JSON rather than
 * present-and-null. Typing those as `| null` would be wrong and would mask the real case.
 */

/** One span inside a post body: a mention, hashtag, link or cashtag. */
export interface EntitySpan {
  kind: 'MENTION' | 'HASHTAG' | 'LINK' | 'CASHTAG';
  /** Inclusive code-point offset. Not a UTF-16 index — see PostBody. */
  start: number;
  /** Exclusive code-point offset. */
  end: number;
  targetUserId?: string;
  hashtag?: string;
  url?: string;
  /**
   * False for a mention that did not resolve, or that the target's privacy settings declined.
   * Must render as plain text, not a link: linking it would grant the visibility the setting
   * refused.
   */
  resolved: boolean;
}

export type Audience = 'PUBLIC' | 'FOLLOWERS' | 'FRIENDS' | 'CLOSE_FRIENDS' | 'PRIVATE' | 'CUSTOM';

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
  /** The viewer's own reaction type, absent when they have not reacted. */
  viewerReaction?: string;
  canReply: boolean;
  isOwn: boolean;
  editedAt?: string;
  createdAt: string;
}

export interface FeedResponse {
  kind: 'HOME' | 'FOLLOWING' | 'FRIENDS';
  /** May be shorter than the requested limit — the privacy gate drops items during hydration. */
  items: PostView[];
  /** Pass as `before` for the next page. Absent means end of feed; a short page does not. */
  nextCursor?: string;
  followedSharePercent: number;
  /** 0 for the unranked chronological feeds. */
  rankingVersion: number;
}

export interface ReactionState {
  total: number;
  breakdown: Record<string, number>;
  /** Absent when the viewer has no reaction. */
  ownReaction?: string;
}

/*
 * `MeResponse` used to be declared here as `{ userId, handle, displayName, email, emailVerified,
 * roles, createdAt }`. No such type exists on the server: `GET /api/v1/users/me` returns
 * `ProfileView`, which has a substantially different set of fields — `email`, `emailVerified`, `roles`
 * and `createdAt` were invented outright. Nothing broke only because the single call site reads
 * `handle`. Use the re-exported `ProfileView` above.
 */

/**
 * Authentication shapes come from `@nexora/contracts`, which generates them from the API's own
 * OpenAPI document. They are re-exported here so call sites have one import for API types.
 *
 * These are the shapes that went wrong when they were written by hand. `POST /auth/login` returns its
 * tokens nested under `tokens`; the hand-written type declared them at the top level. It type-checked,
 * and at runtime `accessToken` was `undefined` — an empty cookie was written, sign-in reported
 * success, and the next render bounced back to `/login` with nothing logged anywhere.
 *
 * Note that every generated field is optional. That is not a defect in the generator: springdoc cannot
 * know which Java record components are non-null, so it declines to guess. It is also the property
 * that makes this worth adopting — `accessToken` is `string | undefined`, so code that assumes a token
 * is present has to say so explicitly and prove it, which is precisely the step that was missing.
 */
export type {
  TokenResponse,
  LoginResponse,
  MfaChallengeResponse,
  VerificationPendingResponse,
  ProfileView,
} from '@nexora/contracts';

export interface NotificationView {
  id: string;
  category: string;
  /** Absent for a system notification, which is a real distinction rather than missing data. */
  actorId?: string;
  /** Present when several actors are collapsed; fetch the group for the count. */
  groupId?: string;
  targetType?: string;
  targetId?: string;
  read: boolean;
  createdAt: string;
}

/**
 * A comment as one viewer sees it — `comments/api/CommentView`.
 *
 * `state` can only be non-`PUBLISHED` for the viewer's own comment: a held or hidden comment belonging
 * to somebody else is not returned at all. So `HELD` here always means "yours, awaiting approval", and
 * `pendingReview` must be labelled rather than silently rendered as normal — an honest "awaiting the
 * author's approval" is the difference between this and shadow banning.
 */
export interface CommentView {
  id: string;
  postId: string;
  authorId: string;
  authorHandle: string;
  authorDisplayName: string;
  parentCommentId?: string;
  depth: number;
  body: string;
  reactionCount: number;
  replyCount: number;
  /** The viewer's own reaction key, absent when they have not reacted. */
  viewerReaction?: string;
  state: string;
  /** True for the viewer's own held comment. Must be labelled. */
  pendingReview: boolean;
  pinned: boolean;
  /** False at max depth even when the viewer could otherwise comment. */
  canReply: boolean;
  isOwn: boolean;
  /** True when the viewer may hide this comment — i.e. it is on their own post. */
  canModerate: boolean;
  editedAt?: string;
  createdAt: string;
  /** Populated on a thread read, empty on a flat list. */
  replies?: CommentView[];
}

/** `GET /api/v1/meta/config` — product limits, needed to render the composer honestly. */
export interface MetaConfig {
  productName: string;
  postBodyMaxChars: number;
  commentBodyMaxChars: number;
  mediaPerPostMax: number;
  pageSizeMax: number;
}

// ---------------------------------------------------------------------------- social graph

/**
 * `GET /api/v1/graph/relationship/{targetId}` — `GraphController.RelationshipResponse`.
 *
 * There is deliberately **no** `blocked` field, and adding one would be a mistake rather than an
 * omission to fix. The endpoint is gated by `canViewProfile`, which rejects a blocked pair in either
 * direction and returns 404, so this response can never describe a block. The server removed the
 * field for exactly that reason: it was permanently `false`, and a client rendering "Blocked" from it
 * showed "not blocked" for every account the caller had blocked.
 *
 * `targetRestrictsViewer` is absent for a different reason: restriction is invisible by design, and
 * reporting it would convert a de-escalation tool into a notification.
 *
 * The honest surface for "who have I blocked" is `GET /api/v1/graph/blocks`.
 */
export interface RelationshipResponse {
  following: boolean;
  followedBy: boolean;
  friends: boolean;
  closeFriend: boolean;
  muted: boolean;
}

/**
 * `POST /api/v1/graph/follows/{targetId}` — `GraphController.FollowResponse`.
 *
 * `pending` is true when the target requires approval, which is a third state rather than a failure:
 * the edge exists, grants nothing yet, and the button should read "Requested".
 */
export interface FollowResponse {
  following: boolean;
  pending: boolean;
}

/**
 * `GET /api/v1/graph/counts/{targetId}` — `GraphController.CountsResponse`.
 *
 * Each count is absent when that list is not visible to the viewer, never zero. Zero would be a lie a
 * client renders as a fact, so the three fields are optional and must be rendered as "hidden" rather
 * than as "0".
 */
export interface GraphCounts {
  followers?: number;
  following?: number;
  friends?: number;
}

/** One entry in a followers or following list — `GraphController.GraphMemberView`. */
export interface GraphMemberView {
  userId: string;
  handle: string;
  displayName: string;
  /** When the follow began. Also the cursor a future page would use. */
  since: string;
}

/**
 * One entry in the caller's own block list — `GraphController.BlockedView`.
 *
 * Ids only: the blocked account's profile returns 404 to the blocker as well, so there is nothing to
 * hydrate it from. The handle genuinely cannot be shown here, which is a product constraint rather
 * than a missing join.
 */
export interface BlockedView {
  userId: string;
  since: string;
}

/** One follow request awaiting approval — `GraphController.PendingFollowView`. */
export interface PendingFollowView {
  followId: string;
  userId: string;
  requestedAt: string;
}

/**
 * One pending friend request — `FriendRequestController.RequestView`.
 *
 * `userId` is the *other* party: the requester on an incoming row, the addressee on an outgoing one.
 * Only `PENDING` rows ever appear, so a request never visibly becomes `DECLINED` — it simply leaves
 * the list, which is what keeps declining unobservable.
 */
export interface FriendRequestView {
  requestId: string;
  userId: string;
  message?: string;
  /** Also the `before` cursor for the next page. */
  createdAt: string;
}

/** `POST /api/v1/graph/friend-requests/{targetId}` — `FriendRequestController.SendResponse`. */
export interface FriendRequestSendResponse {
  requestId: string;
  /** `ACCEPTED` when this call completed a request the target had already sent. */
  state: 'PENDING' | 'ACCEPTED';
}

/** One entry in a friends list — `FriendRequestController.FriendView`. Ids only, by design. */
export interface FriendView {
  userId: string;
  since: string;
}

/** The shape every `/count` endpoint on the graph returns. */
export interface CountResponse {
  count: number;
}

// ---------------------------------------------------------------------------- reporting

/**
 * One reportable reason — `ReportController.ReasonOption`.
 *
 * Severities are deliberately absent from the API: telling a reporter which reason gets the fastest
 * review is an invitation to pick the most severe one regardless of what happened. `isCatchAll` marks
 * the single "something else" option so a client can render it last rather than alphabetically.
 */
export interface ReasonOption {
  reason: string;
  isCatchAll: boolean;
}

/**
 * `POST /api/v1/reports` — `ReportService.Receipt`.
 *
 * `severity` is **not rendered to the reporter**, and that is deliberate rather than an oversight in
 * this client. `GET /reports/reasons` omits severities specifically so nobody learns which reason gets
 * the fastest review; showing the resulting score back on the receipt would hand over the same
 * information one step later. It is typed because the server sends it, not because the UI uses it.
 *
 * `contentLimited` is safe to acknowledge — the reporter can see the content was actioned by looking
 * at it — but this client does not promise it either, because containment can be reversed on review.
 */
export interface ReportReceipt {
  reportId: string;
  caseId: string;
  severity: number;
  escalated: boolean;
  contentLimited: boolean;
}

/** One of the caller's own reports — `ReportService.Submitted`. */
export interface SubmittedReport {
  reportId: string;
  reason: string;
  targetType: string;
  createdAt: string;
  withdrawn: boolean;
  /** Whether we have looked at it. Never what we decided — that is another account's history. */
  status: string;
}

/**
 * `GET /api/v1/users/summaries?ids=…` — `ProfileSummary`.
 *
 * The minimum needed to draw an account as a row. It exists because almost every list payload in this
 * product carries bare user ids on purpose — `socialgraph` returns ids so it need not depend on
 * `profiles`, and `notifications` stores an `actorId` rather than a name that would go stale — which
 * left clients holding ids they could not render.
 *
 * **The response may be shorter than the request.** Ids the viewer may not see are omitted rather than
 * returned as a placeholder, because a placeholder would confirm that the id names a real account. So
 * callers must key by `userId` and treat a missing id as "not available to you", never as an error.
 */
export interface ProfileSummary {
  userId: string;
  handle: string;
  displayName?: string;
  /** A media id, not a URL. There is no avatar rendition endpoint yet, so nothing consumes this. */
  avatarMediaId?: string;
  verified: boolean;
}

// ---------------------------------------------------------------------------- search

/**
 * One search result — `SearchResults.Hit`.
 *
 * Intentionally thin. A hit carries enough to draw one row; anything more is fetched by id through that
 * type's own endpoint, which re-runs that endpoint's gate. Embedding whole profiles here would make
 * search a second read path for every entity, with its own chance to leak a field the real endpoint
 * withholds.
 *
 * `matchedTerms` is supplied so a client can highlight without guessing, and `snippet` is plain text
 * with no markup — the same rule post bodies follow.
 */
export interface SearchHit {
  type: 'USER' | 'POST' | 'HASHTAG' | 'COMMUNITY' | 'PAGE' | 'EVENT';
  id: string;
  handle?: string;
  /** Display name for a person, the tag for a hashtag, absent for a post. */
  title?: string;
  snippet?: string;
  matchedTerms: string[];
  verified: boolean;
  popularity: number;
}

/**
 * `GET /api/v1/search…` — `SearchResults`.
 *
 * There is deliberately no total count. A total would be expensive and would also be wrong: the number of
 * index matches is not the number of results the viewer may see, because the privacy gate drops rows
 * afterwards. "312 results" above a list of nine is how a product loses trust.
 *
 * `degraded` is true when the search ran without part of its index, so a client can say "partial results"
 * rather than implying the index was complete.
 */
export interface SearchResults {
  results: SearchHit[];
  hasMore: boolean;
  nextCursor?: string;
  degraded: boolean;
}

/** One of the caller's recent searches — `SearchService.Recent`. */
export interface RecentSearch {
  query: string;
  searchedAt: string;
}

/**
 * `GET /api/v1/search/trending` — `SearchService.Trending`.
 *
 * `computedAt` is absent when the trending computation has never run. That is a different claim from "no
 * terms are trending", and the UI must distinguish them — the server went to the trouble of making them
 * distinguishable rather than backfilling from raw popularity, which would show the same permanent
 * high-volume words every day while looking exactly like a working feature.
 */
export interface Trending {
  terms: { term: string; volume: number; computedAt?: string }[];
  computedAt?: string;
}

// ---------------------------------------------------------------------------- account lifecycle

/**
 * One export or deletion request — `AccountLifecycleController.RequestResponse`.
 *
 * This is how a client learns a deletion is pending and when it takes effect: signing in does not cancel
 * one, so the banner offering to cancel is rendered from here rather than inferred from account state.
 */
export interface DataRequestView {
  requestId: string;
  /** `EXPORT` or `DELETION`. */
  type: string;
  status: string;
  /** When a deletion becomes irreversible, so a date can be named instead of saying "soon". */
  effectiveAt?: string;
  cancellable: boolean;
  /** True only once the archive exists and has not expired. */
  downloadable: boolean;
  downloadExpiresAt?: string;
  failureReason?: string;
  createdAt: string;
  completedAt?: string;
}

/** `POST /api/v1/users/me/export` — `created` is false when an export was already queued. */
export interface ExportRequestResponse {
  requestId: string;
  status: string;
  created: boolean;
}

/**
 * `POST /api/v1/users/me/export/{requestId}/download` — `ExportDownloadResponse`.
 *
 * `url` is a bearer capability for a complete copy of the account, valid for minutes. It is minted per
 * call and must never be logged, cached or put in a list response.
 *
 * `urlExpiresAt` and `archiveExpiresAt` are days apart and mean different things: the first is when the
 * link dies, the second is when the archive is deleted from storage. The second is the one to show.
 */
export interface ExportDownload {
  requestId: string;
  url: string;
  urlExpiresAt: string;
  archiveExpiresAt: string;
  /** So the archive can be checked against what we produced. */
  manifestSha256: string;
}
