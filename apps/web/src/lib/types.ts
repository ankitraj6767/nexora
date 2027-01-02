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

/**
 * The page that published a post, when a page did rather than an account.
 *
 * Enough to render a byline and link to the page, and deliberately nothing more. There is no owner and no
 * operator here: which person published for a brand is not public, and the server does not send it.
 */
export interface PostAuthorPage {
  pageId: string;
  slug: string;
  name: string;
  verified: boolean;
  avatarMediaId?: string;
}

export interface PostView {
  id: string;
  /**
   * The account that wrote it — absent when a page published it.
   *
   * Exactly one of `authorId` and `authorPage` is present. Use `postByline()` rather than reading these
   * three fields directly: a component that assumes `authorDisplayName` is a string renders `undefined`
   * on a page post.
   */
  authorId?: string;
  authorHandle?: string;
  authorDisplayName?: string;
  /** The page that published it, absent for a post by an account. */
  authorPage?: PostAuthorPage;
  kind: string;
  /** Omitted when the post has no text, e.g. a poll, repost or media-only post. */
  body?: string;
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
  /**
   * The community this post was written into, absent for an ordinary post.
   *
   * An id and nothing else — no name or slug. A client rendering a community's timeline already knows which
   * community it asked for, and projecting a name here would go stale the moment one is renamed.
   *
   * Safe to hold even for a private community: by the time a `PostView` exists the container gate has already
   * admitted this viewer, so they are entitled to know it exists.
   */
  communityId?: string;
  /**
   * True when this post is waiting on a community moderator.
   *
   * Only ever true for the post's own author or for a moderator of that community — everybody else is refused
   * the post entirely. So rendering it is not a leak, and it is necessary: an author who cannot see that their
   * post is held has no way to tell "under review" from "lost".
   */
  pendingApproval: boolean;
  /**
   * `PostView.pendingReviewUnavailable`: held, and no moderator can review it because the author has blocked
   * every moderator of the community. Author only; absent or false everywhere else.
   */
  pendingReviewUnavailable?: boolean;
  /** Attachments in the author's order. An asset still processing is present with empty renditions. */
  media?: MediaView[];
  /** A poll attached to the post — `PostView.PollView`. A poll and media are mutually exclusive. */
  poll?: PollView;
  /** The post this one reposts or quotes — `PostView.SharedPost`. `unavailable` when it is gone or hidden. */
  originalPost?: SharedPost;
  /** Whether this viewer has saved the post. Always false for an anonymous reader. */
  viewerBookmarked?: boolean;
  /**
   * `PostView.Location`. `locationName` above carries the same name and predates this; coordinates are rounded
   * server-side to three decimals (about 110 m).
   */
  location?: PostLocation;
  /** `PUBLISHED`, `SCHEDULED` or `PENDING_APPROVAL`. Anything but `PUBLISHED` is only seen by its author. */
  state?: 'PUBLISHED' | 'SCHEDULED' | 'PENDING_APPROVAL';
  /** When a `SCHEDULED` post will publish; absent for every other state. */
  scheduledFor?: string;
  /**
   * `PostView.LinkPreview` — what the first link in the body says about itself, fetched once by the server.
   * Absent until the fetch has run (or when it found nothing). Every text field is third-party plain text.
   */
  linkPreview?: LinkPreview;
  /**
   * When the author archived the post (V1060). Only ever present on the author's own view — an archived post is
   * readable by nobody else. Absent when not archived.
   */
  archivedAt?: string;
  /**
   * `PostView.communityRemoval` (V1078): the community's moderators removed this post from the community. Author
   * only — nobody else can read it any more. The post is also archived and cannot be unarchived. Never names the
   * moderator.
   */
  communityRemoval?: CommunityRemoval;
  /** Explicit native own eligible standalone audience affordance. Absent on older servers. */
  viewerCanChangeStandaloneAudience?: boolean;
}

/** Why a community's moderators removed a post (`posts.api.CommunityRemovalReason`). */
export type CommunityRemovalReason = 'BREAKS_RULES' | 'OFF_TOPIC' | 'SPAM' | 'HARASSMENT' | 'OTHER';

/**
 * `PostView.CommunityRemoval`. `reason` is a {@link CommunityRemovalReason} today, typed as a plain string because
 * the server's set may grow ahead of this client.
 */
export interface CommunityRemoval {
  reason: string;
  removedAt: string;
}

/**
 * `PostView.LinkPreview`.
 *
 * `url` is the link as the author posted it (normalised), never the page's self-declared canonical, so a card
 * cannot claim to be somewhere other than where it goes. `imageUrl` is https on the site's own host and is not
 * proxied: load it from there, and expect it may be gone. Render every field as text, never as markup.
 */
export interface LinkPreview {
  url: string;
  title?: string;
  description?: string;
  imageUrl?: string;
  siteName?: string;
}

/**
 * `GET /api/v1/posts/{postId}/insights` — `PostInsightsService.Insights`.
 *
 * The author's own numbers. Anybody else gets `404 POST_NOT_FOUND`, identical to a post that does not exist.
 */
export interface PostInsights {
  postId: string;
  reactions: number;
  comments: number;
  shares: number;
  reposts: number;
  quotes: number;
  /**
   * Times the post was shown to somebody other than its author, at most once per viewer per seven days. Lags real
   * time by the aggregation interval (about a minute).
   */
  impressions: number;
  /** Estimated distinct accounts among those impressions (±3% at large counts). Never above `impressions`. */
  uniqueViewers: number;
  /** When these counts were read. */
  asOf: string;
}

/**
 * `GET /api/v1/hashtags/{tag}` — `HashtagFollowService.HashtagSummary`.
 *
 * `postCount` is approximate: every publication ever carrying the tag, deletions not subtracted. `following`
 * is absent for an anonymous caller.
 */
export interface HashtagSummary {
  tag: string;
  following?: boolean;
  postCount: number;
}

/** `PUT`/`DELETE /api/v1/hashtags/{tag}/follow` — `HashtagFollowService.FollowState`. */
export interface HashtagFollowState {
  tag: string;
  following: boolean;
}

/**
 * Fields `GET /users/me` carries that the generated `ProfileView` in `@nexora/contracts` does not yet.
 *
 * `canSchedulePosts` is set on self-reads only (absent on anybody else's profile): whether the viewer holds
 * `posts:schedule:write:own`. It decides whether the composer offers scheduling; the server still refuses
 * without the permission.
 */
export interface SelfProfileFlags {
  canSchedulePosts?: boolean;
}
/** `ProfileView.Link` (V1074). `label` is absent when the owner gave none. */
export interface ProfileLink {
  url: string;
  label?: string;
}
/** `ProfileView.Birthday` (V1074). `year` is present only when the viewer may see it. */
export interface ProfileBirthday {
  month: number;
  day: number;
  year?: number;
}
/**
 * `ProfileView` fields added in V1074 that the generated contract does not carry yet. `links` is present on every
 * profile (possibly empty); `birthday` only when the gate admits this viewer; `showBirthYear` on self-reads only.
 */
