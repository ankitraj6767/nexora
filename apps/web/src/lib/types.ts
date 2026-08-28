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

export interface CommentView {
  id: string;
  postId: string;
  authorId: string;
  authorHandle: string;
  authorDisplayName: string;
  body: string;
  parentCommentId?: string;
  depth: number;
  state: string;
  /** True while awaiting the post author's approval. Shown to its own author only. */
  pendingReview: boolean;
  reactionCount: number;
  replyCount: number;
  isOwn: boolean;
  createdAt: string;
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