export interface ProfileLinkFields {
  links?: ProfileLink[];
  birthday?: ProfileBirthday;
  showBirthYear?: boolean;
}
/**
 * `ProfileView` with the V1074 fields typed exactly. The generated contract now carries them too, but with every
 * property optional (springdoc marks nothing required), so these replace the generated ones rather than intersect
 * with them — `url` is always present on a link.
 */
export type ProfileViewWithLinks = Omit<ContractProfileView, keyof ProfileLinkFields> &
  ProfileLinkFields;

/** `PostView.Location` — a name, coordinates, or both. */
export interface PostLocation {
  name?: string;
  lat?: number;
  lon?: number;
}

/**
 * `GET /api/v1/meta/feelings` — `MetaController.FeelingOption`, in picker order.
 *
 * `key` is the contract (what `POST /posts` accepts and `PostView.feeling` holds); clients render their own
 * localised label for it. `emoji` is the server's suggested glyph.
 */
export interface FeelingOption {
  key: string;
  emoji: string;
  group: 'POSITIVE' | 'CALM' | 'LOW';
  sortOrder: number;
}

/**
 * `PostController.EditPostRequest` — every field optional, a missing field is left unchanged, and at least one
 * change is required. `body`, when present, must not be blank.
 */
export interface EditPostRequest {
  body?: string;
  location?: PostLocation;
  clearLocation?: boolean;
  feeling?: string;
  clearFeeling?: boolean;
}

/** `GET /api/v1/interests` — `InterestController.InterestTopic`. Clients localise by `key`. */
export interface InterestTopic {
  id: string;
  key: string;
  category: string;
  sortOrder: number;
  hashtags: string[];
}

/** `GET/PUT /api/v1/users/me/interests` — `InterestController.MyInterests`. */
export interface MyInterests {
  interests: { topicId: string; key: string; category: string; chosenAt: string }[];
  /** The cap, so a picker can disable itself instead of being refused. */
  maxInterests: number;
}

/**
 * `POST /conversations/{id}/messages/{messageId}/forward` — `MessageService.ForwardResult`.
 *
 * One item per target. `delivered` and `requestId` are typed because the server sends them and must **not** be
 * shown to the forwarder, for the same reason as on `MessageSent`.
 */
export interface ForwardResult {
  items: {
    conversationId: string;
    sent: boolean;
    message?: MessageView;
    delivered: boolean;
    requestId?: string;
    /** The refusal a send there would have produced, when not sent. */
    errorCode?: string;
  }[];
}

/**
 * `PostView.PollView`.
 *
 * `resultsVisible` false means the counts are withheld until the poll closes (or until the viewer votes), and
 * the option `voteCount`s are then absent — render the options without numbers rather than as zeros.
 * `totalVotes` counts people, not selections, so a multiple-choice poll's option counts can sum past it.
 */
export interface PollView {
  id: string;
  question?: string;
  multipleChoice: boolean;
  closesAt?: string;
  closed: boolean;
  canVote: boolean;
  resultsVisible: boolean;
  totalVotes: number;
  options: { id: string; label: string; voteCount?: number }[];
  viewerOptionIds?: string[];
}

/** `PostView.SharedPost` — the original of a repost or quote, embedded thinly. */
export interface SharedPost {
  id?: string;
  authorId?: string;
  authorHandle?: string;
  authorDisplayName?: string;
  kind?: string;
  body?: string;
  createdAt?: string;
  media?: MediaView[];
  /** True when the original was deleted or is not visible to this viewer; nothing else is sent then. */
  unavailable?: boolean;
}

export interface FeedResponse {
  kind: 'HOME' | 'FOLLOWING' | 'FRIENDS' | 'COMMUNITIES' | 'DISCOVER';
  /** May be shorter than the requested limit — the privacy gate drops items during hydration. */
  items: PostView[];
  /** Pass as `before` for the next page. Absent means end of feed; a short page does not. */
  nextCursor?: string;
  followedSharePercent: number;
  /** 0 for the unranked chronological feeds. */
  rankingVersion: number;
}

/** Additive HOME ranked snapshot continuation; never pass its cursor as legacy before. */
export interface RankedHomeResponse extends Omit<FeedResponse, 'kind' | 'nextCursor'> {
  kind: 'HOME';
  nextCursor: string | null;
  continuation: 'MORE' | 'EXHAUSTED' | 'RETAINED_LIMIT';
}

/**
 * One row of `GET /api/v1/reactions/{type}/{id}/actors/page` — `ReactionService.ReactionActor`, in a `Page`.
 * Newest first. `totalCount` is set on the first page only (the tab's exact count) and null after.
 */
export interface ReactionActor {
  userId: string;
  reactionType: string;
  reactedAt: string;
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
import type { ProfileView as ContractProfileView } from '@nexora/contracts';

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

/** `GET /notifications/groups/{groupId}` — `NotificationController.GroupView`. */
export interface NotificationGroupView {
  id: string;
  category: string;
  targetType?: string;
  targetId?: string;
  /** Total distinct actors, which can exceed `recentActorIds`. */
  actorCount: number;
  /** Up to three, newest first. */
  recentActorIds: string[];
  lastAt: string;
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
  /**
   * Null when `collapsed` and the thread was read without `?showMuted=true`: the server withholds the words the
   * viewer muted rather than sending them for the client to hide.
   */
  body: string | null;
  /** Sanitized viewer-authorized GIF, omitted when withheld. */
  gif?: MediaView;
  gifUnavailable?: true;
  reactionCount: number;
  replyCount: number;
  /** The viewer's own reaction key, absent when they have not reacted. */
  viewerReaction?: string;
  /**
   * `PUBLISHED`, or `HELD`/`HIDDEN`. For the viewer's own comment `HELD` is labelled via `pendingReview`; in the
   * post author's approval queue (`GET /posts/{id}/comments/held`) every row is `HELD`, whatever held it — the
   * author's own controls, a restricted commenter, or interaction limits. The reason is not sent.
   */
  state: string;
  /** True for the viewer's own held comment. Must be labelled. */
  pendingReview: boolean;
  /**
   * True when the body matches one of the viewer's muted keywords. Never true for the viewer's own comment.
   * Absent from servers that predate keyword mutes.
   */
  collapsed?: boolean;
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

export type CommentGifConfig = { searchEnabled: boolean; provider: string | null };

/** `GET /api/v1/meta/config` — product limits, needed to render the composer honestly. */
export interface MetaConfig {
  productName: string;
  postBodyMaxChars: number;
  commentBodyMaxChars: number;
  /** In code points, not UTF-16 units — an emoji is one character here. */
  displayNameMaxChars?: number;
  mediaPerPostMax: number;
  /** The most options a poll may have. The minimum (2) is fixed in `PollService`. */
  pollOptionsMax?: number;
  pageSizeMax: number;
  /** How long after publishing a post can still be edited. */
  postEditWindowSeconds?: number;
  /** Native author comment edit window, in seconds after creation. */
  commentEditWindowSeconds?: number;
  /** Message attachments beyond photos and video — `MetaController.AttachmentConfig`. */
  attachments?: {
    maxPerMessage: number;
    /** Voice notes, e.g. `audio/webm` from a browser recorder. */
    allowedAudioTypes: string[];
    allowedDocumentTypes: string[];
    maxAudioBytes: number;
    maxDocumentBytes: number;
    maxAudioSeconds: number;
  };
  /** Languages with server-side copy (emails, notifications). */
  supportedLocales?: string[];
  capabilities?: {
    /** Explicit deployment opt-in; absent/false means unknown sends can be reviewed but not replayed. */
    keyedMessageReplay?: boolean;
    /** Explicit opt-in; absent/false retains legacy HOME timestamp paging. */
    rankedHomeContinuation?: boolean;
    endToEndEncryptedMessaging: boolean;
    automatedContentClassification: boolean;
    verifiedAgeAssurance: boolean;
    /** The server can text codes, so phone numbers and phone sign-in are offered. */
    phoneSignIn?: boolean;
    /** Google / Apple credentials are configured on the API. */
    googleSignIn?: boolean;
    appleSignIn?: boolean;
    /** A transcoder is installed, so video uploads are accepted. */
    videoUpload?: boolean;
    /**
     * Passkey / security-key ceremonies can run here (`nexora.webauthn` has an RP id and an origin). The same
     * derivation `GET /auth/mfa` reports as `webauthnAvailable`.
     */
    webauthn?: boolean;
    /**
     * A GIF search provider is configured (`nexora.gif.provider`), so the picker can search. False or absent: the
     * GIF picker offers file upload only.
     */
    gifSearch?: boolean;
    /** Explicit opt-in for new GIF comments; absent/false never permits a new attachment. */
    gifComments?: boolean;
    /**
     * Passwordless "Sign in with a passkey" (`POST /auth/webauthn/login/options` and `/login`) works here. Same
     * derivation as `webauthn`; absent on a server that only knows passkeys as a second factor.
     */
    passkeySignIn?: boolean;
    /**
     * A machine-translation provider is configured (`nexora.translation.provider`), so "See translation" works.
     * False or absent: no translation control is offered anywhere.
     */
    translation?: boolean;
  };
  /** `tenor` or `giphy` when `capabilities.gifSearch`, for the attribution the provider requires. */
  gifProvider?: string | null;
  /** `libretranslate`, `deepl` or `google` when `capabilities.translation`, for the "Translated by" label. */
  translationProvider?: string | null;
}

/** `TranslationService.Translation` — `POST /api/v1/translations`. */
export interface TranslationView {
  text: string;
  /** ISO-639-1 code the provider detected (else the post's stored language); null when unknown. */
  sourceLanguage?: string | null;
  targetLanguage: string;
  provider: string;
}

/** `GifService.Gif` — one GIF in the picker. `previewUrl` is on the provider's own media CDN. */
export interface GifResult {
  id: string;
  title?: string | null;
  previewUrl: string;
  previewWidth: number;
  previewHeight: number;
  width: number;
  height: number;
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
  /** The viewer's own outgoing PENDING follow only; absent on older servers. */
  followPending?: boolean;
  /** Explicit own outgoing PENDING friend request; both fields absent on an older server. */
  friendRequestPending?: boolean;
  outgoingFriendRequestId?: string | null;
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
  /** When the follow began. With `userId`, the `before`/`beforeId` cursor for the next page. */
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

/** Where a muted keyword applies — `MuteEntity.Scope`. */
export type MuteScope = 'ALL' | 'FEED' | 'NOTIFICATIONS';

/**
 * One of the caller's muted words, phrases or hashtags — `GraphController.MutedKeywordView`.
 *
 * `keyword` is the server's normalised form (lower-cased, accents folded), which is also what `DELETE` expects
 * back. `expiresAt` is absent for an open-ended mute.
 */
export interface MutedKeywordView {
  keyword: string;
  scope: MuteScope;
  expiresAt?: string | null;
  createdAt: string;
}

/**
 * One entry in the caller's own restricted or close-friends list — `GraphController.ListedAccountView`.
 *
 * `handle` and `displayName` are null when the profile gate now withholds the account (for instance it has
 * blocked the caller). The row is still returned so it can be undone; render it as unavailable.
 * With `userId`, `since` is the `before`/`beforeId` cursor for the next page.
 */
export interface ListedAccountView {
  userId: string;
  handle?: string | null;
  displayName?: string | null;
  since: string;
}

/** One entry in the caller's muted-accounts list — `GraphController.MutedAccountView`. */
export interface MutedAccountView extends ListedAccountView {
  scope: MuteScope;
  /** Absent for an open-ended mute. */
  expiresAt?: string | null;
}

/** A surface interaction limits can cover — `InteractionLimits.Surface`. */
export type InteractionSurface = 'COMMENTS' | 'MESSAGES' | 'MENTIONS';

/**
 * The caller's interaction limits — `InteractionLimitController.InteractionLimitResponse`.
 *
 * `active: false` is "off", and then every other field is empty or false.
 */
export interface InteractionLimitView {
  active: boolean;
  enabledAt?: string | null;
  expiresAt?: string | null;
  surfaces: InteractionSurface[];
  nonFollowers: boolean;
  recentFollowers: boolean;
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
  /**
   * `POST` hits only: `SHORT_VIDEO` for a short video's companion post, `VIDEO`, `IMAGE`, or absent for a post
   * without media. The id is still the post id; `/p/{id}` renders it.
   */
  mediaKind?: 'SHORT_VIDEO' | 'VIDEO' | 'IMAGE' | null;
  /** `USER` hits only: `CREATOR`, `BUSINESS`, or absent for a personal account. */
  accountKind?: 'CREATOR' | 'BUSINESS' | null;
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
  /** How many parts a downloadable export's archive has (1 for one that fits one archive); absent otherwise. */
  exportPartCount?: number | null;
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
  /** So the archive can be checked against what we produced — this part's manifest, for a multi-part export. */
  manifestSha256: string;
  /** Which part `url` fetches, 1-based. */
  part: number;
  /** 1 for every export that fits one archive. */
  partCount: number;
  /** This part's size in bytes; null for an export produced before parts existed. */
  partBytes?: number | null;
}

// ---------------------------------------------------------------------------- messaging

/**
 * One conversation — `messaging/api/ConversationView`.
 *
 * <h2>Everything in messaging is a bare array</h2>
 * There is no `Page`, no `items` envelope and no cursor object anywhere in this module. `GET
 * /conversations` and `GET /conversations/{id}/messages` both return a bare JSON array, and the
 * client derives the next cursor itself from the last element — `lastMessageAt` for the inbox,
 * `sentAt` for history. Assuming an `items` wrapper is a mistake that has already been made twice in
 * this repo (once in a smoke suite against `/notifications`), so it is worth stating loudly.
 *
 * <h2>`title` is null for a direct conversation</h2>
 * Not missing data — a direct conversation has no title to store, because its name is "whoever the
 * other person is" and that differs per viewer. The client titles it from `participants`.
 *
 * <h2>`request` is what makes the inbox two surfaces</h2>
 * A pending first contact appears in the inbox with `request` set, so no second call is needed to
 * find out. `request.incoming` decides everything: `true` means the caller is being asked and the row
 * belongs on the requests screen, `false` means the caller did the asking and the row must render as
 * an ordinary conversation. That asymmetry is a privacy rule, not a UI preference — the sender must
 * never learn they were filtered into a request queue.
 */
export interface ConversationView {
  id: string;
  type: 'DIRECT' | 'GROUP';
  /** Absent for `DIRECT`. Derive a label from `participants` instead. */
  title?: string;
  /** Capped at 16 by the server, with no total, so "+N others" has no number to use. */
  participants: ConversationParticipant[];
  /** Absent for a conversation with no messages yet. */
  lastMessage?: MessageView;
  /** Capped at 99. Render "99+" when `unreadCapped`. */
  unreadCount: number;
  unreadCapped: boolean;
  muted: boolean;
  mutedUntil?: string;
  notificationLevel: 'ALL' | 'MENTIONS' | 'NONE';
  /** Always `MEMBER` on a direct conversation — there is nothing to administer. */
  ownRole: 'MEMBER' | 'ADMIN';
  /** Absent on an ordinary conversation. */
  request?: MessageRequestState;
  /** The `before` cursor for the next inbox page. Absent when there are no messages. */
  lastMessageAt?: string;
  createdAt: string;
  /**
   * A direct conversation with a block between the two people, either way. History stays readable and nothing
   * can be sent, so the composer is replaced by a notice. Deliberately does not say who blocked whom. Optional:
   * absent from servers that predate it.
   */
  readOnly?: boolean;
}

/**
 * One participant. Already hydrated, so no `/users/summaries` round trip is needed here.
 *
 * `handle` and `displayName` are absent when the account directory has no row — a deleted account
 * whose messages still need attribution. `left` marks a former member for the same reason.
 */
export interface ConversationParticipant {
  userId: string;
  handle?: string;
  displayName?: string;
  /** Meaningless on a direct conversation, where both sides are always `MEMBER`. */
  admin: boolean;
  left: boolean;
  joinedAt: string;
}

/** The first-contact state — `ConversationView.RequestState`. */
export interface MessageRequestState {
  /** The id to accept or decline with. **Not** the conversation id. */
  requestId: string;
  state: 'PENDING' | 'ACCEPTED' | 'DECLINED';
  /** True when the caller is being asked, false when they did the asking. */
  incoming: boolean;
}

/**
 * One message — `messaging/api/MessageView`.
 *
 * <h2>Two different kinds of "deleted"</h2>
 * `deletedForEveryone` is an unsend: the row survives in the array with `body` absent, `kind` forced
 * to `TEXT`, no sender name, no media and no reactions. It **must** be rendered as a visible
 * tombstone, because dropping it would silently renumber a page and hide the fact that something was
 * removed. A message the caller hid for themselves is a different thing entirely — those are simply
 * absent from the array, so there is no flag for them and nothing to render.
 *
 * <h2>`readBy` carries read receipts only</h2>
 * Never delivery receipts: whether a message reached somebody's device is not something the other
 * side is told. It is `[]` when the caller has their own receipts switched off, which is reciprocal
 * and correct — and there is nothing to say to the user about the empty array.
 */
export interface MessageView {
  id: string;
  conversationId: string;
  senderId: string;
  /** Absent on a tombstone, and for an account no longer in the directory. */
  senderHandle?: string;
  senderDisplayName?: string;
  kind:
    | 'TEXT'
    | 'IMAGE'
    | 'VIDEO'
    | 'AUDIO'
    | 'DOCUMENT'
    | 'GIF'
    | 'STICKER'
    | 'SYSTEM'
    | 'STORY_REPLY';
  /** Absent when unsent, and for a media-only message. */
  body?: string;
  replyToMessageId?: string;
  /** One level deep. Renders through the tombstone form if the quoted message was unsent. */
  replyPreview?: MessageView;
  media: MediaView[];
  reactionCount: number;
  /** Absent when the caller has not reacted. */
  ownReaction?: string;
  readBy: string[];
  /** Echoed only on the caller's own messages, for optimistic reconciliation. */
  clientId?: string;
  editedFlag: boolean;
  deletedForEveryone: boolean;
  /** Always false today. Kept because the server keeps it, for shape stability. */
  pendingReview: boolean;
  /** The `before` cursor for the next history page. */
  sentAt: string;
  /** For a `STORY_REPLY`, the story it answers. Only the id — whether it is still watchable is the story gate's call. */
  storyId?: string | null;
  /**
   * In a group, the viewer has blocked this message's sender. Render collapsed with a "Show" control that
   * reveals it for this session only, and no reply or reaction actions while collapsed. Optional so an older
   * server's response still parses; always false in a direct conversation.
   */
  fromBlockedAccount?: boolean;
}

/**
 * A media attachment as the API returns it — `media/api/MediaView`.
 *
 * `renditions` is empty until `status` is `READY`, and sorted smallest first. Every `url` is a signed GET
 * that expires in minutes (`expiresAt`), so renditions are rendered from a fresh read and never cached
 * client-side.
 */
export interface MediaView {
  id: string;
  kind?: string;
  /** PENDING | UPLOADED | PROCESSING | READY | FAILED | REJECTED */
  status?: string;
  contentType?: string;
  width?: number;
  height?: number;
  /** Probed by the server for video; absent for images. */
  durationMs?: number;
  altText?: string;
  /** A `g4x3:` gradient placeholder, not a BlurHash. */
  blurhash?: string;
  renditions?: MediaRendition[];
  failureCode?: string;
  /**
   * Caption tracks of a `READY` video, by language — `MediaView.Caption`. Empty for every other asset. The HLS
   * master playlist carries the same tracks as its `SUBTITLES` group, so a player must use one or the other.
   */
  captions?: MediaCaption[];
}

/** One caption track as a viewer sees it. `url` is a signed `text/vtt` link, re-minted per read. */
export interface MediaCaption {
  /** Canonical BCP-47 (`en`, `pt-BR`). */
  language: string;
  /** The author's name for the track, shown in the player's caption menu. */
  label: string;
  url: string;
  expiresAt?: string;
}

/**
 * `GET`/`POST /api/v1/media/{videoAssetId}/captions` — `CaptionService.CaptionView`, the author's own view of a
 * track on their video.
 */
export interface CaptionTrackView {
  language: string;
  label: string;
  captionAssetId: string;
  url?: string;
  expiresAt?: string;
  createdAt: string;
}

export interface MediaRendition {
  /** THUMB | SMALL | MEDIUM | LARGE | ORIGINAL for photos; POSTER | HLS_360…HLS_1080 | HLS (master) for video */
  variant: string;
  url: string;
  expiresAt: string;
  width: number;
  height: number;
  byteSize: number;
  contentType?: string;
  bitrateKbps?: number;
}

/**
 * The minimum an image slot needs, loose enough to accept both the hand-written `MediaView` and the generated
 * contract shape (whose fields are all optional, since springdoc cannot know which are non-null).
 */
export interface ImageLike {
  readonly status?: string;
  readonly renditions?: readonly { readonly variant?: string; readonly url?: string }[];
}

/** `POST /api/v1/media/tickets` — a presigned PUT. `url` is a credential until `expiresAt`. */
export interface UploadTicket {
  assetId: string;
  ticketId: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  expiresAt: string;
}

/** `GET /api/v1/conversations/unread-count`. Conversations, not messages. */
export interface UnreadConversationCount {
  conversations: number;
}

/** `GET /api/v1/message-requests/count`. Never folded into the unread badge. */
export interface PendingRequestCount {
  pending: number;
}

/**
 * `POST /api/v1/conversations/{id}/messages` — `MessageService.Sent`.
 *
 * <h2>`delivered` must not be shown to the sender</h2>
 * `delivered: false` with a non-null `requestId` means the message landed in the recipient's request
 * queue rather than their inbox. The server is explicit that the sender must not learn this: a
 * message request is deliberately indistinguishable from a delivered message from the sending side,
 * because telling the sender otherwise turns a safety feature into a signal to try another way in.
 * The fields are typed because the server sends them, not because this client renders them.
 */
export interface MessageSent {
  message: MessageView;
  delivered: boolean;
  requestId?: string;
}

/**
 * `POST /api/v1/conversations/group` and `/members` — `ConversationService.GroupCreated`.
 *
 * `omittedMembers` is a count and never a list. Naming the people who could not be added would report
 * their privacy setting back to the person it was set against. A count is still worth surfacing —
 * "2 people couldn't be added" is honest and actionable — but the names are not ours to give.
 */
export interface GroupCreated {
  conversation: ConversationView;
  omittedMembers: number;
}

/** `POST /api/v1/conversations/{id}/read`. Zero when the caller does not share receipts. */
export interface ReadReceiptResult {
  receiptsWritten: number;
}

/** `GET /api/v1/conversations/{id}/typing`. Excludes the caller by construction. */
export interface TypingState {
  userIds: string[];
}

/**
 * One account's presence — a value in the `POST /api/v1/presence/query` map.
 *
 * Note the convention is the **opposite** of `/users/summaries`: every requested id appears in the
 * map, and an account that hides presence maps to `visible: false` rather than being omitted. That is
 * deliberate, so a client cannot infer the setting from a missing key.
 */
export interface Presence {
  online: boolean;
  lastSeen?: string;
  visible: boolean;
}

// ---------------------------------------------------------------------------- communities

/**
 * The platform's generic page envelope — `platform/pagination/Page`.
 *
 * <h2>Three different envelopes exist in this API and they are easy to confuse</h2>
 * `communities` uses **all three**: `Page<T>` for discovery, "mine", the roster and the join-request queue; a
 * **bare array** for search, rules, announcements, invitations, own join requests, bans and the moderation log;
 * and a single object elsewhere. `messaging` uses bare arrays throughout and `feed` has its own shape. There is
 * no rule to infer, so each endpoint's envelope is recorded on the function that calls it.
 *
 * `totalCount` is serialised even when null (`@JsonInclude(ALWAYS)`), which is deliberate: it distinguishes "no
 * count was computed" from "the count is zero". Only the roster and the join-request queue populate it.
 */
export interface Page<T> {
  items: T[];
  /** Absent or null at the end of the list. */
  nextCursor?: string | null;
  /** Null on most endpoints. Never treat null as zero. */
  totalCount?: number | null;
}

export type CommunityVisibility = 'PUBLIC' | 'RESTRICTED' | 'PRIVATE';

/** `MEMBER` < `MODERATOR` < `OWNER`. No role outranks itself. */
export type CommunityRole = 'MEMBER' | 'MODERATOR' | 'OWNER';

/**
 * A community as one viewer sees it — `communities/api/CommunityView`.
 *
 * <h2>The four viewer fields are why one type serves every surface</h2>
 * Discovery, the community page and "my communities" all return this. The alternative — a lean discovery view
 * and a rich member view — means the client has to know which it is holding, and the bug that follows is a join
 * button rendered for somebody who is already a member.
 *
 * `viewerRequestPending` is genuinely distinct from `viewerRole == null`: one means "ask to join", the other
 * means "waiting". `viewerBanned` is surfaced rather than hidden, because somebody who cannot rejoin is
 * entitled to know that instead of watching a button fail.
 *
 * `canRead` is the field that prevents probing. It says whether the roster and announcements will succeed, so a
 * client decides from it rather than issuing a request and interpreting a 403.
 */
export interface CommunityView {
  id: string;
  slug: string;
  name: string;
  description?: string;
  visibility: CommunityVisibility;
  category?: string;
  avatarMediaId?: string;
  coverMediaId?: string;
  /** A bare user id. Needs `/users/summaries` to render as a person. */
  ownerId: string;
  memberCount: number;
  /** Not rendered: the community timeline (`GET /posts/community/{id}`) is the source of truth for posts. */
  postCount: number;
  approvalRequired: boolean;
  postApprovalRequired: boolean;
  memberInviteEnabled: boolean;
  /** Absent for a non-member or a signed-out reader. */
  viewerRole?: CommunityRole;
  viewerRequestPending: boolean;
  viewerBanned: boolean;
  canRead: boolean;
  quarantined: boolean;
  /** Backend-authorized active member notice; absent for outsiders, legacy or disabled policy. */
  quarantineNotice?: { reasonCode: string; expiresAt: string } | null;
  createdAt: string;
}

/**
 * One roster entry — `CommunityMemberView`.
 *
 * Deliberately thin: no bio, location, workplace, email or follower count. `handle` and `displayName` are
 * present here, unlike most list payloads in this product — but there is no avatar, so a roster showing one
 * would need to hydrate.
 *
 * Note rows whose account no longer resolves are **dropped** from the page entirely, which is why a roster page
 * can be shorter than the requested limit while `nextCursor` is still set.
 */
export interface CommunityMemberView {
  userId: string;
  handle?: string;
  displayName?: string;
  role: CommunityRole;
  joinedAt: string;
}

/**
 * One join request — `JoinRequestView`.
 *
 * `handle` and `displayName` are **null** when the account no longer resolves, rather than the row being
 * dropped the way a roster entry is. Same projector, different behaviour, so this must be typed as nullable
 * even though the roster's equivalent is usually present.
 *
 * `message` is populated on the moderator queue and on the caller's own list.
 */
export interface JoinRequestView {
  id: string;
  communityId: string;
  userId: string;
  handle?: string;
  displayName?: string;
  message?: string;
  state: 'PENDING' | 'APPROVED' | 'DENIED' | 'CANCELLED';
  /** A bare user id, absent while pending. */
  decidedBy?: string;
  createdAt: string;
  decidedAt?: string;
}

/**
 * One invitation the caller has received — `CommunityInviteView`.
 *
 * Carries enough of the community to render a card without a second call, which matters because the invitation
 * may be to a `PRIVATE` community the caller cannot otherwise read at all — fetching it by id would 404.
 */
export interface CommunityInviteView {
  id: string;
  communityId: string;
  communitySlug: string;
  communityName: string;
  communityVisibility: CommunityVisibility;
  communityMemberCount: number;
  /** A bare user id. `inviterHandle` is present but there is no display name or avatar. */
  inviterId: string;
  inviterHandle?: string;
  state: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED';
  createdAt: string;
}

/**
 * One rule — `CommunityRuleView`.
 *
 * **Render `sortOrder`, never the array index.** Removing a rule does not renumber the others, deliberately:
 * past moderation decisions cite rules by position, so renumbering would make a decision that said "removed
 * under rule 3" point at a different rule. Gaps in the sequence are expected and correct.
 */
export interface CommunityRuleView {
  id: string;
  sortOrder: number;
  title: string;
  description?: string;
}

/**
 * One announcement — `CommunityAnnouncementView`.
 *
 * Moderator-written notices, kept apart from the community's posts. Capped at 20 per community server-side,
 * newest first, and there is no cursor.
 *
 * `pinnedUntil` is a **client-side prominence hint**: the server does not filter expired pins out of the list,
 * so a client that treats it as a filter will show nothing where the server intended everything.
 */
export interface CommunityAnnouncementView {
  id: string;
  communityId: string;
  /** The community post this announcement points at, when it points at one. */
  postId?: string;
  body: string;
  /** A bare user id. `createdByHandle` is present; there is no display name or avatar. */
  createdBy: string;
  createdByHandle?: string;
  pinnedUntil?: string;
  createdAt: string;
}

/**
 * One ban — `MembershipService.BanView`.
 *
 * Both `userId` and `bannedBy` are bare ids with no handle at all, so this list is unrenderable without
 * `/users/summaries`.
 *
 * The list deliberately **includes lapsed bans**, distinguished by `active`, because a repeat pattern is
 * usually the most relevant thing about somebody. `expiresAt` absent means indefinite. Expiry is evaluated at
 * query time rather than by a job, so `active` is authoritative and a client must not recompute it from
 * `expiresAt` against its own clock.
 */
export interface CommunityBanView {
  userId: string;
  reason?: string;
  bannedBy: string;
  createdAt: string;
  expiresAt?: string;
  active: boolean;
}

/** One moderation-log entry. `actorId` and `targetId` are bare ids needing hydration. */
export interface CommunityLogEntryView {
  id: string;
  actorId: string;
  action: string;
  targetType?: string;
  targetId?: string;
  /** A note between co-moderators. Never shown to the subject. */
  reason?: string;
  createdAt: string;
}

/**
 * `POST /api/v1/communities/{id}/join` — `MembershipService.JoinOutcome`.
 *
 * One shape, two variants, and the client **must branch on `state`** rather than inferring from
 * `approvalRequired`: the setting can change between rendering the button and pressing it, so the server
 * decides and the response says which happened. `community` is populated only for `JOINED` and `requestId`
 * only for `REQUESTED`, so reading the wrong one yields null rather than something plausible.
 */
export interface JoinOutcome {
  state: 'JOINED' | 'REQUESTED';
  community?: CommunityView;
  requestId?: string;
}

/** `POST /api/v1/communities/{id}/invites`. */
export interface InviteCreated {
  inviteId: string;
}

/** `GET /api/v1/communities/invites/count`. */
export interface InviteCount {
  pending: number;
}

// ---------------------------------------------------------------------------- events

/**
 * Who an event is visible to — `events/api/EventVisibility`.
 *
 * Six values, and two of them do not mean what their name suggests:
 *
 *   - `COMMUNITY` maps to `Audience.PUBLIC` server-side, because the *container* is the audience. A community
 *     member who does not follow the host can read it; a follower who is not a member cannot.
 *   - `PRIVATE` maps to `Audience.CUSTOM` with the invite list as the member source. So "private" here means
 *     "invited", not "only me" — the opposite of what `PRIVATE` means on a post.
 *
 * Only `PUBLIC` appears in discovery.
 */
export type EventVisibility =
  | 'PUBLIC'
  | 'FOLLOWERS'
  | 'FRIENDS'
  | 'CLOSE_FRIENDS'
  | 'COMMUNITY'
  | 'PRIVATE';

/** `events/api/EventState`. A cancelled event stays readable, with its reason. */
export type EventState = 'SCHEDULED' | 'CANCELLED' | 'COMPLETED';

/**
 * An answer — `events/api/RsvpStatus`.
 *
 * `NOT_GOING` is stored rather than deleting the row, which matters to the UI: it is the difference between
 * "said no" and "has not answered", and only the second should ever be nudged.
 */
export type RsvpStatus = 'GOING' | 'INTERESTED' | 'NOT_GOING';

/**
 * An event as one viewer sees it — `events/api/EventView`.
 *
 * <h2>`onlineUrl` is absent unless the viewer has earned it</h2>
 * The server sends it only to the host, a co-host, or somebody whose own answer is exactly `GOING`. Not
 * `INTERESTED`: a join link handed to everybody who clicked a button is a link handed to everybody. So the UI
 * must treat an absent `onlineUrl` on an `online` event as normal rather than as a data problem, and must not
 * imply the link is missing — it is withheld.
 *
 * <h2>`goingCount` is never zero on a live event</h2>
 * The host attends their own event, written in the create transaction. A zero here means something is wrong.
 *
 * <h2>Coordinates are rounded to three decimals, about 110 m</h2>
 * Deliberately, server-side: an event must never publish a precise home address. So a map pin built from these
 * is a neighbourhood, not a doorstep, and zooming past that precision would be inventing accuracy.
 */
export interface EventView {
  id: string;
  hostId: string;
  /** Absent when the host's profile does not resolve for this viewer. */
  hostHandle?: string;
  hostDisplayName?: string;
  hostAvatarMediaId?: string;
  /** Set only for a `COMMUNITY` event. */
  communityId?: string;
  /** Always absent today: hosting an event as a page is not built. */
  pageId?: string;
  title: string;
  description?: string;
  visibility: EventVisibility;
  coverMediaId?: string;
  startsAt: string;
  endsAt?: string;
  /** An IANA zone. The zone the host meant "7pm" in; `UTC` when no client sent one. */
  timezone: string;
  online: boolean;
  /** Withheld unless the viewer manages the event or answered `GOING`. See the note above. */
  onlineUrl?: string;
  locationName?: string;
  locationLat?: number;
  locationLon?: number;
  goingCount: number;
  interestedCount: number;
  state: EventState;
  /** Present only when `state` is `CANCELLED`. */
  cancelReason?: string;
  /** Capped at 20 by the projector. Bare user ids. */
  cohostIds: string[];
  /** The viewer's own answer. Absent when they have not answered, and for a signed-out reader. */
  viewerRsvp?: RsvpStatus;
  viewerInvited: boolean;
  /** Host or co-host. The one field that decides whether management controls render. */
  canManage: boolean;
  createdAt: string;
}

/**
 * One row of the attendee roster — `events/api/EventAttendeeView`.
 *
 * The roster can be **shorter than `goingCount` + `interestedCount`**, because a row whose account no longer
 * resolves is omitted. That is honest rather than a bug: the count counts answers, the roster lists people, and
 * an erased account answered without still being somebody to name.
 */
export interface EventAttendeeView {
  userId: string;
  handle: string;
  displayName: string;
  avatarMediaId?: string;
  status: RsvpStatus;
  invited: boolean;
  respondedAt: string;
}

/**
 * `POST /api/v1/events/{eventId}/invites`.
 *
 * `skipped` is not an error count. An invitee whose `privacy.events.who_can_invite` refuses this host is skipped
 * so a form naming twenty people does not fail because one of them has a strict setting — and the host is told
 * by the shorter list rather than by a failure. The UI must say "some people were not invited" and must **not**
 * say which setting refused, because that would leak it.
 */
export interface InviteReceipt {
  invited: string[];
  skipped: number;
}

// ---------------------------------------------------------------------------- recommendations

/**
 * Which recommender produced a suggestion — `recommendations/api/RecommendationDomain`.
 *
 * <h2>The URL spelling and the enum spelling differ, and mixing them is a 400</h2>
 * The read route is `/api/v1/recommendations/short-videos` with a hyphen, while the feedback route binds
 * `{domain}` to this enum and therefore wants `SHORT_VIDEOS`. Posting the URL spelling is a validation failure,
 * not a 404 — so a client that reuses the read path's spelling for a dismissal silently loses every dismissal.
 *
 * `POSTS` and `TOPICS` have no read route. `TOPICS` additionally throws `NOT_IMPLEMENTED` in the service, which is
 * unreachable over HTTP precisely because no route passes it.
 */
export type RecommendationDomain =
  | 'PEOPLE'
  | 'COMMUNITIES'
  | 'CREATORS'
  | 'POSTS'
  | 'SHORT_VIDEOS'
  | 'TOPICS';

/**
 * One recommendation — `recommendations/api/RecommendationView`.
 *
 * <h2>`candidateId` is a bare id and the client has to hydrate it</h2>
 * A user id for `PEOPLE`/`CREATORS`, a community id for `COMMUNITIES`, a short-video id for `SHORT_VIDEOS`. The
 * recommender deliberately returns ids so it does not have to depend on `profiles` or `communities`, which is the
 * same trade `socialgraph` makes — and it lands the same cost here: a list of ids that cannot be drawn without a
 * second call. See `hydratePeople`.
 *
 * <h2>`reasonCode` is a closed set, and an unknown value must render as no explanation</h2>
 * Not as the raw string. The server says so on the record: the set is `EXPLAINABLE_CODES`, and anything outside it
 * is a code added after this client shipped. Rendering `POPULAR_IN_CATEGORY` at a person is worse than rendering
 * nothing.
 *
 * `FALLBACK_POPULAR` is the code that matters most for layout. It means "nothing better was available", and it is
 * an explicit code rather than a null reason so a client can decline to render a section made entirely of
 * fallbacks — the difference between an honest empty state and a page full of arbitrary suggestions.
 */
export interface RecommendationView {
  candidateId: string;
  domain: RecommendationDomain;
  /** The rank score. Not comparable across domains. */
  score: number;
  reasonCode?: string;
  /** A small number the reason needs, such as a mutual-friend count. Absent when the code needs none. */
  reasonDetail?: number;
  /** Whether `reasonCode` is in the server's closed set. Computed server-side from the same set. */
  explainable?: boolean;
}

// ---------------------------------------------------------------------------- bookmarks

/** `GET /api/v1/bookmarks/collections` — `BookmarkService.CollectionView`. Default collection has a null name. */
export interface BookmarkCollection {
  name?: string | null;
  count: number;
  isDefault?: boolean;
}

/** `PUT /api/v1/posts/{id}/bookmark` — `BookmarkService.Saved`. */
export interface BookmarkSaved {
  postId: string;
  savedAt: string;
  created: boolean;
  collection?: string | null;
}

// ---------------------------------------------------------------------------- pages

export type PageState = 'DRAFT' | 'PUBLISHED' | 'UNPUBLISHED';
export type PageRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'ANALYST';

/**
 * `pages/api/PageView`.
 *
 * Contact fields are absent for a non-role-holder or a draft page — the two are deliberately
 * indistinguishable. `canPublish` is computed server-side from role + state together.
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
  /** Free text, at most 300 characters. Same visibility as the other contact fields. */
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

/**
 * The fixed call-to-action set — `pages/domain/PageEntity.CallToAction`. `CALL` and `EMAIL` carry no url: they
 * use the page's contact phone and email. Every other type needs an https `ctaUrl`.
 */
export type PageCtaType =
  | 'LEARN_MORE'
  | 'SHOP_NOW'
  | 'SIGN_UP'
  | 'CONTACT_US'
  | 'BOOK_NOW'
  | 'DOWNLOAD'
  | 'WATCH_VIDEO'
  | 'CALL'
  | 'EMAIL';

/** `pages/api/PageMemberView` — one row of `GET /api/v1/pages/{pageId}/roles`. */
export interface PageMemberView {
  userId: string;
  handle?: string;
  displayName?: string;
  avatarMediaId?: string;
  role: Exclude<PageRole, 'OWNER'>;
  grantedBy?: string;
  since: string;
}

/**
 * `pages/api/PageInsights` — `GET /api/v1/pages/{pageId}/insights?days=` (1–90, default 28).
 *
 * `followersGained` and `series` are gross additions: unfollows leave no trace, so while `netGrowthOnly` is
 * true a client must not present them as net growth.
 */
export interface PageInsights {
  pageId: string;
  from: string;
  to: string;
  followerCount: number;
  followersGained: number;
  netGrowthOnly: boolean;
  /** Oldest first. `date` is an ISO calendar date. */
  series: { date: string; gained: number }[];
}

/** `POST /api/v1/pages/{pageId}/insights/reconcile`. */
export interface PageReconcileReceipt {
  drift: number;
  alreadyCorrect: boolean;
}

// ---------------------------------------------------------------------------- short video

/**
 * `shortvideo/api/ShortVideoView`.
 *
 * Carries `postId`: comments, reactions, bookmarks and reports all go through the post routes, so the
 * immersive player is a surface over a post rather than a parallel social model. There is no media
 * rendition endpoint wired into the web client yet, so `media`/`cover` are metadata only for now.
 */
export interface ShortVideoView {
  id: string;
  postId: string;
  authorId: string;
  authorHandle: string;
  authorDisplayName: string;
  authorAvatarMediaId?: string;
  viewerFollowsAuthor: boolean;
  media: MediaView;
  cover?: MediaView;
  caption?: string;
  hashtags: string[];
  durationMs: number;
  audience: Audience;
  viewCount: number;
  completionCount: number;
  reactionCount: number;
  commentCount: number;
  viewerReaction?: string;
  viewerBookmarked: boolean;
  resumeAtMs?: number;
  createdAt: string;
}

// ---------------------------------------------------------------------------- stories

/** Matches `stories/api/StoryKind`. */
export type StoryKind = 'TEXT' | 'PHOTO' | 'VIDEO';

/** `stories/api/StoryTrayEntry` — one author's row in the tray, grouped server-side. */
export interface StoryTrayEntry {
  authorId: string;
  authorHandle: string;
  authorDisplayName: string;
  authorAvatarMediaId?: string;
  storyCount: number;
  unwatchedCount: number;
  newestAt: string;
  isSelf: boolean;
}

/**
 * `stories/api/StoryView`.
 *
 * `viewCount` is populated only for the author (absent otherwise). The viewer list is a separate,
 * more-tightly-gated endpoint and is deliberately not on this shape.
 */
export interface StoryView {
  id: string;
  authorId: string;
  authorHandle: string;
  authorDisplayName: string;
  authorAvatarMediaId?: string;
  kind: StoryKind;
  media?: MediaView;
  textBody?: string;
  background?: string;
  audience: Audience;
  stickers?: StoryStickerView[];
  viewerHasViewed: boolean;
  viewCount?: number;
  reactionCount?: number;
  viewerReaction?: string | null;
  createdAt: string;
  expiresAt: string;
  archivedAt?: string;
}

/**
 * `stories/api/StoryPollResults`. `counts`/`totalVotes` are present only for the author and for somebody who
 * has voted — the server decides, so a client never has to hide a tally it was sent.
 */
export interface StoryPollResults {
  options: string[];
  counts?: number[] | null;
  totalVotes?: number | null;
  viewerVote?: number | null;
  canVote: boolean;
}

/** `stories/api/StoryStickerView`. Positions are fractions (0..1) of the frame. */
export interface StoryStickerView {
  id: string;
  kind: 'MENTION' | 'HASHTAG' | 'POLL' | 'LOCATION' | 'TIME' | 'MUSIC_PLACEHOLDER';
  payload: {
    userId?: string;
    handle?: string;
    question?: string;
    options?: string[];
    name?: string;
    tag?: string;
    [key: string]: unknown;
  };
  positionX: number;
  positionY: number;
  poll?: StoryPollResults | null;
}

/** `stories/api/StoryHighlightView` — one ring on a profile's highlights row. */
export interface StoryHighlightView {
  id: string;
  ownerId: string;
  title: string;
  position: number;
  /** Owner only. */
  audience?: Audience | null;
  storyCount: number;
  cover?: {
    storyId: string;
    kind: StoryKind;
    media?: MediaView | null;
    background?: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

/** `stories/api/StoryHighlightDetail`. */
export interface StoryHighlightDetail {
  highlight: StoryHighlightView;
  stories: StoryView[];
}

// ---------------------------------------------------------------------------- invite links

/** `ACTIVE` | `REVOKED` | `EXPIRED` | `EXHAUSTED` — computed by the server at read time. */
export type InviteStatus = 'ACTIVE' | 'REVOKED' | 'EXPIRED' | 'EXHAUSTED';

/**
 * One of the caller's own invite links — `socialgraph/domain/InviteService.InviteView`.
 *
 * Never carries the token: only its hash is stored, so a lost link cannot be shown again, only replaced.
 * `useCount` counts accounts that joined through it *and verified*; a pending sign-up is not a use.
 */
export interface InviteView {
  id: string;
  /** Absent for unlimited. */
  maxUses?: number | null;
  useCount: number;
  expiresAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
  status: InviteStatus;
}

/** `POST /api/v1/invites` — `InviteService.CreatedInvite`. `token` appears in this response and never again. */
export interface CreatedInvite {
  token: string;
  invite: InviteView;
}

/**
 * `GET /api/v1/invites/{token}` — `profiles/domain/InvitePreviewService.InvitePreview`, anonymous.
 *
 * `handle` and `avatar` are present only when the inviter's profile is visible to signed-out readers.
 */
export interface InvitePreview {
  handle?: string | null;
  displayName: string;
  avatar?: MediaView | null;
}

// ---------------------------------------------------------------------------- transparency reports

/** `GET /api/v1/transparency/reports` items — `TransparencyReportService.PublicSummary`. Dates are UTC days. */
export interface TransparencyReportSummary {
  id: string;
  periodStart: string;
  periodEnd: string;
  publishedAt: string;
}

/**
 * One published figure: the count, or the suppression marker (`"<10"`) when it is under the threshold.
 * A suppressed cell does not hold its value at all, so it is rendered exactly as sent.
 */
export type TransparencyCell = number | string;

export interface TransparencyTable {
  total: TransparencyCell;
  breakdown: Record<string, TransparencyCell>;
}

/**
 * The stored report body — `moderation/api/TransparencyStatistics.Report`.
 *
 * Every section is optional here because the body is a stored snapshot: a report generated before a section
 * existed must still render what it has.
 */
export interface TransparencyReportBody {
  periodStart?: string;
  periodEnd?: string;
  suppressionThreshold?: number;
  reports?: TransparencyTable;
  cases?: TransparencyTable;
  decisions?: {
    total: TransparencyCell;
    byAction: Record<string, TransparencyCell>;
    byReason: Record<string, TransparencyCell>;
    reversed: TransparencyCell;
  };
  appeals?: {
    filed: TransparencyCell;
    decided: TransparencyCell;
    overturned: TransparencyCell;
    byOutcome: Record<string, TransparencyCell>;
  };
  timeToDecision?: {
    decidedCases: TransparencyCell;
    /** Null when too few cases were decided for a median to be published. */
    medianSeconds?: number | null;
  };
  geoRestrictions?: {
    total: TransparencyCell;
    fromLegalNotices: TransparencyCell;
  };
}

/** `GET /api/v1/transparency/reports/{id}` — `TransparencyReportService.PublicView`. No staff identity. */
export interface TransparencyReportView {
  id: string;
  periodStart: string;
  periodEnd: string;
  publishedAt: string;
  suppressionThreshold: number;
  body: TransparencyReportBody;
}
