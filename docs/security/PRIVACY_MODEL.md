# Nexora — Privacy Model

> Engineering design for privacy controls, visibility evaluation, data lifecycle, and data-subject
> rights. Conforms to `docs/architecture/CANONICAL_DECISIONS.md` §6 (audience and setting enums),
> §7 (error envelope) and §10.3 (**no end-to-end encryption**).

| Field          | Value                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| Document owner | Privacy Engineer                                                                                     |
| Reviewers      | Cybersecurity Architect, Backend Lead, Trust & Safety Lead, Legal Counsel (for the review list only) |
| Status         | Active — baseline for Phase 1–6                                                                      |
| Last reviewed  | 2026-08-27                                                                                           |
| Review cadence | Quarterly, and on any new data category, processor, or market                                        |

> **This document is engineering design. It is not a legal compliance claim.**
> Nothing here asserts that Nexora is compliant with any statute or regulation. Lawful bases,
> notice text, cross-border transfer mechanisms, retention justifications, and children's-data
> handling all require review and sign-off by qualified counsel per market. The exact open
> questions are listed in [Legal review required](#legal-review).

Related: `docs/security/THREAT_MODEL.md`, `docs/security/RBAC_MATRIX.md`,
`docs/moderation/MODERATION_SYSTEM.md`.

---

## 1. Principles

1. **The backend decides.** Hiding something in the UI is never a privacy control (canonical §6).
   Every read path calls the privacy gate server-side.
2. **Blocks win.** A block is evaluated before every other rule, in both directions.
3. **Denial reveals nothing.** Where existence is itself private, the caller gets `404` with the
   resource's not-found code, never "you are blocked" or "this is private" (canonical §7).
4. **Defaults are protective, not maximal-reach.** New accounts start with settings that limit
   contact from strangers, and with search-engine indexing off.
5. **Collect what the feature needs.** A new data field requires a named purpose in §5 before it
   is added.
6. **Deletion is real.** Deletion removes data; where the law or an active investigation requires
   retention, the record is pseudonymised and the exception is documented, not silently ignored.
7. **We do not overclaim.** Specifically: Nexora does **not** implement end-to-end encryption, and
   no surface, marketing string, or help article may imply it ([Messaging](#messaging)).

---

## 2. Privacy control catalogue

All settings live in `privacy_settings` (one row per user, JSONB column `settings` with a
versioned schema, plus generated columns for the keys used in query predicates). They are read
through `com.nexora.privacy.api.PrivacySettingsService#forUser(UUID)` (Redis-cached 60 s,
invalidated on write) and evaluated by `com.nexora.privacy.api.PrivacyDecisionService`.

**Value sets**

| Set                                          | Values                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| `PrivacySetting` (canonical §6)              | `EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE` |
| `Audience` (canonical §6, stored on content) | `PUBLIC`, `FOLLOWERS`, `FRIENDS`, `CLOSE_FRIENDS`, `PRIVATE`, `CUSTOM`              |
| `Boolean`                                    | `true`, `false`                                                                     |

A setting whose key ends in `.visibility` or starts with `who_can_` always uses the full
`PrivacySetting` enum. Content audience always uses the `Audience` enum. The two enums are
deliberately distinct: a _setting_ answers "who may reach or see this class of thing about me",
an _audience_ answers "who did I address this specific item to".

### 2.1 Profile and content visibility

| #   | Setting key                            | Allowed values                                                                                                          | Default     | Enforcement point                                                                                                               | What a denied caller sees                                                                                                                                                                                                                     |
| --- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `privacy.profile.visibility`           | `EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE`                                     | `EVERYONE`  | `privacy` → `PrivacyDecisionService#canViewProfile(viewer, target)`; called by `users` → `ProfileReadService#byHandle`, `#byId` | `404 USER_NOT_FOUND`. Identical to a handle that never existed. The handle stays unavailable for registration, so the response does not reveal availability either                                                                            |
| 2   | `privacy.profile.searchability`        | Same                                                                                                                    | `EVERYONE`  | `privacy` → `PrivacyDecisionService#canAppearInSearch`; called by `search` → `PeopleSearchService#search`                       | The account is simply absent from results. No "hidden result" marker, no result count change hint                                                                                                                                             |
| 3   | `privacy.posts.default_audience`       | `PUBLIC`, `FOLLOWERS`, `FRIENDS`, `CLOSE_FRIENDS`, `PRIVATE` (not `CUSTOM` — custom requires an explicit list per post) | `FOLLOWERS` | `posts` → `PostCreateService#resolveAudience` (applied when the client omits `audience`); the per-post value always wins        | N/A (write-side default). Post-level denial is `404 POST_NOT_FOUND`                                                                                                                                                                           |
| 4   | `privacy.stories.default_audience`     | `PUBLIC`, `FOLLOWERS`, `FRIENDS`, `CLOSE_FRIENDS`                                                                       | `FRIENDS`   | `stories` → `StoryCreateService#resolveAudience`                                                                                | `404 STORY_NOT_FOUND`                                                                                                                                                                                                                         |
| 5   | `privacy.friends_list.visibility`      | Full `PrivacySetting`                                                                                                   | `FRIENDS`   | `privacy` → `PrivacyDecisionService#canViewFriendsList`; called by `socialgraph` → `FriendListReadService#list`                 | `404 USER_NOT_FOUND` when the profile itself is not visible; `403 FORBIDDEN` with `code = FRIENDS_LIST_PRIVATE` when the profile is visible but the list is not (the existence of the list is not itself secret once you can see the profile) |
| 6   | `privacy.friends_list.count_visible`   | `Boolean`                                                                                                               | `true`      | Same service, `#canViewFriendCount`                                                                                             | The count field is omitted from the profile response entirely (not zero, not `null` with a flag — absent)                                                                                                                                     |
| 7   | `privacy.following_list.visibility`    | Full `PrivacySetting`                                                                                                   | `EVERYONE`  | `privacy` → `#canViewFollowingList`; called by `socialgraph` → `FollowListReadService#listFollowing`                            | `403 FOLLOWING_LIST_PRIVATE`, or `404 USER_NOT_FOUND` if the profile is hidden                                                                                                                                                                |
| 8   | `privacy.followers_list.visibility`    | Full `PrivacySetting`                                                                                                   | `EVERYONE`  | `privacy` → `#canViewFollowersList`; called by `socialgraph` → `FollowListReadService#listFollowers`                            | `403 FOLLOWERS_LIST_PRIVATE`, or `404 USER_NOT_FOUND`                                                                                                                                                                                         |
| 9   | `privacy.following_list.count_visible` | `Boolean`                                                                                                               | `true`      | `#canViewFollowCounts`                                                                                                          | Field absent                                                                                                                                                                                                                                  |

### 2.2 Who can reach me

| #   | Setting key                               | Allowed values                                                                                                   | Default              | Enforcement point                                                                                                                          | What a denied caller sees                                                                                                                                                                                     |
| --- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10  | `privacy.follow.who_can_follow`           | `EVERYONE`, `FRIENDS_OF_FRIENDS`, `NO_ONE`                                                                       | `EVERYONE`           | `privacy` → `#canFollow`; called by `socialgraph` → `FollowService#follow`                                                                 | `403 FOLLOW_NOT_PERMITTED` when the profile is visible; `404 USER_NOT_FOUND` when it is not. When the value is `NO_ONE` the profile UI shows no follow affordance, and the API still enforces it              |
| 11  | `privacy.follow.approval_required`        | `Boolean`                                                                                                        | `false`              | `socialgraph` → `FollowService#follow` creates a `PENDING` edge instead of `ACTIVE`                                                        | `202 Accepted` with `state = PENDING`. The requester is told a request was sent, which the target consented to by choosing approval mode                                                                      |
| 12  | `privacy.friend.who_can_send_request`     | `EVERYONE`, `FRIENDS_OF_FRIENDS`, `NO_ONE`                                                                       | `FRIENDS_OF_FRIENDS` | `privacy` → `#canSendFriendRequest`; called by `socialgraph` → `FriendRequestService#send`                                                 | `403 FRIEND_REQUEST_NOT_PERMITTED`, or `404 USER_NOT_FOUND` if the profile is hidden                                                                                                                          |
| 13  | `privacy.messages.who_can_message`        | Full `PrivacySetting`                                                                                            | `FRIENDS_OF_FRIENDS` | `privacy` → `#canStartConversation`; called by `messaging` → `ConversationCreateService#create` and `MessageSendPolicy#check`              | `403 MESSAGE_NOT_PERMITTED` when the profile is visible; `404 USER_NOT_FOUND` when it is not. No typing indicator, no read receipt, no delivery state is ever synthesised for a blocked send                  |
| 14  | `privacy.messages.request_folder_enabled` | `Boolean`                                                                                                        | `true`               | `messaging` → `ConversationCreateService#routeToRequests`                                                                                  | Sender sees `state = REQUESTED`; they are told the message was sent to a request folder, which is true. Recipient gets no notification until acceptance                                                       |
| 15  | `privacy.messages.who_can_add_to_group`   | `EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE`                              | `FRIENDS`            | `messaging` → `GroupParticipantService#add`                                                                                                | `403 GROUP_ADD_NOT_PERMITTED` to the adder; the target is never silently added                                                                                                                                |
| 16  | `privacy.tags.who_can_tag`                | Full `PrivacySetting`                                                                                            | `FRIENDS_OF_FRIENDS` | `privacy` → `#canTag`; called by `posts` → `TagService#tag`                                                                                | `403 TAG_NOT_PERMITTED`. The post still publishes; the tag is dropped and the author is told the tag was not applied                                                                                          |
| 17  | `privacy.tags.review_required`            | `Boolean`                                                                                                        | `true`               | `posts` → `TagService#tag` creates the tag in `PENDING_REVIEW`                                                                             | The tagger sees `state = PENDING`. The tag does not appear on the target's profile, in the target's tagged-media surface, or in search until approved                                                         |
| 18  | `privacy.mentions.who_can_mention`        | Full `PrivacySetting`                                                                                            | `EVERYONE`           | `privacy` → `#canMention`; called by `posts` → `ContentEntityExtractor` + `MentionService#resolve` and `comments` → `CommentCreateService` | The mention is stored as **plain text**, not as a linked entity, and generates no notification. The author is not told who declined mentions (that would leak the setting); the client simply renders no link |
| 19  | `privacy.comments.who_can_comment`        | Full `PrivacySetting`                                                                                            | `EVERYONE`           | `privacy` → `#canComment`; called by `comments` → `CommentCreateService#create`                                                            | `403 COMMENT_NOT_PERMITTED` when the post is visible. The composer is hidden client-side as a courtesy, and the API enforces it regardless                                                                    |
| 20  | `privacy.comments.hold_for_review_from`   | `EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE` (meaning "hold from nobody") | `NO_ONE`             | `comments` → `CommentCreateService#holdDecision`                                                                                           | `201 Created` with `state = HELD`. The commenter can see their own held comment; nobody else can                                                                                                              |

Semantics note for #20: the value names _who is trusted to post without review_. `NO_ONE` means
nobody is held. Choosing `FRIENDS` means comments from anyone who is not a friend are held. The
setting is stored with this inverted-sounding but consistent meaning, and the UI label is
"Automatically hold comments from people outside…" so the user never has to reason about the enum.

### 2.3 Discoverability

| #   | Setting key                                 | Allowed values                                                                      | Default                                                                                                           | Enforcement point                                                                                                                                                                                                     | What a denied caller sees                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 21  | `privacy.email_discoverability`             | `EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE` | `FRIENDS_OF_FRIENDS`                                                                                              | `privacy` → `#canDiscoverByEmail`; called by `identity` → `ContactHashMatcher#match`                                                                                                                                  | The submitted hash is simply not in the match set. Unmatched hashes are **not** echoed back, so the caller cannot distinguish "no account" from "account that declined discovery"                                                                                                                                                                                                                                 |
| 22  | `privacy.phone_discoverability`             | Same                                                                                | `FRIENDS_OF_FRIENDS`                                                                                              | `privacy` → `#canDiscoverByPhone`; called by `identity` → `ContactHashMatcher#match`                                                                                                                                  | Same                                                                                                                                                                                                                                                                                                                                                                                                              |
| 23  | `privacy.search_engine_indexing`            | `Boolean`                                                                           | `false` for new accounts; `true` only if the user opts in **and** `privacy.profile.visibility = EVERYONE`         | `privacy` → `#isIndexable`; consumed by `apps/web` SSR (`generateMetadata`, `robots.ts`, `sitemap.ts`) and by `search` → `SitemapFeedService`                                                                         | The page is served with `X-Robots-Tag: noindex, nofollow`, `<meta name="robots" content="noindex,nofollow">`, no JSON-LD, no OpenGraph description, and the profile is absent from `sitemap.xml`. Setting it to `true` while profile visibility is not `EVERYONE` is rejected with `422 SETTING_CONFLICT` rather than silently ignored                                                                            |
| 24  | `privacy.profile.suggest_to_others`         | `Boolean`                                                                           | `true`                                                                                                            | `recommendations` → `CandidateFilter#eligible`                                                                                                                                                                        | The account never appears in "people you may know", contact-based suggestions, or community member suggestions                                                                                                                                                                                                                                                                                                    |
| 25  | `privacy.activity.online_status.visibility` | `EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE` | `FRIENDS`                                                                                                         | `privacy` → `#canSeeOnlineStatus`; enforced in `backend/realtime` `ChannelSubscriptionGuard` for `presence:{userId}` and in `users` → `ProfileReadService` for the `lastActiveAt` field                               | Subscription to the presence channel is refused with WS close reason `4403`; the profile response omits `onlineStatus` and `lastActiveAt` entirely. **Reciprocity rule:** a user who sets this to `NO_ONE` also stops receiving others' online status. This is enforced in `PresenceService#visibleTo` and stated in the setting's help text                                                                      |
| 26  | `privacy.activity.read_receipts.enabled`    | `Boolean`                                                                           | `true`                                                                                                            | `privacy` → `#canSendReadReceipts`; enforced in `messaging` → `ReadReceiptService#record`                                                                                                                             | The sender's message stays at `DELIVERED` and never advances to `READ`. **Reciprocity rule:** turning receipts off also hides other participants' receipts from you. Group conversations use the intersection: a receipt is shown only if both the reader and the viewer have receipts enabled                                                                                                                    |
| 27  | `privacy.notification_preview`              | `FULL`, `SENDER_ONLY`, `GENERIC`                                                    | `SENDER_ONLY`                                                                                                     | `notifications` → `PushPayloadBuilder#build`                                                                                                                                                                          | Push payload contains no message body when not `FULL`; `GENERIC` omits the sender too ("You have a new message"). Applies to lock-screen previews on both platforms                                                                                                                                                                                                                                               |
| 28  | `privacy.data.personalised_recommendations` | `Boolean`                                                                           | `true` (opt-out); `false` by default in regions where counsel requires opt-in — see [Legal review](#legal-review) | `recommendations` → `RankingFeatureGate#allowed`; `analytics` → `EventIngestService#accept`                                                                                                                           | Feed and discovery fall back to non-personalised ranking (recency + audience + community). The user is shown a plain explanation, not a degraded-experience nag                                                                                                                                                                                                                                                   |
| 29  | `privacy.data.analytics_telemetry`          | `Boolean`                                                                           | `false` before consent in consent-required regions, `true` elsewhere subject to the regional matrix in §8.2       | `analytics` → `EventIngestService#accept`, and client-side in `packages/analytics-events`                                                                                                                             | Product-analytics events are dropped at the client and rejected at the edge of the analytics module. Security and abuse-prevention logging continues (§8.1, strictly-necessary bucket) and that distinction is stated in the consent UI                                                                                                                                                                           |
| 30  | `privacy.data.ad_personalisation`           | `Boolean`                                                                           | `false`                                                                                                           | Reserved. No advertising system exists in Phase 1–6; the setting is stored and honoured by construction (there is nothing to personalise) and any future ad system must read it before its first line of ranking code | N/A                                                                                                                                                                                                                                                                                                                                                                                                               |
| 31  | `privacy.events.who_can_invite`             | `EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE` | `FRIENDS_OF_FRIENDS`; `FRIENDS` for a minor                                                                       | `privacy` → `#canInteract(WHO_CAN_INVITE_TO_EVENT)`; called by `events` → `EventService#invite`                                                                                                                       | The invitee is **skipped**, not rejected: `POST /events/{id}/invites` returns `200` with the invitee absent from `invited` and counted in `skipped`, so a form naming twenty people does not fail because one of them has a strict setting. No invite row, no notification, and — for a `PRIVATE` event — no read access is granted. The host is not told which setting refused, only that the person was skipped |
| 32  | `privacy.profile.communities_visibility`    | `EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE` | `EVERYONE`; `FRIENDS` for a minor                                                                                 | `privacy` → `#canViewGraphList(PROFILE_COMMUNITIES_VISIBILITY)`; called by `communities` → `ProfileCommunitiesService#communitiesOf` after `#canViewProfile`                                                          | `403 COMMUNITIES_LIST_PRIVATE` on `GET /communities/joined-by/{userId}`, never an empty page. Even when allowed, a non-owner sees only `PUBLIC` communities and `RESTRICTED` ones they are also a member of; `PRIVATE` and quarantined communities are never listed on another person's profile. The owner always sees all of their own                                                                           |
| 33  | `privacy.profile.birthday_visibility`       | `EVERYONE`, `FOLLOWERS`, `FRIENDS`, `FRIENDS_OF_FRIENDS`, `CLOSE_FRIENDS`, `NO_ONE` | `NO_ONE`; for a minor always `NO_ONE` and not changeable (`MINOR_LOCKED`)                                         | `profiles` → `ProfileService#birthday` after `#canViewProfile`; date read via `identity.api.BirthDates` only once the level admits the viewer                                                                         | Field absent from `ProfileView` (`birthday` null), as for any withheld field. Month and day only unless the owner set `showBirthYear` (V1074). Never shown for a minor, whatever is stored. The owner always sees their own                                                                                                                                                                                       |

### 2.4 Setting write rules

| Rule          | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint      | `GET /api/v1/users/me/privacy`, `PUT /api/v1/users/me/privacy` (full document, optimistic-concurrency via `version`), `PATCH` for single keys                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Authorization | `users:privacy:read:own` / `users:privacy:write:own` with `IsSelf`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Audit         | Every change writes a `privacy_settings_change` row (old value, new value, actor, requestId) retained 2 years, and the user can view their own change history                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Validation    | Unknown keys → `400 VALIDATION_FAILED` with `details[].code = UNKNOWN_SETTING`; invalid enum → `INVALID_ENUM`; conflicting combinations (§2.3 #23) → `422 SETTING_CONFLICT`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Retroactivity | Changing a setting takes effect immediately for future reads. It does **not** retroactively change the audience of already-published content: tightening `privacy.posts.default_audience` does not re-scope old posts. The settings screen says so, and offers a separate bulk action ("limit past posts to followers") which rewrites the audience of selected posts and is itself audited                                                                                                                                                                                                                                              |
| Propagation   | Setting writes invalidate the Redis entry, publish `PrivacySettingsChanged`, and trigger re-evaluation of derived surfaces: search index visibility flags, recommendation eligibility, sitemap inclusion, and presence subscriptions (open WebSocket subscriptions are re-evaluated and closed if no longer permitted)                                                                                                                                                                                                                                                                                                                   |
| Migration     | New settings ship with a documented default and a backfill migration. A user who has never touched a setting gets the current default; a user who has explicitly set it keeps their value even if the default changes. `privacy_settings.explicit_keys` tracks which keys the user has actually chosen                                                                                                                                                                                                                                                                                                                                   |
| Clients       | Web (`PrivacyForm`) and mobile (`PrivacySettingsScreen`) edit every kind the server publishes — `LEVEL` (the six `PrivacyLevel`s, most open first), `AUDIENCE` (without `CUSTOM`) and `BOOLEAN` — and use a per-setting `allowedValues` list instead when the server sends one. Both send **only the changed keys** in `PATCH /api/v1/privacy/settings`, because every key sent becomes explicit. Settings a minor cannot change (`PrivacySetting#minorForcedValue`, today `privacy.profile.birthday_visibility`) are shown with the reason rather than as a control, and a `MINOR_LOCKED` refusal is explained, never silently reverted |

---

<a id="visibility-algorithm"></a>

## 3. Visibility evaluation algorithm

One algorithm, one implementation:
`backend/api/src/main/java/com/nexora/privacy/domain/VisibilityEvaluator.java`, exposed through
`com.nexora.privacy.api.PrivacyDecisionService`. Every read path calls it. There is no second
copy, and no module reimplements any part of it.

### 3.1 Ordering

```
1. DELETED / EXISTENCE      → is the thing (and its author) still there at all?
2. BLOCK                    → bidirectional block between viewer and owner
3. ACCOUNT STATE            → owner suspended / deactivated / deletion-pending / banned
4. AUDIENCE                 → the audience stamped on this specific content
5. SETTING                  → the owner's privacy setting for this class of thing
6. MUTE / RESTRICT          → viewer's own filters and owner's restrict relationship
7. SAFETY LABEL             → moderation labels, age gates, geo blocks
```

### 3.2 Pseudocode

```
FUNCTION canView(viewer /* nullable = anonymous */, target, kind) -> Decision

  # ---------- 1. DELETED / EXISTENCE ----------
  IF target IS NULL                       RETURN DENY_NOT_FOUND("absent")
  IF target.deletedAt IS NOT NULL         RETURN DENY_NOT_FOUND("content_deleted")
  owner := resolveOwner(target)           # author, profile subject, conversation owner set
  IF owner IS NULL                        RETURN DENY_NOT_FOUND("owner_absent")
  IF owner.state == DELETED               RETURN DENY_NOT_FOUND("owner_deleted")

  # Staff case-bound access is a separate, explicitly audited path. It is NOT a
  # branch inside the user-facing evaluator: staff read through
  # CaseBoundDataAccessService, which calls this evaluator with the *subject's*
  # viewpoint for context and then applies its own case guards.
  IF viewer IS staffPrincipal             RETURN DENY_FORBIDDEN("use_case_bound_path")

  # ---------- 2. BLOCK (bidirectional, before everything else) ----------
  IF viewer IS NOT NULL AND viewer.id != owner.id THEN
      IF blockExists(owner.id, viewer.id) OR blockExists(viewer.id, owner.id) THEN
          RETURN DENY_NOT_FOUND("blocked")     # never reveals which direction
      END IF
      # For multi-party containers (group conversation, community post),
      # a block by ANY co-participant that would place blocker and blocked
      # in the same interaction surface is also disqualifying for that surface.
      IF kind IS multiParty AND anyParticipantBlocks(viewer, participants(target)) THEN
          RETURN DENY_NOT_FOUND("blocked_participant")
      END IF
  END IF

  # ---------- 3. ACCOUNT STATE ----------
  IF viewer IS NULL OR viewer.id != owner.id THEN
      SWITCH owner.state
        CASE ACTIVE:            /* continue */
        CASE DEACTIVATED:       RETURN DENY_NOT_FOUND("owner_deactivated")
        CASE DELETION_PENDING:  RETURN DENY_NOT_FOUND("owner_deletion_pending")
        CASE SUSPENDED:         RETURN DENY_NOT_FOUND("owner_suspended")
        CASE BANNED:            RETURN DENY_NOT_FOUND("owner_banned")
      END SWITCH
  END IF

  # Owner always sees their own content from here on, subject only to safety labels
  # that exist for legal reasons (step 7 handles that).
  IF viewer IS NOT NULL AND viewer.id == owner.id THEN
      GOTO step7
  END IF

  # ---------- 4. AUDIENCE (content-level) ----------
  IF target HAS audience THEN
      rel := relationship(viewer, owner)   # single batched query, see 3.4
      SWITCH target.audience
        CASE PUBLIC:        /* continue */
        CASE FOLLOWERS:     IF NOT rel.viewerFollowsOwner    RETURN DENY_NOT_FOUND("audience")
        CASE FRIENDS:       IF NOT rel.friends               RETURN DENY_NOT_FOUND("audience")
        CASE CLOSE_FRIENDS: IF NOT rel.ownerListsViewerAsCloseFriend
                                                            RETURN DENY_NOT_FOUND("audience")
        CASE PRIVATE:                                        RETURN DENY_NOT_FOUND("audience")
        CASE CUSTOM:        IF NOT inCustomAudience(target.id, viewer?.id)
                                                            RETURN DENY_NOT_FOUND("audience")
      END SWITCH
      IF viewer IS NULL AND target.audience != PUBLIC        RETURN DENY_NOT_FOUND("anonymous")
  END IF

  # ---------- 5. SETTING (owner-level, per kind) ----------
  settingKey := settingKeyFor(kind)        # e.g. PROFILE -> privacy.profile.visibility
  IF settingKey IS NOT NULL THEN
      value := settings(owner).get(settingKey)
      IF NOT settingPermits(value, viewer, owner, rel) THEN
          RETURN denialShapeFor(kind)      # NOT_FOUND for profile, FORBIDDEN for sub-lists
      END IF
  END IF

  FUNCTION settingPermits(value, viewer, owner, rel) -> boolean
      IF viewer IS NULL RETURN value == EVERYONE
      SWITCH value
        CASE EVERYONE:           RETURN true
        CASE FOLLOWERS:          RETURN rel.viewerFollowsOwner
        CASE FRIENDS:            RETURN rel.friends
        CASE FRIENDS_OF_FRIENDS: RETURN rel.friends OR rel.mutualFriendCount > 0
        CASE CLOSE_FRIENDS:      RETURN rel.ownerListsViewerAsCloseFriend
        CASE NO_ONE:             RETURN false
      END SWITCH
  END FUNCTION

  # ---------- 6. MUTE / RESTRICT ----------
  # These never hide something the viewer is entitled to see if they navigate
  # directly. They shape DISTRIBUTION. The surface tells the evaluator whether
  # it is a distribution surface (feed, notifications, search) or a direct read.
  IF surface IS distribution THEN
      IF viewerMutes(viewer, owner) OR viewerMutesKeyword(viewer, target.text)
                                                    RETURN DENY_FILTERED("muted")
      IF ownerRestricts(owner, viewer) AND kind == COMMENT
                                                    RETURN DENY_FILTERED("restricted")
      IF notificationPairBudgetExceeded(owner, viewer)
                                                    RETURN DENY_FILTERED("rate")
  END IF

  # ---------- 7. SAFETY LABEL ----------
  step7:
  label := safetyLabel(target)
  IF label IS NULL                                  RETURN ALLOW
  SWITCH label.type
    CASE SENSITIVE:      RETURN ALLOW_WITH_INTERSTITIAL(label.reason)
    CASE AGE_RESTRICTED: IF viewer IS NULL OR viewer.ageBand == MINOR
                              RETURN DENY_FORBIDDEN("age_restricted")
                         ELSE RETURN ALLOW_WITH_INTERSTITIAL(label.reason)
    CASE GEO_BLOCKED:    IF viewer.region IN label.blockedRegions
                              RETURN DENY_NOT_FOUND("geo")   # per-market legal removal
                         ELSE RETURN ALLOW
    CASE REMOVED:        IF viewer.id == owner.id RETURN ALLOW_WITH_NOTICE(label.caseRef)
                         ELSE RETURN DENY_NOT_FOUND("removed")
    CASE PENDING_REVIEW: IF viewer.id == owner.id RETURN ALLOW_WITH_NOTICE("under_review")
                         ELSE RETURN DENY_NOT_FOUND("pending")
  END SWITCH
END FUNCTION
```

### 3.3 Why block is first

Four reasons, in order of importance:

1. **Safety beats every other consideration.** A block is the strongest signal a user can send
   about another person. If any rule could run before it, there would be an ordering in which a
   blocked person still gets something — a count, a timing difference, an error message shape, a
   notification. Putting the block first removes the entire class.
2. **It is the only rule that must be honoured even when everything else says "allow".** A
   `PUBLIC` post by a person you blocked is still not shown to you, and yours is not shown to
   them. Audience says allow; the block overrules it. Any evaluation order where audience is
   consulted first has to remember to re-check, and one forgotten path is a real harm.
3. **It prevents the denial reason from leaking.** If audience were evaluated first, a blocked
   viewer could compare "denied because audience" against "denied because blocked" across several
   probes and learn their block status, plus the target's audience choices. With block first, all
   these collapse into the same `404`.
4. **It is cheap and highly selective.** One indexed lookup on
   `socialgraph_block (blocker_id, blocked_id)` — a single round trip that is batched per request
   and cached per (viewer, owner) pair for the request's lifetime — eliminates all further work
   for the pair. Evaluating it first is also the fastest order.

The block check is **bidirectional** (canonical §6): it does not matter who blocked whom. Nexora
does not offer a one-way block, because a one-way block leaves the blocker visible to the person
they are trying to get away from.

### 3.4 Relationship resolution and performance

`relationship(viewer, owner)` returns a `RelationshipSnapshot`:

```java
record RelationshipSnapshot(
    boolean self,
    boolean blockedEitherDirection,
    boolean viewerFollowsOwner,
    boolean ownerFollowsViewer,
    boolean friends,                        // accepted friendship, symmetric
    boolean ownerListsViewerAsCloseFriend,  // asymmetric by design
    int     mutualFriendCount,              // capped at 1 for the FoF predicate
    boolean viewerMutesOwner,
    boolean ownerRestrictsViewer
) {}
```

- Resolved by one query per (viewer, owner) pair, memoised in a request-scoped map.
- Feed and list hydration use `RelationshipSnapshotBatchLoader`, which resolves N owners in a
  single query and never issues per-item lookups (no N+1 privacy checks).
- `mutualFriendCount` is computed with `LIMIT 1` semantics because the only question asked is
  "is there at least one", which keeps `FRIENDS_OF_FRIENDS` from becoming a graph traversal.
- **Redis caching is advisory only.** A cache miss re-queries PostgreSQL. Redis loss degrades
  latency, never correctness (canonical §10.6). Blocks are never served from a stale cache: block
  writes publish an invalidation and the block lookup has a 5-second maximum cache TTL.
- The evaluator is **fail-closed**. Any exception inside it produces `DENY_NOT_FOUND` and an
  error-level log with the `requestId`. A privacy check that cannot complete never defaults to allow.

### 3.5 Decision outcomes and their HTTP mapping

| Decision                          | Meaning                                                         | HTTP / behaviour                                                                  |
| --------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `ALLOW`                           | Fully visible                                                   | `200`                                                                             |
| `ALLOW_WITH_INTERSTITIAL(reason)` | Visible behind a click-through                                  | `200` with `safetyLabel` in the response; the client must render the interstitial |
| `ALLOW_WITH_NOTICE(ref)`          | Owner-only view of their own removed/pending content            | `200` with a notice object and the case reference                                 |
| `DENY_FILTERED(reason)`           | Entitled to see it, but excluded from this distribution surface | Item omitted from the list; no error, no gap marker, cursor stays stable          |
| `DENY_FORBIDDEN(reason)`          | Not entitled, and existence is not secret                       | `403` with a specific code (`FRIENDS_LIST_PRIVATE`, `AGE_RESTRICTED`, …)          |
| `DENY_NOT_FOUND(reason)`          | Not entitled, and existence is secret                           | `404` with the resource's not-found code. The `reason` is logged, never returned  |

Verification: `PrivacyDecisionServiceMatrixTest` enumerates
`Audience.values() × PrivacySetting.values() × {self, close friend, friend, follower, followed-by,
FoF, stranger, anonymous, blocker, blocked, muted, restricted} × {ACTIVE, DEACTIVATED, SUSPENDED,
BANNED, DELETION_PENDING, DELETED}` and fails on any unhandled combination. Adding a value to
either enum breaks the build until the matrix is extended.

---

## 4. Blocking semantics

`socialgraph_block (blocker_id, blocked_id, created_at)`, unique on the pair, evaluated
bidirectionally. Blocking is instantaneous, silent, and takes effect on every surface below in the
same transaction.

### 4.1 Surface × behaviour matrix

Read as: **A blocked B.** "A (blocker)" describes what A experiences; "B (blocked)" describes what
B experiences. B is never told a block exists.

| Surface                                 | A (blocker) experiences                                                                                                                                                                                                                                                                                                                                                              | B (blocked) experiences                                                                                                                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Profile**                             | B's profile is unreachable: `404 USER_NOT_FOUND`. A sees a "You blocked @b" state only in Settings → Blocked accounts, where unblocking is possible                                                                                                                                                                                                                                  | A's profile is unreachable: `404 USER_NOT_FOUND`. Identical to a deleted or never-existing handle. Previously-loaded pages fail on refresh with the same 404                                                                          |
| **Search (people)**                     | B never appears in A's people search                                                                                                                                                                                                                                                                                                                                                 | A never appears in B's people search. B's own handle search still works                                                                                                                                                               |
| **Search (content)**                    | B's posts, comments, and communities-as-authored never appear                                                                                                                                                                                                                                                                                                                        | A's content never appears                                                                                                                                                                                                             |
| **Feed / discovery**                    | Nothing authored, reshared, or reacted-to-by B appears. Reshares _of_ B's content by third parties are also removed                                                                                                                                                                                                                                                                  | Nothing authored or reshared by A appears                                                                                                                                                                                             |
| **Existing content by the other party** | A's prior likes and comments on B's content are hidden from A's view of that content and removed from B's counts of A. They are not deleted from the database (they may be case evidence)                                                                                                                                                                                            | Same, mirrored                                                                                                                                                                                                                        |
| **Comments**                            | B cannot comment on A's posts (`404` on the post itself, so the composer never renders). B's historical comments on A's posts are hidden from everyone except B                                                                                                                                                                                                                      | A cannot comment on B's posts. A's historical comments on B's posts are hidden from everyone except A                                                                                                                                 |
| **Mentions**                            | A cannot be mentioned by B: the mention stores as plain text with no entity, no link, no notification. Existing mentions of A in B's content are unlinked                                                                                                                                                                                                                            | B cannot be mentioned by A, same mechanics                                                                                                                                                                                            |
| **Tags**                                | B cannot tag A. Existing tags of A by B are removed                                                                                                                                                                                                                                                                                                                                  | B's tags by A are removed                                                                                                                                                                                                             |
| **Direct messages**                     | Existing 1:1 conversation moves to a read-only archived state for A; A can read history and delete the conversation, cannot send                                                                                                                                                                                                                                                     | Same read-only state for B, with no explanation beyond "You can't reply to this conversation." B's send attempt returns `403 MESSAGE_NOT_PERMITTED`; no message is stored, no delivery or read state is invented                      |
| **Group conversations**                 | A and B may remain in a group they were both in before the block. Neither is auto-removed (that would leak the block to the group), but A sees B's messages collapsed behind "Message from a blocked account — tap to view", and A gets no notifications for them. New group creation cannot include both                                                                            | B sees A's messages normally. B cannot add A to a new group; the add fails with `403`. B is not told why                                                                                                                              |
| **Message requests**                    | A never receives a request from B                                                                                                                                                                                                                                                                                                                                                    | B's request is accepted by the API surface shape but is dropped server-side and never surfaces; B sees the same `state = REQUESTED` a non-blocked stranger would see. This is deliberate: an explicit failure would confirm the block |
| **Recommendations**                     | B is excluded from "people you may know", contact suggestions, community member suggestions, and mutual-friend hints, in both directions                                                                                                                                                                                                                                             | Same                                                                                                                                                                                                                                  |
| **Communities**                         | Both may remain members of a shared community; neither is removed. A does not see B's posts or comments in the community; B does not see A's. Neither can react to or reply to the other. If B is a community moderator, B's moderation actions on A's content are blocked and routed to another community moderator; if no other moderator exists, they route to the platform queue | Same, mirrored. B is not told that a specific member blocked them                                                                                                                                                                     |
| **Community membership lists**          | B is absent from A's view of the member list; the count is unchanged (changing it would leak)                                                                                                                                                                                                                                                                                        | A is absent from B's view                                                                                                                                                                                                             |
| **Events**                              | B cannot RSVP to or view A's private events; a public event created by A is visible to B only as a page without A's identity linked, and B cannot RSVP                                                                                                                                                                                                                               | Mirrored                                                                                                                                                                                                                              |
| **Notifications**                       | A receives no notification originating from B, ever                                                                                                                                                                                                                                                                                                                                  | B receives no notification originating from A, and no notification is generated by B's actions toward A                                                                                                                               |
| **Follows**                             | The block **destroys** existing follow edges in both directions. Re-following requires unblocking                                                                                                                                                                                                                                                                                    | B's follow of A disappears. B is not notified. If B attempts to follow A, `404 USER_NOT_FOUND`                                                                                                                                        |
| **Friendship**                          | The block **destroys** the friendship and any close-friend listing in both directions                                                                                                                                                                                                                                                                                                | Same                                                                                                                                                                                                                                  |
| **Stories / short video**               | B's stories and short videos are invisible to A; A's are invisible to B, including in any resharing chain                                                                                                                                                                                                                                                                            | Same                                                                                                                                                                                                                                  |
| **Media / signed URLs**                 | A previously-issued signed URL cannot be refreshed once a block exists; `media:asset:read` re-evaluates and returns `404`. Already-downloaded bytes are, honestly, gone from our control                                                                                                                                                                                             | Same                                                                                                                                                                                                                                  |
| **Presence / typing / read receipts**   | No presence, typing, or read state for B. WS `presence:{B}` subscription is closed with `4403`                                                                                                                                                                                                                                                                                       | Same                                                                                                                                                                                                                                  |
| **Mutual-friend counts**                | B is excluded from any mutual-friend count A sees                                                                                                                                                                                                                                                                                                                                    | A is excluded from B's counts                                                                                                                                                                                                         |
| **Reporting**                           | A can still report B (a blocked account must remain reportable, or blocking would be a shield for the abuser). The report opens a case normally                                                                                                                                                                                                                                      | B can still report A                                                                                                                                                                                                                  |
| **Blocked list visibility**             | Only A can see A's blocked list. It is never exposed via API to anyone else, is excluded from data exports of _other_ users, and is included in A's own export                                                                                                                                                                                                                       | B cannot enumerate who blocked them, and no endpoint exposes a "blocked by" count                                                                                                                                                     |

### 4.2 Block-adjacent controls (deliberately weaker, deliberately different)

| Control                                    | What it does                                                                                                                                                                                | What it does not do                                                                                                                | Visible to target                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Mute**                                   | Removes the muted account's content from the muter's feed and stops notifications from them                                                                                                 | Does not affect the muted account's ability to see or interact; does not break follows; does not hide content on direct navigation | No                                                                                    |
| **Mute keyword**                           | Filters content containing the keyword from feed, search, and notifications for that user                                                                                                   | Does not delete or report anything                                                                                                 | No                                                                                    |
| **Restrict**                               | The restricted account's comments on your content are held for your approval and are visible only to them until you approve; their DMs move to requests; they see no read receipts from you | Does not hide your content from them, does not break the follow, does not notify them                                              | No — this is the point of restrict; it is for situations where a block would escalate |
| **Limit interactions** (temporary, 7 days) | Only followers older than 7 days may comment, mention, or DM you                                                                                                                            | Does not affect existing conversations                                                                                             | No                                                                                    |
| **Block**                                  | Everything in §4.1                                                                                                                                                                          | Cannot stop screenshots, off-platform behaviour, or a new account                                                                  | No, though the effect is inferable                                                    |

### 4.3 Block evasion

Blocking a person does not stop them creating a new account. We treat evasion as an enforcement
problem, and we say so in the product rather than implying the block is absolute:

- `BlockEvasionDetector` (`com.nexora.security.domain`) links a new account to prior blocks via
  registration cluster signals (device id, IP /24, ASN, contact-domain, behavioural fingerprint)
  when the new account contacts or views a person who blocked a linked account within 7 days.
- A positive match with a confidence over the threshold opens a `HARASSMENT_BLOCK_EVASION` case at
  severity 4 and pre-emptively applies the block to the new account.
- The victim is not told "we think this is the same person" (we may be wrong, and naming a specific
  account would be a serious error). They are told the interaction was prevented.
- Detection signals are retained 180 days and are covered by the data inventory (§5) as
  "abuse-prevention signals".

### 4.4 Enforcement points

| Where                      | Method                                                                                                                                                                                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every single-resource read | `PrivacyDecisionService#canView` step 2                                                                                                                                                                                                                                                             |
| Every list/feed hydration  | `RelationshipSnapshotBatchLoader` + `VisibilityFilter#filter`                                                                                                                                                                                                                                       |
| Search                     | `PeopleSearchService`, `ContentSearchService` post-filter (index-side filter plus a post-filter, because the index can lag a block by up to 2 s)                                                                                                                                                    |
| Recommendations            | `CandidateFilter#eligible`                                                                                                                                                                                                                                                                          |
| Notifications              | `NotificationDispatchService#suppress` (checked at _send_ time, not only at _create_ time)                                                                                                                                                                                                          |
| Realtime                   | `ChannelSubscriptionGuard` on subscribe, and `PresenceService#visibleTo` on every fan-out                                                                                                                                                                                                           |
| Messaging                  | `MessageSendPolicy#check` and `ConversationReadService#hydrate`                                                                                                                                                                                                                                     |
| Media                      | `MediaAccessService#issueSignedUrl`                                                                                                                                                                                                                                                                 |
| Community moderation       | `MembershipService#refuseIfBlocked` (404) and `CommunityModerationRouter#route` (a held post no moderator outside a block can review); removing a published post, `CommunityPostRemovalService#remove` (404 `POST_NOT_FOUND`, identical to a missing post, checked before the post's state — V1078) |

Verification: `BlockSemanticsMatrixTest` walks every row of §4.1 as a behavioural test with two
fixture accounts, asserting both the blocker's and the blocked party's view, and asserting that no
response body or status code differs between "blocked" and "does not exist".

---

## 5. Data inventory

> **Lawful basis needs legal review.** The "Lawful-basis candidate" column is an _engineering
> hypothesis_ written to help counsel, not a determination. Do not cite it externally. Per-market
> confirmation is tracked in [Legal review](#legal-review).

| Data category                     | Examples                                                                                                                          | Purpose                                                                           | Lawful-basis candidate (**requires legal review**)                                     | Retention                                                                                                                                       | Where stored                                                                              | Deletion behaviour                                                                                                                                                                                                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account identifiers               | `user_id` (UUIDv7), handle, handle history                                                                                        | Identify the account, prevent impersonation                                       | Contract                                                                               | Life of account; handle history 2 years after change                                                                                            | `identity_user`, `identity_handle_history` (PostgreSQL)                                   | Hard-deleted at step 5 of the deletion workflow. `user_id` survives only inside pseudonymised records (§6.2 step 8)                                                                                                                                                                       |
| Authentication credentials        | Argon2id password hash, TOTP secret, WebAuthn public keys and sign counters, recovery-code hashes                                 | Authenticate the user                                                             | Contract; security is a legitimate interest                                            | Life of account; revoked factors purged after 30 days                                                                                           | `auth_credential`, `auth_mfa_totp`, `auth_webauthn_credential`                            | Hard-deleted immediately at deletion request (step 2), before the grace period ends, because they are useless for recovery once deletion is requested and dangerous to keep                                                                                                               |
| Contact points                    | Email, phone, verification state, `sha256(normalized + pepper)` lookup hashes                                                     | Login, recovery, notifications, contact discovery                                 | Contract; consent for discovery                                                        | Life of account; unverified contacts purged after 30 days                                                                                       | `identity_email`, `identity_phone`                                                        | Hard-deleted at step 5. Lookup hashes deleted with them. A suppression hash (email only) may be retained under legal hold if there is an open safety matter — see step 8                                                                                                                  |
| Profile content                   | Display name, bio, avatar, banner, links, pronouns, location text                                                                 | Present the account to others                                                     | Contract                                                                               | Life of account                                                                                                                                 | `profiles_profile`, media in S3                                                           | Hard-deleted at step 5; media purged at step 7                                                                                                                                                                                                                                            |
| Birth date / age band             | Exact date at signup; derived `ageBand` ∈ {MINOR_UNDER_13, MINOR_13_17, ADULT_18_PLUS}                                            | Age gating, minor protections, legal obligations                                  | Legal obligation; contract                                                             | Life of account; age band retained 3 years after deletion in pseudonymised form where a minor-safety matter existed                             | `identity_user.birth_date`, `identity_age_assurance`                                      | Birth date hard-deleted at step 5; age band survives only in a pseudonymised safety record if step 8 applies                                                                                                                                                                              |
| User-generated content            | Posts, comments, stories, short videos, community posts, event descriptions, message bodies                                       | Deliver the product                                                               | Contract                                                                               | Life of account, unless the user deletes sooner. Stories 24 h + 7 d soft window. Messages: life of conversation                                 | `posts_post`, `comments_comment`, `stories_story`, `shortvideo_item`, `messaging_message` | Hard-deleted at step 5 for content authored by the user. Messages: the user's own copies are deleted; a message already delivered to another participant is removed from the deleting user's view and retained for the recipient (documented in §6.2, step 5, with the honest limitation) |
| Media assets                      | Original uploads, derived variants, thumbnails, perceptual hashes                                                                 | Deliver the product; prevent re-upload of known-bad content                       | Contract; safety as legitimate interest                                                | Life of the referencing content; orphaned uploads 24 h                                                                                          | S3 `nexora-uploads` (transient), `nexora-media`                                           | Purged from S3 and invalidated at CDN at step 7. Perceptual hashes of content removed for a severity-5 policy violation are retained indefinitely as a hash, with no link back to the user (see §7)                                                                                       |
| Social graph                      | Follows, friendships, close-friend lists, blocks, mutes, restricts, community memberships                                         | Deliver the product; enforce privacy and safety                                   | Contract                                                                               | Life of account                                                                                                                                 | `socialgraph_*`, `communities_membership`                                                 | Edges hard-deleted at step 6. **Blocks placed _by other users against_ the deleted account are retained for 180 days** as a pseudonymous signal, so a re-registration by the same person does not immediately reach someone who blocked them. This is documented to users                 |
| Engagement records                | Reactions, bookmarks, story views, RSVP, watch progress                                                                           | Deliver the product; ranking                                                      | Contract; legitimate interest for ranking                                              | Life of account; watch progress 90 days                                                                                                         | `reactions_reaction`, `posts_bookmark`, `stories_view`, `events_rsvp`                     | Hard-deleted at step 6                                                                                                                                                                                                                                                                    |
| Derived ranking features          | Affinity scores, topic vectors, feed candidate caches                                                                             | Rank the feed and recommendations                                                 | Legitimate interest, with an opt-out (§2.3 #28)                                        | 90 days rolling                                                                                                                                 | Redis + `recommendations_feature`                                                         | Deleted at step 6; caches expire naturally within 24 h and are explicitly purged                                                                                                                                                                                                          |
| Search index entries              | Tokenised profile and content text, visibility flags                                                                              | Search                                                                            | Contract                                                                               | Mirrors the source                                                                                                                              | PostgreSQL FTS columns (Phase 7: OpenSearch)                                              | Removed at step 5 in the same transaction as the source, plus a reconciliation sweep at step 9                                                                                                                                                                                            |
| Device and session metadata       | Session id, `X-Nexora-Device-Id` hash, platform, app version, IP address, user agent, approximate city-level geo, timestamps      | Session management, account-takeover detection, abuse prevention                  | Legitimate interest (security); contract                                               | Sessions: life of session + 90 days. IP addresses: 90 days, then truncated to /24 (IPv4) or /48 (IPv6) and kept 90 more days for abuse analysis | `auth_session`, `security_login_event`                                                    | Hard-deleted at step 6, except events tied to an open abuse or security investigation, which are pseudonymised (step 8)                                                                                                                                                                   |
| Push tokens                       | FCM/APNs registration tokens                                                                                                      | Deliver notifications                                                             | Contract                                                                               | Life of the installation; purged 60 days after last successful send                                                                             | `notifications_device_token`                                                              | Hard-deleted at step 2 (immediately), which also stops all notifications                                                                                                                                                                                                                  |
| Notification records              | Notification rows, read state, delivery outcome                                                                                   | Deliver notifications; support debugging                                          | Contract                                                                               | 90 days                                                                                                                                         | `notifications_notification`                                                              | Hard-deleted at step 6                                                                                                                                                                                                                                                                    |
| Privacy and preference settings   | The catalogue in §2, plus notification preferences and locale                                                                     | Honour user choices                                                               | Contract                                                                               | Life of account; change history 2 years                                                                                                         | `privacy_settings`, `privacy_settings_change`                                             | Hard-deleted at step 5. Change history deleted with it unless under legal hold                                                                                                                                                                                                            |
| Consent records                   | Consent version, decision, timestamp, mechanism, region at the time                                                               | Demonstrate the basis for telemetry and personalisation                           | Legal obligation (record-keeping)                                                      | 5 years after withdrawal                                                                                                                        | `privacy_consent_record`                                                                  | **Retained** in pseudonymised form after deletion: a consent record must survive the deletion of the data it authorised, or we cannot show why we processed. This exception is called out to the user in the deletion flow                                                                |
| Reports (as reporter)             | Report category, free text, target reference, timestamp                                                                           | Operate moderation                                                                | Legitimate interest (safety); legal obligation in some markets                         | 3 years from case closure                                                                                                                       | `moderation_report`                                                                       | **Pseudonymised**, not deleted, at step 8: reporter identity replaced with a stable pseudonym so that appeal integrity and repeat-reporter detection survive                                                                                                                              |
| Moderation cases and decisions    | Category, severity, evidence references, decision, action, duration, reviewer, policy version                                     | Operate moderation; handle appeals; transparency reporting; defend against claims | Legitimate interest (safety); legal obligation                                         | 5 years from decision (7 years for child-safety and law-enforcement referrals)                                                                  | `moderation_case`, `moderation_decision`, `moderation_case_evidence`                      | **Pseudonymised** at step 8. Evidence media for severity-5 categories is handled under the separate legal-hold path and is not deleted on user request                                                                                                                                    |
| Strikes and enforcement state     | Strike rows, expiry, restrictions, suspension/ban records                                                                         | Apply the penalty model; prevent ban evasion                                      | Legitimate interest (safety)                                                           | Active strikes decay per `MODERATION_SYSTEM.md` §8.1; ban records indefinitely as a pseudonymous ban signal                                     | `moderation_strike`, `moderation_restriction`, `moderation_enforcement`                   | Ban signal (hashed device/contact/cluster identifiers) is **retained indefinitely** and unlinked from the account. Everything else pseudonymised at step 8                                                                                                                                |
| Appeals                           | Appeal text, outcome, reviewer                                                                                                    | Operate appeals                                                                   | Legitimate interest; legal obligation in some markets                                  | 5 years                                                                                                                                         | `moderation_appeal`                                                                       | Pseudonymised at step 8                                                                                                                                                                                                                                                                   |
| Immutable audit log               | Staff action records per `RBAC_MATRIX.md` §7                                                                                      | Accountability, insider-abuse detection, investigations                           | Legal obligation; legitimate interest                                                  | 3–7 years per action class (`RBAC_MATRIX.md` §7)                                                                                                | `security_audit_event` + S3 Object Lock archive                                           | **Never deleted and never modified.** Target user references become pseudonymous when the user is deleted; the event itself survives. This is stated in the deletion flow                                                                                                                 |
| Abuse-prevention signals          | Registration cluster ids, rate-limit counters, block-evasion fingerprints, link/domain reputation, duplicate-content fingerprints | Prevent spam, bots, and block evasion                                             | Legitimate interest (security and safety)                                              | 180 days; counters expire in hours                                                                                                              | Redis + `security_signal`                                                                 | Unlinked from the account at step 6 and retained as pseudonymous signals for the remainder of their 180 days                                                                                                                                                                              |
| Product analytics events          | Screen views, feature usage, funnel steps, performance timings, keyed by a pseudonymous `analytics_actor_key`                     | Improve the product                                                               | Consent where required, otherwise legitimate interest — **market-dependent, see §8.2** | Event-level 13 months; aggregates indefinitely                                                                                                  | `analytics_event` (partitioned), aggregate tables                                         | Event rows for the actor key are deleted at step 6. Aggregates already computed are not recomputed; they contain no individual-level data                                                                                                                                                 |
| Crash and performance diagnostics | Stack traces, device model, OS version, app version, breadcrumb trail                                                             | Fix defects                                                                       | Legitimate interest                                                                    | 90 days                                                                                                                                         | Observability backend                                                                     | Deleted with the actor key at step 6                                                                                                                                                                                                                                                      |
| Operational logs                  | Structured request logs with `requestId`, `actorId`, route, status, latency                                                       | Debugging, security investigation                                                 | Legitimate interest                                                                    | 30 days hot, 90 days cold, then deleted                                                                                                         | CloudWatch → S3                                                                           | `actorId` is a UUID with no PII; logs are not individually deleted on request (documented in §6.2 step 9 as an honest limitation), and they age out within 90 days                                                                                                                        |
| Data-subject request records      | Request type, verification method, fulfilment timestamps, export manifest hash                                                    | Demonstrate that we honoured the request                                          | Legal obligation                                                                       | 3 years                                                                                                                                         | `privacy_data_request`                                                                    | Retained (pseudonymised) — a deletion record must outlive the deletion                                                                                                                                                                                                                    |
| Backups and PITR                  | Full snapshots and WAL for point-in-time recovery                                                                                 | Disaster recovery                                                                 | Legitimate interest                                                                    | 35 days (see §8)                                                                                                                                | RDS automated backups + snapshot copies, KMS-encrypted                                    | Not selectively editable. Deleted data reappears in a restore only until the backup ages out; a restore triggers the deletion-replay job (§6.2 step 9)                                                                                                                                    |
| Legal hold set                    | Any of the above, frozen for a specific matter                                                                                    | Comply with legal process                                                         | Legal obligation                                                                       | Until the hold is lifted                                                                                                                        | Flagged in place via `admin:legal-hold:write`                                             | Deletion is **suspended** for held records; the user is told a hold exists (where lawful to say so) and told when it lifts                                                                                                                                                                |

<a id="translation"></a>

### 5.1 Machine translation — a third-party processor, on request only

"See translation" (`POST /api/v1/translations`, `com.nexora.translation`) sends the text of one post or comment to
the configured provider (`NEXORA_TRANSLATION_PROVIDER`: a LibreTranslate host, DeepL or Google Cloud Translation).
That provider is a **processor** of user-generated content, and it is off by default: with `none`,
`capabilities.translation` is false, no client offers translation and nothing is sent anywhere.

When it is on, the rules are:

- **Only on the reader's request, or their standing choice.** Text is sent when a reader taps "See translation",
  or when they turned on "Translate posts automatically" (`identity_user.translate_automatically`, V1073) and the
  post comes into view. Nothing is translated in the background, on publish, or for a reader who did neither.
- **Only what the reader can already see.** The server runs the ordinary read gate (audience, blocks both ways,
  custom audiences, held/hidden comments, safety labels, community and approval gates) before anything leaves; a
  refusal is the same `404` an unknown id gets. The request carries the text and the target language — no author,
  reader or post identifiers.
- **Not stored beyond a short cache.** Results live only in Redis (`CacheNamespace.TRANSLATION`, 1 h), keyed by
  target, body hash, language and provider; text with a `PRIVATE` or `CUSTOM` audience (or a comment under such a
  post) uses `TRANSLATION_RESTRICTED` (10 min). No translation is written to the database,
  the search index, exports or analytics. An edit changes the body hash, so the old translation is never served.
- **Counts only in telemetry.** `nexora_translation_requests_total{provider,outcome}`; no text, ids or languages.
- **Key server-side.** The provider key is sent in a header from the server, never logged, never sent to a client.

What the provider does with submitted text (retention, use for training, location of processing) is set by its
own terms, not by this code; the processor agreement is an open legal item (`LEGAL_REVIEW.md` X-9).

---

## 6. Data subject rights architecture

Endpoints live under `/api/v1/users/me/data/**` for self-service and
`/api/v1/admin/data-requests/**` for staff-assisted handling (`admin:data-request:execute`,
which requires a separately-verified request and a second verifier — `RequestVerified`).

Every request type is tracked in `privacy_data_request` with a state machine:
`RECEIVED → VERIFIED → IN_PROGRESS → COMPLETED | REJECTED | PARTIALLY_FULFILLED`,
each transition audited. The user can see the state and an honest ETA.

### 6.1 Export (access / portability)

| Aspect                       | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trigger                      | `POST /api/v1/users/me/data/exports` — `users:account:export:own`, `IsSelf`, `StepUpRecent(15m)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Rate limit                   | 1 completed export per 30 days per account (`ExportRateLimit`); a second request inside the window returns `429 RATE_LIMITED` with the next-eligible timestamp. Staff-assisted requests bypass the limit and are audited                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Format                       | A single ZIP containing (a) **NDJSON** files, one per data category, machine-readable and stable-schema'd; (b) an **HTML index** (`index.html`) with human-readable rendering and links into the media folder; (c) `manifest.json` listing every file with a SHA-256 hash, the schema version, the export timestamp, and the category → file mapping; (d) `README.txt` explaining the structure and what is deliberately absent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Contents                     | `account.ndjson` (identifiers, contact points, verification state, birth date, age band, account state history) · `profile.ndjson` · `privacy_settings.ndjson` + `privacy_settings_history.ndjson` · `consent.ndjson` · `posts.ndjson`, `comments.ndjson`, `stories.ndjson`, `shortvideo.ndjson` (with audience values and entity offsets) · `reactions.ndjson`, `bookmarks.ndjson` · `messages.ndjson` (the user's own messages plus messages others sent in conversations the user is part of — see the note below) · `conversations.ndjson` (participants, timestamps) · `social_graph.ndjson` (follows, friends, close friends) · `blocks.ndjson`, `mutes.ndjson`, `restricts.ndjson` · `communities.ndjson`, `pages.ndjson`, `events.ndjson` · `notifications.ndjson` (90-day window) · `sessions.ndjson` (device, platform, approximate city, timestamps; IP addresses truncated) · `reports_filed.ndjson` · `enforcement.ndjson` (decisions against the user, with the policy cited, the action, and the appeal outcome) · `analytics_summary.ndjson` (categories of telemetry collected, not the raw event firehose) · `media/` (original-quality files, original filenames where known, EXIF already stripped as it was on ingest) |
| Deliberately absent, and why | Other users' contact details; who blocked the requester (revealing it would endanger the blocker); internal moderation notes and reviewer identities (safety of staff, integrity of review); other users' identities in group conversations beyond their public handle and display name; raw analytics event rows (the summary is provided instead — raw rows contain no additional information about the person and shipping them would be noise, and this choice is stated in the README); security signal internals (revealing detection logic aids evasion). Each omission is listed explicitly in `README.txt` so the export is honest about its own boundaries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Messages note                | The export includes messages sent _to_ the user by others, because those messages are part of the user's own conversation history and the user can already read them in the product. It does not include anything from conversations the user is not a participant of. This is stated in the README                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Generation                   | Asynchronous, `backend/workers` → `DataExportWorker`, streaming to S3 `nexora-exports/{userId}/{requestId}/export.zip` with SSE-KMS using the `s3-exports` CMK. The worker reads through the same module `api` interfaces the product uses, so an export can never include something the product would not show the user                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Delivery                     | In-product download link plus an email notification to the verified address. The link resolves to a signed URL valid 15 minutes, re-issuable from the product for 7 days while authenticated with step-up. The object is deleted after 7 days by `ExportReaperWorker`. The ZIP is **not** password-protected — a password shipped alongside the file adds no security; instead the download requires an authenticated, stepped-up session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Size                         | Exports over 2 GiB are split into `export.part01.zip`… with the manifest in part 1. No export is refused for size                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| SLA                          | Target 24 hours, hard commitment 30 days. Progress visible in-product. If a category fails, the export completes as `PARTIALLY_FULFILLED` with the failure named in the manifest rather than silently omitted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Audit                        | Request, verification, generation, each download, and expiry are audit events                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

#### 6.1.1 As built — where the implementation differs from the table above

The table is the design. `DataExportWorker` now exists and produces real archives, and this
subsection records where it does something different, so that the document is not read as a
description of behaviour nobody wrote. The following scope is source-level implementation evidence,
not a certification of deployed behaviour or legal completeness.

**Matches the design.** The ZIP layout (NDJSON per category + `index.html` + `manifest.json` +
`README.txt`), SHA-256 per file in the manifest, the manifest's own digest stored on
`privacy_data_request.manifest_hash`, the object key `{userId}/{requestId}/export.zip` in the
exports bucket, the 15-minute signed URL, the 7-day archive life, one export per 30 days, and
omissions stated explicitly in `README.txt`.

The blocked-list rule is implemented exactly as specified and asserted in both directions:
`socialgraph_block` is read on `blocker_id` only, so an account learns who it blocked and never
who blocked it. `scripts/smoke-export.sh` produces a second account's archive and asserts there
is no `blocker_id` column anywhere in it.

**Differs, and why.**

| Design says                                                            | As built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Export trigger                                                         | `POST /users/me/export` is the implemented caller-owned audited request (202); the download is a separate password-confirmed request.                                                                                                                                                                                                                                                                                                                                                       |
| Download requires a **stepped-up** session                             | Requires a **password confirmation**. `MfaService.stepUp` verifies a second factor, and an ordinary account may have none — so requiring step-up would refuse most people with an error telling them to do something they cannot do. That is the unsatisfiable-control failure already found once in the staff MFA gate. The password buys the same property (a stolen access token alone is not enough) and every account can satisfy it. Revisit when step-up is universally satisfiable. |
| `backend/workers` hosts the worker                                     | `backend/api`, alongside `AccountDeletionWorker`, `FeedMaintenanceWorker` and the rest. `backend/workers` is still a skeleton, and splitting one worker out ahead of the others would mean two deployables to run an export.                                                                                                                                                                                                                                                                |
| `ExportReaperWorker` deletes expired archives                          | `DataExportWorker.deleteExpiredArchives()`. One lifecycle, one class; two schedulers owning halves of it is how the object delete and the row update come to disagree.                                                                                                                                                                                                                                                                                                                      |
| Exports over 2 GiB are split into parts; no export is refused for size | **Split** into numbered ZIPs past `nexora.users.export.max-part-bytes` (1 GiB), each with its own manifest and its own password-checked download URL (`POST /users/me/export/{id}/download?part=N`, V1047). Still **refused**, with a reason, above `nexora.limits.max-export-archive-bytes` of records (2 GiB) or `nexora.users.export.max-file-bytes` of media originals (50 GiB) — `ExportArchiveBuilder` never truncates.                                                               |
| A failed category completes the export as `PARTIALLY_FULFILLED`        | A failed participant fails the whole export, which stays `IN_PROGRESS` and is retried, with the reason visible on `GET /users/me/data-requests`. Same reasoning as above: no archive is handed over with an unexplained hole in it.                                                                                                                                                                                                                                                         |
| `media/` contains original-quality files                               | **Implemented** as `files/media/<assetId>.<ext>`: the full-size original rendition the pipeline keeps (metadata such as GPS stripped at upload — the uploaded byte stream itself is deleted after processing), streamed from storage into the ZIP, with each part's `manifest.json` mapping asset ids to files and SHA-256s. Videos keep no original and are stated as an omission.                                                                                                         |
| Email notification when the archive is ready                           | Implemented through `DataExportReadyMailer` with a verified primary email and configured mail provider, plus the in-product `DATA_REQUEST_READY` notification and request status. Actual external delivery must be verified against the deployment configuration.                                                                                                                                                                                                                           |
| `analytics_summary.ndjson`                                             | Implemented as a distinct set of registered telemetry category names from the subject’s retained attributable events (necessary and consent-gated categories). The summary does not disclose event rows, counts, timestamps, properties, actor keys, or linkage material.                                                                                                                                                                                                                   |
| `stories`, `shortvideo`, `communities`, `pages`, `events` datasets     | Present through their own `AccountExport` participants. Community exports are subject-scoped, not a copy of the community or its moderation records; see scope below.                                                                                                                                                                                                                                                                                                                       |
| Notifications limited to a 90-day window                               | Exports retained recipient-owned rows and groups. `PartitionRetentionWorker` has a three-month partition horizon (monthly granularity, up to four drops per pass), not an exact per-export 90-day filter; scheduled operation and live-tray block-filter parity remain verification items.                                                                                                                                                                                                  |
| Sessions with "IP addresses truncated"                                 | Full IP is exported on `auth_session` and `security_login_event`. Both are already shown in the product's own sessions screen, and truncating them in the archive would make the dataset useless for the purpose people actually use it for — recognising a sign-in from somewhere they have never been.                                                                                                                                                                                    |

**What the checksums do and do not prove.** `README.txt` says this in the archive itself, and it
belongs here too: the manifest hashes the datasets and the database holds the manifest's hash, so
the chain proves the archive has not been altered since it was built. It proves nothing about
completeness, because the platform computed both ends. `AccountExportCoverage` checks declared columns and pairs erasure and export participants at startup; it
does not prove every personal-data record is covered. This snapshot has 23 export and 24 erasure
participants. Recommendations remains erase-only (derived cache, intentionally omitted).
That structural pairing does not establish that all data-subject scope has been implemented.

**Subject-scoped archive policy.**

- Communities: owned group metadata/settings and aggregate counts, the subject's memberships and
  join requests, sent and received invites, authored announcements, own ban dates, and minimal
  actions performed as a moderator. Other members' records, inviter/invitee and decider identities,
  sent-invite decisions, internal safety-case identifiers, moderation targets/reasons/private notes,
  and shared rules without per-author ownership are omitted.
- Messaging: only messages in the retained membership interval (joined time inclusive, left time
  exclusive), excluding messages hidden by the subject. Rejoining resets the persisted interval;
  earlier intervals cannot be reconstructed. Hidden/inaccessible reply references and forwarded
  source identifiers are withheld; the archive retains a forwarding indicator. Attachments are
  limited to disclosed content and stale unsent records are omitted. If content was edited after
  departure, its historical version is unavailable; current edited body, assets and reply references
  are withheld, as are post-departure mutation times and current reaction counts. A former
  group's current title is withheld; creator attribution is limited to the subject and message count
  and activity derive from the retained visible interval. Sent request decisions and decision times
  are withheld; the recipient retains their own decision.
- Social graph: a sent friend request's unanswered and silently declined states both yield null
  state and decision time. Explicitly notified acceptance and the sender's own cancellation are
  retained; the recipient retains their own decision. The block list remains restricted to blocks
  made by the account, not blocks made against it.

- Admin: identifiers and dates of announcements the account dismissed, role and dates of staff
  invitations the account accepted, and its staff disablement dates and revoked-session count.
  No credential hashes, address hints, internal justifications, staff identity or review details,
  retained staff attribution or records concerning other accounts are disclosed.
- Analytics: one registered category name per distinct retained telemetry category attributable
  to the subject, using the same configured version and retained active-key linkage scope as
  erasure. Anonymous, expired, unlinked and unregistered events are not reconstructed. Raw events,
  properties, context, identifiers, keys, linkage and event counts are excluded.

The community, messaging, graph, admin and analytics participants have synthetic PostgreSQL
cross-account regressions, including membership boundaries, withheld references, silent decisions,
staff record scope, analytics salt-version linkage and removal of expired categories. Archive
worker, download and architecture checks were also exercised on disposable data. No production
migration or provider delivery was performed by those tests. The deployment still needs configured
object storage, key management, mail delivery, scheduled retention and end-to-end archive
generation/download/expiration verification. A checksum, coverage check or synthetic test is not
a blanket data completeness or regulatory compliance claim.

### 6.2 Deletion — the nine-step workflow

Triggered by `DELETE /api/v1/users/me` (`users:account:delete:own`, `IsSelf`,
`StepUpRecent(15m)`) or by a verified staff-assisted request (`admin:data-request:execute`).
Orchestrated by `com.nexora.privacy.domain.AccountDeletionOrchestrator` as a durable saga; each
step is idempotent, individually retryable, and emits a progress event the user can see.

**Step 1 — Request and re-authentication.**
The user re-authenticates (step-up within 15 minutes), confirms by typing their handle, and is
shown a plain-language summary of exactly what will be deleted, what will be retained and why
(audit log, consent records, moderation records under §5, ban signals), and the fact that some
data survives in backups until they age out. An export is offered first, with a one-tap link. A
`privacy_data_request` row is created in state `VERIFIED`, and a deletion token is issued.
Nothing is destroyed yet.

**Step 2 — Immediate deactivation and credential destruction.**
Within the same transaction as the request:
account state → `DELETION_PENDING`; all sessions and refresh-token families revoked; all push
tokens deleted; password hash, TOTP secrets, WebAuthn credentials, and recovery-code hashes
**hard-deleted immediately** (they are not needed for cancellation, which uses the deletion token
sent to the verified contact, and keeping them is pure risk); the account becomes invisible on
every surface via `AccountStateVisible` (step 3 of the visibility algorithm); scheduled posts
cancelled; in-flight notifications for the account dropped. From the outside, the account is
already gone.

**Step 3 — Grace period (30 days) with a cancellation window.**
A `DELETION_PENDING` account can be restored by the user for 30 days using the deletion token sent
to their verified email or phone, plus a fresh identity check. Cancellation restores state to
`ACTIVE` and requires setting a new password or registering a new passkey (because credentials were
destroyed in step 2). The user is emailed at request time, at day 23, and at day 29. Handle and
contact points are **reserved but unusable** during the grace period: nobody else can register
them, and the account cannot be found. If a legal hold exists, the grace period does not start
until the hold lifts, and the user is told.

**Step 4 — Point of no return.**
At grace expiry the orchestrator re-checks for legal holds and open severity-5 investigations,
takes a final consistency snapshot of what will be removed, writes a **tombstone** row
(`identity_user_tombstone`: `userId`, `deletionRequestId`, `deletedAt`, `handleHash`,
`contactHashes`, `registrationClusterId`, `banSignalFlags`, `retentionExceptions[]`), and flips the
request to `IN_PROGRESS`. The tombstone contains no plaintext PII and is the only structural link
from the old identity to the pseudonymised records that survive. Beyond this point the deletion is
**irreversible** and the user is told that in every prior message.

**Step 5 — Content and profile hard-delete.**
Hard-delete, in dependency order, inside batched transactions with a bounded batch size so that no
single transaction is long-running: profile row, privacy settings and their change history, contact
points and their lookup hashes, birth date, handle (released for re-registration after a 30-day
cooling period to prevent immediate impersonation), posts, comments, stories, short videos, drafts,
scheduled items, community posts authored by the user, event descriptions they authored, and every
search-index entry referencing them. Message rows authored by the user are removed from the user's
own view and their body is replaced with a `SENDER_DELETED` marker in the recipients' view — the
recipient keeps their own conversation history, which is theirs. **We state this limitation
plainly in the deletion UI: "Messages you sent to other people stay in their inbox."** Content
under legal hold is skipped and recorded in `retentionExceptions`.

**Step 6 — Graph, engagement, and derived-data purge.**
Delete follows, friendships, close-friend lists, mutes, restricts, community memberships, page
roles, event RSVPs, reactions, bookmarks, story views, watch progress, notification rows, session
records, login events, device metadata, push-token history, analytics event rows for the actor key,
crash diagnostics, ranking features, and recommendation caches. Purge Redis keys under
`nexora:v1:*:{userId}:*` and evict feed and relationship caches for every account that had an edge
to the deleted user (the tombstone's pre-deletion edge list drives this fan-out). **Blocks placed
by other users against this account are converted to pseudonymous cluster signals and retained
180 days**, so a re-registration does not immediately reach someone who blocked them.

**Step 7 — Media purge and CDN invalidation.**
Delete every S3 object under the user's prefixes in `nexora-uploads` and `nexora-media`, including
all derived variants and thumbnails, using versioned deletes so no version lingers. Issue a
CloudFront invalidation for the affected paths. Verify by listing the prefixes and asserting zero
objects; a non-empty listing fails the step and retries rather than reporting success. Perceptual
hashes of content that was removed for a severity-5 policy violation are retained as bare hashes
with the user reference stripped, so known-bad material can still be blocked on re-upload by anyone
— this is recorded as a retention exception.

**Step 8 — Pseudonymisation of records under retention or legal obligation.**
For every record that must survive — moderation cases, decisions, evidence references, appeals,
reports filed, strike history, ban signals, consent records, data-request records, and the
immutable audit log — replace the user reference with the tombstone pseudonym
(`pseudonymId = HMAC-SHA256(userId, pseudonymisationKey)`, where the key lives in Secrets Manager
and is never exported). Strip free-text fields of direct identifiers using the same redaction
pipeline used for logs. Result: T&S can still answer "was this cluster previously banned" and an
investigator can still follow an audit trail, but nobody can walk backwards from a surviving record
to a name, email, or phone number. **The audit log itself is never rewritten** — its
`targetUserId` column is mapped through the tombstone at read time, so the append-only guarantee
(`THREAT_MODEL.md` T-23) is preserved.

**Step 9 — Verification, backup accounting, and completion.**
Run `DeletionVerificationWorker`, which re-queries every table and prefix in the deletion manifest
and asserts zero live rows and zero objects, cross-checks that every retained record carries a
pseudonym and appears in `retentionExceptions`, and confirms the search index, recommendation
store, and caches are clean. Record the backup horizon: the date on which the last backup
containing this user's data expires (request date + 35 days, §8), and register the deletion in
`privacy_deletion_replay` so that **if a restore happens before that horizon, the deletion is
replayed automatically** against the restored data before the restore is put into service. Mark the
request `COMPLETED`, write a completion audit event with the manifest hash, and email the user a
confirmation that states what was deleted, what was retained and why, and the backup horizon date.
Operational logs older than the request are not individually scrubbed; they contain only a UUID
actor reference and age out within 90 days, and the confirmation says so.

**Timing summary**

| Phase               | Duration                                                                  |
| ------------------- | ------------------------------------------------------------------------- |
| Request → invisible | Immediate (single transaction)                                            |
| Grace period        | 30 days (pausable by legal hold)                                          |
| Steps 5–8 execution | Target < 24 h after grace expiry; hard commitment 30 days                 |
| Step 9 verification | Within 24 h of step 8                                                     |
| Backups aged out    | 35 days after the request                                                 |
| Total worst case    | 30 (grace) + 30 (execution) days, with backups clear by request + 35 days |

### 6.3 Correction (rectification)

| Data                                                              | Path                                                                                                                                                                                                                        | Notes                                                                                                                 |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Display name, bio, links, pronouns, location text, avatar, banner | Self-service, immediately                                                                                                                                                                                                   | `users:profile:write:own`                                                                                             |
| Handle                                                            | Self-service, max 2 changes per 60 days                                                                                                                                                                                     | Old handle reserved 30 days to prevent impersonation; handle history retained 2 years and visible to case-bound staff |
| Email, phone                                                      | Self-service with verification of the new value, 24-hour cooling period, dual-channel notification                                                                                                                          | `users:contact:change:own`                                                                                            |
| Privacy settings, notification preferences, locale                | Self-service, immediately                                                                                                                                                                                                   |                                                                                                                       |
| Content                                                           | Edit within the window (posts 24 h, comments 15 min), or delete and repost                                                                                                                                                  | Edited posts show an "edited" marker with the edit time; edit history is retained for case-bound review for 90 days   |
| Birth date                                                        | **Not self-service.** Write-once at signup. Correction requires a support case with evidence, executed via `admin:user:dob:correct`, audited, and a change into a minor age band immediately applies the minor policy (§10) | Prevents age-gate bypass (`THREAT_MODEL.md` T-35)                                                                     |
| Derived data the user disputes (e.g. an inferred interest)        | `POST /api/v1/users/me/data/corrections` opens a request; the outcome is either correction of the source signal or deletion of the derived value. We do not offer to hand-edit a model output, and we say so                | Response within 30 days                                                                                               |
| Moderation decision the user disputes                             | Not a correction request — this is an **appeal** (`MODERATION_SYSTEM.md`). Routing a decision dispute through the correction path is refused with a pointer to the appeal flow                                              |                                                                                                                       |

Corrections propagate through `ProfileUpdated` / `PrivacySettingsChanged` events to the search
index, caches, and recommendation store within 60 seconds.

### 6.4 Restriction and objection

| Request                                          | Mechanism                                                               | Effect                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restrict processing pending a dispute            | `POST /api/v1/users/me/data/restrictions`                               | Account moves to `RESTRICTED_PROCESSING`: content stays visible to its existing audience but is frozen (no ranking use, no recommendation candidacy, excluded from analytics ingestion and from all model/feature computation). The user keeps read access. A flag on `identity_user` is checked by `RankingFeatureGate` and `EventIngestService` |
| Object to personalised ranking                   | Self-service toggle `privacy.data.personalised_recommendations = false` | Non-personalised feed (recency + audience + community), no affinity features computed. No degraded-experience nagging                                                                                                                                                                                                                             |
| Object to analytics telemetry                    | Self-service toggle `privacy.data.analytics_telemetry = false`          | Product-analytics events dropped at the client and rejected server-side. Security, abuse-prevention, and integrity logging continues, and the UI says exactly that                                                                                                                                                                                |
| Withdraw consent (where consent is the basis)    | Self-service in the same surface where it was given                     | Processing stops going forward. Data already collected under the consent is deleted for analytics categories within 30 days; the consent record itself is retained (§5) to evidence the original basis                                                                                                                                            |
| Deactivation (a lighter alternative to deletion) | `POST /api/v1/users/me/deactivate`                                      | Account hidden everywhere (`AccountStateVisible` → not found), content hidden, notifications stopped, sessions revoked. Fully reversible by logging in. No data is deleted. Offered prominently in the deletion flow because many people want this, not deletion                                                                                  |
| Opt out of search-engine indexing                | `privacy.search_engine_indexing = false` (the default)                  | Per §2.3 #23. We cannot retract what a crawler already cached, and the setting's help text says so and links to the major engines' removal tools                                                                                                                                                                                                  |

---

## 7. Retention policy

Retention is enforced by scheduled jobs, not by hope. Each row names the job that enforces it;
`RetentionPolicyCoverageTest` asserts that every table in the data inventory is claimed by exactly
one retention rule, and fails the build when a new table appears without one.

| Data class                                                                     | Retention                                                                                                                          | Enforced by                                                                                           | Deletion mode                                                                                           |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Active account data                                                            | Life of account                                                                                                                    | —                                                                                                     | Per §6.2 on deletion                                                                                    |
| Deactivated accounts                                                           | Indefinite while deactivated; the user is emailed at 12 and 24 months with a reminder that the account exists and how to delete it | `DormantAccountNoticeWorker`                                                                          | Never auto-deleted. We do not delete a person's account because they went quiet                         |
| `DELETION_PENDING` accounts                                                    | 30 days, then the deletion saga proceeds                                                                                           | `AccountDeletionOrchestrator`                                                                         | Hard delete                                                                                             |
| Unverified accounts (no verified contact, no content)                          | 30 days                                                                                                                            | `UnverifiedAccountReaper`                                                                             | Hard delete, one warning email at day 23                                                                |
| Stories                                                                        | 24 h visible + 7 days in the author's archive                                                                                      | `StoryExpiryWorker`                                                                                   | Hard delete of the row and media                                                                        |
| Orphaned uploads (ticket issued, never attached)                               | 24 h                                                                                                                               | `OrphanUploadReaperWorker`                                                                            | S3 delete                                                                                               |
| Message bodies                                                                 | Life of the conversation; deleted when every participant deletes the conversation, or per user deletion                            | `ConversationReaperWorker`                                                                            | Hard delete                                                                                             |
| Draft content                                                                  | 90 days after last edit                                                                                                            | `DraftReaperWorker`                                                                                   | Hard delete                                                                                             |
| Notifications                                                                  | 90 days                                                                                                                            | `NotificationReaperWorker`                                                                            | Hard delete                                                                                             |
| Sessions                                                                       | Life of session; row retained 90 days after revocation for takeover investigation                                                  | `SessionReaperWorker`                                                                                 | Hard delete                                                                                             |
| IP addresses in security events                                                | 90 days full, then truncated to /24 (IPv4) or /48 (IPv6) and retained 90 more days                                                 | `IpTruncationWorker`                                                                                  | In-place truncation, then delete                                                                        |
| Login and security events                                                      | 180 days (90 full + 90 truncated)                                                                                                  | `SecurityEventReaperWorker`                                                                           | Hard delete                                                                                             |
| Abuse-prevention signals (clusters, fingerprints, evasion signals)             | 180 days from last observation                                                                                                     | `SecuritySignalReaperWorker`                                                                          | Hard delete                                                                                             |
| Rate-limit counters                                                            | Hours (TTL on the Redis key)                                                                                                       | Redis TTL                                                                                             | Expiry                                                                                                  |
| Ban-evasion signals (hashed)                                                   | Indefinite, pseudonymous, no link to a live account                                                                                | Reviewed annually by T&S + Privacy for continued necessity                                            | Reviewed, not auto-deleted. The annual review is a required artefact                                    |
| Perceptual hashes of severity-5 removed content                                | Indefinite, bare hash, no user link                                                                                                | Annual review                                                                                         | Reviewed, not auto-deleted                                                                              |
| Moderation reports                                                             | 3 years from case closure                                                                                                          | `ModerationRetentionWorker`                                                                           | Hard delete of the report row; the case decision summary survives per its own rule                      |
| Moderation cases and decisions                                                 | 5 years from decision                                                                                                              | `ModerationRetentionWorker`                                                                           | Hard delete, except child-safety and law-enforcement referrals                                          |
| Child-safety and law-enforcement-referral records                              | 7 years, or as directed by the receiving authority                                                                                 | Manual review with Legal; never auto-deleted                                                          | Documented per matter                                                                                   |
| Case evidence snapshots (non-severity-5)                                       | 90 days after case closure, or 30 days after the appeal window closes, whichever is later                                          | `EvidenceReaperWorker`                                                                                | Hard delete                                                                                             |
| Appeals                                                                        | 5 years                                                                                                                            | `ModerationRetentionWorker`                                                                           | Hard delete                                                                                             |
| Strikes                                                                        | Decayed per `MODERATION_SYSTEM.md` §8; row retained 3 years after expiry for pattern analysis                                      | `StrikeDecayWorker` + `ModerationRetentionWorker`                                                     | Hard delete                                                                                             |
| Audit log — product/moderation actions                                         | 3 years                                                                                                                            | `AuditRetentionWorker` (deletes only past the retention horizon, and only after archive confirmation) | Hard delete from PostgreSQL; the sealed S3 Object Lock archive holds 400 days independently             |
| Audit log — role, staff, break-glass, legal-hold, secret, data-request actions | 7 years                                                                                                                            | Same                                                                                                  | Same                                                                                                    |
| Audit archive (S3 Object Lock, compliance mode)                                | 400 days                                                                                                                           | Object Lock expiry                                                                                    | Cannot be deleted early **by anyone**, including `SUPER_ADMIN` and the account root — that is the point |
| Consent records                                                                | 5 years after withdrawal                                                                                                           | `ConsentRetentionWorker`                                                                              | Hard delete                                                                                             |
| Data-request records                                                           | 3 years from completion                                                                                                            | `DataRequestRetentionWorker`                                                                          | Hard delete                                                                                             |
| Export archives                                                                | 7 days from generation                                                                                                             | `ExportReaperWorker`                                                                                  | S3 delete                                                                                               |
| Analytics events (row level)                                                   | 13 months, partition-dropped monthly                                                                                               | `AnalyticsPartitionWorker`                                                                            | `DROP PARTITION`                                                                                        |
| Analytics aggregates                                                           | Indefinite (no individual-level data, minimum bucket 25)                                                                           | —                                                                                                     | Not deleted                                                                                             |
| Crash / performance diagnostics                                                | 90 days                                                                                                                            | Observability retention config                                                                        | Automatic expiry                                                                                        |
| Operational request logs                                                       | 30 days hot, 90 days total                                                                                                         | CloudWatch retention + S3 lifecycle                                                                   | Automatic expiry                                                                                        |
| Edge / CDN access logs                                                         | 90 days                                                                                                                            | S3 lifecycle                                                                                          | Automatic expiry                                                                                        |
| Database backups (automated + PITR)                                            | 35 days                                                                                                                            | RDS retention setting                                                                                 | Automatic expiry; deletion replay per §6.2 step 9                                                       |
| Monthly snapshot copies (disaster recovery)                                    | 12 months                                                                                                                          | Lifecycle policy on the snapshot copy                                                                 | Automatic expiry; a restore from one triggers deletion replay                                           |
| Terraform state history                                                        | 90 versions                                                                                                                        | S3 versioning lifecycle                                                                               | Automatic                                                                                               |
| Legal-hold set                                                                 | Until the hold lifts, then the underlying rule resumes                                                                             | `admin:legal-hold:write` + quarterly review with Legal                                                | Documented per matter                                                                                   |

<a id="backups"></a>

### 7.1 The honest position on backups

Backups are not selectively editable, and we will not pretend otherwise:

1. Deleted data persists in encrypted backups until they age out — **35 days** for automated
   backups and PITR, up to **12 months** for monthly disaster-recovery snapshot copies.
2. Backups are encrypted with a KMS CMK, are never mounted for browsing, and are accessible only
   through a restore into an isolated account, which requires break-glass and is audited.
3. Every restore runs `DeletionReplayWorker` **before** the restored data is put into service: it
   replays every completed deletion recorded in `privacy_deletion_replay` whose request date
   precedes the restore point. A restore that skips this step is a SEV2 incident.
4. The deletion confirmation email states the backup horizon date explicitly.
5. Where a market's regulator requires a shorter effective horizon, that is a legal question on the
   review list, not something this document resolves.

---

## 8. Consent and telemetry

### 8.1 Pre-consent vs post-consent

The distinction is **purpose**, not convenience. Two buckets, and we do not blur them:

| Bucket                                                                          | What runs before any consent decision                                                                                                                                                                                                                                                                                                                                                                                                   | Why                                                                                                                                              |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Strictly necessary** (always, no consent gate)                                | Session cookie / token handling; CSRF token; the request log (`requestId`, route, status, latency, truncated IP, user agent); authentication and MFA events; rate-limit counters; abuse and fraud signals (registration clustering, block-evasion fingerprints, duplicate-content fingerprints); security events; crash reports **without** custom user properties; the user's own locale and theme preference; feature-flag evaluation | Without these the service cannot run safely or at all. They are the minimum, they are documented here, and the list does not grow by convenience |
| **Consent-gated** (nothing fires until a decision, in consent-required regions) | Product-analytics events (screen views, feature usage, funnels, engagement timings); performance timings tied to an actor key; personalisation feature computation; any third-party analytics or attribution SDK (of which we currently ship **none**); marketing or lifecycle email beyond transactional                                                                                                                               | These serve our improvement and growth, not the user's immediate request                                                                         |

Implementation:

- `packages/analytics-events` refuses to enqueue any consent-gated event until
  `ConsentState` resolves to `GRANTED`. Events are **dropped, not buffered** — a buffered event
  that fires on later consent would be retroactive collection.
- Server-side, `com.nexora.analytics.domain.EventIngestService#accept` re-checks consent from
  `privacy_consent_record` and drops non-compliant events. The client is never trusted to have
  honoured the gate.
- The consent prompt has a **reject option with equal prominence** to accept, no pre-ticked boxes,
  no dark patterns, and no "we use cookies, OK?" single button. Rejection is remembered and is not
  re-prompted for 6 months unless the consent version changes.
- `privacy_consent_record` stores: `userId | deviceId`, `consentVersion`, `purpose`, `decision`,
  `mechanism` (`BANNER`, `SETTINGS`, `SIGNUP_FLOW`), `region`, `decidedAt`, `expiresAt`,
  `requestId`. Withdrawal writes a new record; records are never overwritten.
- Consent is captured **per purpose**, not as one blanket switch: analytics, personalisation, and
  (future) advertising are separate decisions.
- Pre-login/pre-signup telemetry uses a device-scoped pseudonymous key and, in consent-required
  regions, collects nothing beyond strictly-necessary until a decision is made.
- No telemetry is ever collected from an account whose `ageBand` is `MINOR_UNDER_13` beyond
  strictly-necessary, and no personalisation features are computed for `MINOR_13_17` (§10).

### 8.2 Regional differences (engineering behaviour, not legal advice)

`com.nexora.privacy.domain.RegionalPolicyResolver` resolves a `PrivacyRegion`. When the region is
ambiguous or unresolvable it returns the **strictest** applicable profile — not `ROW`, which is a real
profile with a permissive default, because the most likely cause of a failed resolution is the database
being unwell and "collection widens while the system is degraded" is the wrong way to fail.

The design calls for three sources, in order: the account's declared country, the billing/payout country
when present, then a coarse IP-derived country. **Only the first is implemented**, and the other two are
absent rather than approximated:

| Source                 | State                                                                                                                                                                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Declared region        | **Live.** `identity_user.region`, chosen at signup, validated against the four profiles, `NOT NULL DEFAULT 'ROW'`                                                                                                                                                      |
| Billing/payout country | Absent. There is no payments or payouts system, so there is no such country to read. It becomes available when monetisation does                                                                                                                                       |
| Coarse IP country      | Absent, and deliberately not guessed. There is no geo-IP database and `RequestContext` carries no client IP by design. An IP-derived country is wrong for anyone on a VPN or carrier NAT, and being wrong _towards the permissive profile_ is the failure that matters |

The implemented behaviour is therefore strictly narrower than the design and never broader, which is why
it is safe to ship incomplete. Tracked in `TODO.md`.

**The Global Privacy Control signal is read.** `GlobalPrivacyControlSignal` inspects `Sec-GPC` on every
authenticated request and appends a `WITHDRAWN` record for `ANALYTICS` and `PERSONALISATION` with mechanism
`GPC_SIGNAL`. Three details of the implementation are wider or narrower than the `US_STATE` row below, and each is
deliberate:

- **Wider on region.** The gate is the consent `Basis` being `OPT_OUT` for the purpose, not the region being
  `US_STATE`. `ROW` carries the identical basis and its own profile promises "a prominent opt-out in settings", so
  keying on the region name would discard an explicit opt-out for no reason but where the person lives. `OPT_IN`
  regions are skipped because a withdrawal there is already the standing state. Deriving from the basis also means
  a new opt-out region is covered the day it is added rather than excluded by a list nobody extends.
- **Narrower on storage.** It appends to the consent ledger and does **not** write the person's stored privacy
  settings. `ConsentRule` treats a ledger refusal as decisive, so collection stops either way — and a settings
  write would persist after the header stopped arriving, silently opting somebody out on a new browser with no
  record of why. The row below says "persists it", which is true of the effect and not of the settings row.
- **No re-grant.** The absence of the header is not a statement: a browser that never sent it, a client that does
  not implement it, and a person who switched it off are indistinguishable. Undoing a GPC withdrawal is done from
  the settings screen and is recorded with mechanism `SETTINGS`.

Still absent: anonymous callers are not covered. The signal is recorded per account, and a `device_id_hash`-scoped
record would need the device-scoped consent path that nothing writes yet.

| Region profile                                                  | Telemetry default                                                                                                                                                                                      | Personalisation default                                                             | Notable engineering differences                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EU_UK` (EU/EEA + UK — GDPR / UK GDPR)                          | Opt-in. Nothing consent-gated fires until granted                                                                                                                                                      | Opt-in for profiling-based ranking; non-personalised feed is the default experience | Explicit reject-equal-prominence prompt; per-purpose consent; data-subject request tooling surfaced in-product; records of processing maintained outside this document by Legal; transfer mechanism for US-hosted processing **requires legal review**; automated-decision transparency copy required for any automated enforcement — our enforcement always has a human decider or an explicit appeal to a human, and the copy must say which |
| `IN` (India — DPDP Act 2023)                                    | Opt-in, with notice presented in English plus the languages required by counsel                                                                                                                        | Opt-in                                                                              | Consent notice must be itemised per purpose; verifiable-parental-consent expectations for minors are **stricter than our current age-assurance capability**, which is on the legal review list as a launch blocker for under-18 accounts; consent-withdrawal path must be as easy as granting (it is: the same settings screen); grievance-officer contact surface required — a placeholder route exists and the content is owned by Legal     |
| `US_STATE` (CA, CO, CT, VA, TX, and others as they take effect) | Opt-out permitted for most product analytics; **sale/share is not applicable — Nexora does not sell or share personal data with third parties for their own purposes, and no such integration exists** | Opt-out                                                                             | Global Privacy Control signal honoured: `Sec-GPC: 1` sets `privacy.data.analytics_telemetry = false` and `privacy.data.personalised_recommendations = false` for the session and, for authenticated users, persists it; "Do not sell or share my information" link present and truthful about there being nothing to opt out of; sensitive-data categories (precise geolocation, which we do not collect) confirmed absent                     |
| `ROW` (rest of world)                                           | Legitimate-interest default with a prominent opt-out in settings and a first-run notice                                                                                                                | Opt-out                                                                             | Strictest-of profile applied where a market's requirements are unclear until counsel advises                                                                                                                                                                                                                                                                                                                                                   |

Cross-cutting engineering rules regardless of region:

1. The same **enforcement code path** is used everywhere; only the defaults differ. There is no
   region-specific privacy logic that could drift.
2. `RegionalPolicyResolverTest` asserts the strictest-of fallback and that no region gets a weaker
   default than `ROW`.
3. Region is never used to weaken a user's explicit choice. An explicit setting always wins over a
   regional default.
4. Data residency: all primary data currently resides in `ap-south-1` with backups in a second
   region. Per-market residency requirements are on the review list; we do not claim residency we
   do not have.

<a id="legal-review"></a>

### 8.3 Legal review required — explicit list

This document is engineering design. The following require review and sign-off by qualified
counsel per market **before** the relevant launch, and are tracked as blocking items:

| #   | Item                                                                                                                                     | Markets                                        | Blocking for                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------- |
| 1   | Lawful basis for every row of the data inventory (§5), especially the "legitimate interest" candidates, with a documented balancing test | EU/UK, IN                                      | Public launch in those markets                                            |
| 2   | Retention justification for each period in §7, and whether 5/7-year moderation retention is defensible                                   | All                                            | Public launch                                                             |
| 3   | Privacy notice text, layered notice design, and per-purpose consent copy                                                                 | All                                            | Any collection of consent-gated telemetry                                 |
| 4   | Cross-border transfer mechanism for processing outside the region of collection (SCCs, adequacy, DPDP transfer rules)                    | EU/UK, IN                                      | Any non-local processing                                                  |
| 5   | Processor inventory and DPAs for every subprocessor (AWS, email, SMS, push, error tracking, machine translation §5.1)                    | All                                            | Public launch                                                             |
| 6   | Children's data: whether our age-assurance approach (§10) is sufficient, and what verifiable parental consent must look like             | IN (DPDP), EU/UK, US (COPPA)                   | Allowing under-18 accounts in those markets                               |
| 7   | Whether any enforcement action constitutes automated decision-making requiring specific disclosure and human review rights               | EU/UK                                          | Launch of automated enforcement (currently none — `MODERATION_SYSTEM.md`) |
| 8   | Breach-notification thresholds, clocks, and templates per market                                                                         | All                                            | Public launch                                                             |
| 9   | Data-residency obligations and whether `ap-south-1`-primary hosting satisfies each market                                                | IN, EU/UK                                      | Launch per market                                                         |
| 10  | Transparency-report content and any statutory reporting obligation                                                                       | EU (DSA), IN, UK (OSA)                         | First report publication                                                  |
| 11  | Law-enforcement request handling: process, thresholds, user notification, emergency-disclosure standard                                  | All                                            | Public launch                                                             |
| 12  | Whether the "messages you sent stay in the recipient's inbox" position (§6.2 step 5) satisfies erasure obligations                       | EU/UK, IN                                      | Public launch                                                             |
| 13  | Backup horizon (§7.1) acceptability as the effective erasure completion date                                                             | EU/UK, IN                                      | Public launch                                                             |
| 14  | Grievance-officer / DPO appointment, contact surfaces, and response SLAs                                                                 | IN (grievance officer), EU/UK (DPO assessment) | Launch per market                                                         |
| 15  | Whether retaining pseudonymous ban-evasion signals indefinitely (§5, §7) is proportionate                                                | All                                            | Public launch                                                             |
| 16  | Terms of service and acceptable-use policy alignment with the enforcement ladder                                                         | All                                            | Public launch                                                             |
| 17  | Accessibility and language obligations for privacy surfaces                                                                              | IN, EU                                         | Launch per market                                                         |
| 18  | Employee/staff data handling for the audit log (staff actions are personal data about staff)                                             | All                                            | Staff plane in production                                                 |

Nothing in this document should be read as counsel's conclusion on any of the above.

---

<a id="messaging"></a>

## 9. Messaging — transport encryption only, no end-to-end encryption

### 9.1 The plain statement

**Nexora does not implement end-to-end encryption. Direct messages are encrypted in transit and at
rest, and Nexora can technically read them.** This is canonical decision §10.3 and it is not
negotiable by a product or marketing decision.

What that means concretely:

| Property                                   | Status today                                                                                                                                                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client ↔ edge                             | TLS 1.2 minimum, TLS 1.3 preferred, HSTS with preload                                                                                                                                                                |
| Edge ↔ origin                             | TLS, origin restricted to the CloudFront prefix list plus a rotating shared secret header                                                                                                                            |
| Message content at rest                    | AES-256 via a KMS CMK at the storage layer (RDS encryption). **Not** encrypted with a per-conversation or per-user key                                                                                               |
| Who can technically read a message         | Anyone with database access: the application, a DBA with break-glass, an attacker who achieves database access, or a party with lawful compulsion over us                                                            |
| Who can read a message through the product | Only conversation participants (`IsConversationMember`) and, under the narrow conditions in `MODERATION_SYSTEM.md#moderator-access`, a case-assigned reviewer after a participant reports that specific conversation |
| Metadata                                   | Participants, timestamps, read state, and attachment references are stored in plaintext and are queryable                                                                                                            |
| Backups                                    | Message content is in backups for 35 days (§7.1)                                                                                                                                                                     |

### 9.2 Rules that keep us honest

1. **No UI copy, marketing string, help article, app-store description, changelog entry, tooltip,
   empty state, or push notification may imply end-to-end encryption.** Specifically banned
   strings, in any language: "end-to-end encrypted", "E2EE", "only you and X can read this", "we
   can't read your messages", "zero knowledge", "private and encrypted" used together in a way that
   implies E2EE, and lock-icon-plus-"encrypted" affordances on the conversation surface.
2. Enforcement is mechanical, not cultural: `scripts/verify.sh` runs a forbidden-phrase check over
   `packages/design-tokens`, every locale file under `apps/*/messages/**`, `apps/mobile/lib/l10n/**`,
   and the app-store metadata directory. A match fails CI. The rule and its rationale live next to
   the check so nobody deletes it as noise.
3. What we **do** say, verbatim approved copy: _"Messages are encrypted while they travel to and
   from Nexora and are stored encrypted on our servers. Nexora is not end-to-end encrypted."_ This
   sits in the conversation info screen and in the privacy centre.
4. A lock icon is permitted only next to that exact wording, or not at all. Current decision: not
   at all, because a lock icon reliably reads as E2EE regardless of adjacent text.
5. Any pull request that adds a claim about message confidentiality requires review by both the
   Privacy Engineer and the Cybersecurity Architect (`CODEOWNERS` covers the locale directories).

### 9.3 What we do instead (and its limits)

| Control                                                                                                                                                                                  | Limit                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Only participants can read a conversation through the API (`IsConversationMember`), including on the WebSocket transport                                                                 | Does not protect against database-level access                            |
| Staff access requires a participant report on that specific conversation, a case assignment, an evidence window, step-up re-auth, a justification, and produces an immutable audit event | Does not protect against a party who compels us or breaches the datastore |
| Message bodies are excluded from logs, analytics, error payloads, and push previews by default (`privacy.notification_preview`)                                                          | Reduces incidental exposure; not confidentiality                          |
| Attachments use the same signed-URL model as other private media, with 5-minute TTLs                                                                                                     | Recipients can still save anything they can see                           |
| Retention: bodies are deleted when all participants delete the conversation; no long-tail archive                                                                                        | Backups keep them 35 days                                                 |
| Blocking severs the conversation (§4.1)                                                                                                                                                  | Historical messages remain with the recipient                             |

**The staff read, as built.** `GET /api/v1/moderation/cases/{caseId}/messages` is the only route that returns message
content to staff (`MODERATION_SYSTEM.md` §11.6). It needs `moderation:message:read:case` (never `SUPER_ADMIN`), a
justification and a 15-minute step-up; it serves only a case opened from a participant's report of a message, only to
the reviewer holding that case with a live lock; and it returns the reported message plus at most five configured
neighbours (`nexora.moderation.message-context-window`), never anything sent after the report. Other participants
are unnamed labels — in a one-to-one conversation the other participant is the reporter — attachments are not
returned, unsent messages have no body, and every read is audited with the conversation, the message id range, the
count and the reason. The content lookup (`GET /moderation/content/…`) refuses messages outright.

### 9.4 What adding E2EE would actually require

This is a full product programme, not a feature. If it is ever prioritised, the following are the
minimum requirements, each of which forces a real trade-off:

| Area                              | Requirement                                                                                                                                                                                                                                                                                                                          | Trade-off to accept explicitly                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol                          | Adopt the **Signal protocol** (X3DH for key agreement, Double Ratchet for message keys) via `libsignal`, not a bespoke design. For groups, MLS (RFC 9420) is the better long-term answer and should be evaluated first for group semantics                                                                                           | Two protocol stacks if 1:1 and group diverge; `libsignal` bindings needed for Dart/Flutter and for the web (WASM)                                                                     |
| Identity and trust                | Per-device identity keys, published prekey bundles, a key-transparency log (CT-style, append-only, auditable) so a server-side key substitution is detectable, plus user-visible safety numbers and a change warning                                                                                                                 | Users must be taught to verify, or key substitution by a compromised server is undetectable in practice. Without key transparency, E2EE against the operator is theatre               |
| Key management                    | Client-generated identity keys in secure hardware (Keychain / StrongBox) where available; server stores only public prekeys; server never sees a private key at any point, including during account recovery                                                                                                                         | Losing all devices means losing message history unless backups exist (next row)                                                                                                       |
| Multi-device                      | Sender-key fan-out per device, or a device-linking scheme with per-device sessions; a new device gets no history unless explicitly transferred from an existing device                                                                                                                                                               | Web support becomes hard: an ephemeral browser session is a poor key holder. Either a linked-device model (QR pairing) or no web messaging                                            |
| Backup and recovery               | Client-side-encrypted backups with a user-held key or a high-entropy recovery code, escrowed only in a hardware-security-module-backed service with rate-limited, user-verifiable access                                                                                                                                             | A forgotten recovery code means permanent loss. Any server-recoverable backup weakens the guarantee, and we would have to say so                                                      |
| Moderation                        | Content-based proactive detection becomes impossible for message content. Reports must carry client-attested plaintext of the reported window, with the honest caveat that a report's contents are attested by one participant's device and can be fabricated. Franking/message-attribution schemes reduce but do not eliminate this | We lose the ability to verify a reported DM independently. Child-safety and harassment enforcement in DMs gets materially harder, and we must decide, in writing, that we accept that |
| Search                            | No server-side message search. Client-side indexes only                                                                                                                                                                                                                                                                              | Search quality drops; index size on device grows                                                                                                                                      |
| Product features lost or reworked | Server-side link unfurling (must move client-side, which leaks the click to the target site from the user's IP), server-side spam filtering on message content, scheduled/delayed send, web-without-a-phone, message translation, accessibility transcription of voice notes                                                         | Each is a separate product decision                                                                                                                                                   |
| Migration                         | Existing plaintext history cannot be retroactively protected. A cutover date, a clear in-product explanation of "messages before this date are not end-to-end encrypted", and a decision about whether to delete or retain pre-cutover history                                                                                       | Users will assume old messages are covered unless we are loud about it                                                                                                                |
| Compliance                        | Some markets impose traceability or lawful-access expectations that conflict with E2EE. This is a legal and market-availability decision, not an engineering one                                                                                                                                                                     | Possible non-availability in a market                                                                                                                                                 |
| Verification                      | An independent cryptographic review and a public specification before any claim is made                                                                                                                                                                                                                                              | Cost and lead time                                                                                                                                                                    |

Until every row above is delivered and independently reviewed, the answer to "is Nexora
end-to-end encrypted?" is **no**, and that is what the product says.

---

## 10. Minors and age assurance

### 10.1 What we do

| Control                                           | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Age collection                                    | Birth date is required at signup, entered as a date (not "are you over 18?"), and is **write-once** (§6.3). Correction requires a support case with evidence (`admin:user:dob:correct`), and any change is audited                                                                                                                                                                                                                                                                                                                                                                                                            |
| Derived age band                                  | `MINOR_UNDER_13`, `MINOR_13_17`, `ADULT_18_PLUS`, computed at read time from the birth date so a birthday takes effect automatically. Only the band is passed around the system; the exact date stays in `identity`                                                                                                                                                                                                                                                                                                                                                                                                           |
| Under-13                                          | **Not permitted to hold an account.** Signup is refused at the age gate with a clear message and no retry-with-a-different-date loop within the session (the attempted date is remembered for the device for 24 hours to blunt the obvious bypass). An existing account found to be under 13 is suspended pending guardian contact and then deleted, with the review handled by T&S under a dedicated case type                                                                                                                                                                                                               |
| 13–17 protective defaults, not the adult defaults | `privacy.profile.visibility = FRIENDS`; `privacy.posts.default_audience = FRIENDS`; `privacy.stories.default_audience = FRIENDS`; `privacy.messages.who_can_message = FRIENDS`; `privacy.friend.who_can_send_request = FRIENDS_OF_FRIENDS`; `privacy.tags.who_can_tag = FRIENDS` with `review_required = true`; `privacy.search_engine_indexing = false` and **not user-changeable**; `privacy.profile.suggest_to_others = false` toward adults who share no mutual connection; `privacy.email_discoverability` and `privacy.phone_discoverability` forced to `NO_ONE`; `privacy.activity.online_status.visibility = FRIENDS` |
| 13–17 interaction limits                          | Adults with no mutual connection cannot initiate a conversation with a minor account; the attempt returns `404 USER_NOT_FOUND`. Minor accounts do not appear in adult recommendation surfaces. Minor accounts cannot be added to a group by a non-connected adult                                                                                                                                                                                                                                                                                                                                                             |
| 13–17 data limits                                 | No personalisation features computed (`privacy.data.personalised_recommendations` forced `false`); product analytics limited to strictly-necessary plus the reliability and setup subset in `EVENT_SCHEMA.md` §4.1 (enforced per event at ingest); no advertising system exists, and when one does it must exclude minor accounts by construction                                                                                                                                                                                                                                                                             |
| Content gating                                    | `AGE_RESTRICTED` safety labels deny minors (step 7 of the visibility algorithm) rather than showing an interstitial. Age-restricted communities and events are not discoverable by minor accounts                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Moderation prioritisation                         | Any report where the subject or reporter is a minor account raises the triage score (`MODERATION_SYSTEM.md` §4) and routes to a queue with a shorter SLA. Adult-to-minor contact patterns are a standing detection signal                                                                                                                                                                                                                                                                                                                                                                                                     |
| Child-safety escalation                           | Any child-safety report bypasses the normal queue entirely and escalates immediately (`MODERATION_SYSTEM.md` §3). This is the single highest-priority path in the system                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Staff access                                      | Minor-account cases are visible only to `SENIOR_MODERATOR` and above, and every access is audited with the minor flag recorded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Guardian contact                                  | A documented process exists for a verified guardian to request removal of a minor's account, handled through `admin:data-request:execute` with identity verification                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

**Birthday (V1074).** `privacy.profile.birthday_visibility` is forced, not defaulted: a 13–17 account holds `NO_ONE`
and a write of anything else is refused with `MINOR_LOCKED` (`PrivacySetting#minorForcedValue`). The profile read
enforces it a second time — a minor's birthday is withheld from every other viewer whatever the stored value, and an
unknown age band counts as a minor's — so a value written before the rule existed still cannot leak. The date itself
never leaves `identity` except through `identity.api.BirthDates`, read only after the gate has admitted the viewer.

### 10.2 The limits, stated honestly

1. **We do not verify age.** We collect a self-declared birth date. A determined 11-year-old can
   type a different year, and many do. Everything in §10.1 rests on a declaration we cannot check.
2. **We do not currently perform document-based or estimation-based age assurance.** No ID
   verification, no facial age estimation, no third-party age-assurance vendor is integrated. If
   product copy or an app-store answer says otherwise, it is wrong.
3. **Signals-based detection is heuristic and unshipped.** Signals we _could_ use — school-related
   content, birthday declarations, connection-graph age distribution, self-reported age in bio,
   reports from other users — are noted as a future direction. Today the only shipped mechanism
   beyond the declaration is a **user or staff report** routed to a dedicated `UNDERAGE_USER` case
   type. We must not describe this as detection.
4. **Verifiable parental consent is not implemented.** Where a market requires it for minors, our
   current capability is insufficient, and that is a launch blocker on the legal review list
   ([item 6](#legal-review)) rather than a gap we paper over.
5. **Age bands change silently.** A 17-year-old becomes an adult at the read that follows their
   birthday. Their protective defaults are **not** automatically loosened; they keep the settings
   they have, and they are prompted once to review them. Tightening is automatic; loosening is
   always a user choice.
6. **A false positive hurts.** Suspending an adult wrongly flagged as under-13 is a serious harm, so
   the underage path requires a `SENIOR_MODERATOR` decision, has an expedited appeal, and cannot be
   triggered automatically.

### 10.3 What we would need to do age assurance properly

| Option                                         | What it buys                     | What it costs                                                                                                                                       |
| ---------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document verification at signup                | Strong assurance                 | Enormous friction, collection of highly sensitive identity data (a new Tier 1 asset and a new breach surface), exclusion of users without documents |
| Facial age estimation                          | Moderate assurance, low friction | Biometric processing with its own legal regime and bias concerns; requires a vendor and a DPIA                                                      |
| Third-party age-assurance provider             | Offloads the sensitive data      | A new processor, a new dependency, cost per check, and residual accuracy limits                                                                     |
| Signals-based classifier                       | Cheap, no new data collection    | Weak precision; false positives harm real users; cannot be the sole basis for an enforcement action                                                 |
| Guardian-linked accounts (opt-in family model) | Strong for families who use it   | Only helps consenting families; needs its own product surface                                                                                       |

Current decision: **self-declared age plus protective defaults plus report-driven review**, with
the limitations above stated in the privacy centre in plain language. Any change to this is a
product decision that must update this section, `MODERATION_SYSTEM.md`, and the legal review list
in the same pull request.

---

## 11. Verification

| Requirement                                                                                                   | Test                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every setting in §2 has a defined default and is honoured server-side                                         | `backend/api/src/test/java/com/nexora/privacy/PrivacySettingsCatalogueTest.java` (parses this document's §2 tables and compares against `PrivacySettingKey` enum + defaults)           |
| Visibility algorithm ordering is exactly deleted → block → state → audience → setting → mute/restrict → label | `VisibilityEvaluatorOrderingTest` (asserts the denial reason for inputs that would be denied by more than one rule)                                                                    |
| Full decision matrix over both enums and all relationships                                                    | `PrivacyDecisionServiceMatrixTest`                                                                                                                                                     |
| Block semantics on every surface in §4.1                                                                      | `BlockSemanticsMatrixTest`                                                                                                                                                             |
| Denials never differ between "private" and "absent"                                                           | `NotFoundIndistinguishabilityTest` (status, body, and p95 timing)                                                                                                                      |
| No N+1 privacy checks on list surfaces                                                                        | `RelationshipSnapshotBatchLoaderTest` + a query-count assertion in `FeedHydrationPerformanceTest`                                                                                      |
| Evaluator fails closed                                                                                        | `VisibilityEvaluatorFailClosedTest` (inject a repository exception, assert `DENY_NOT_FOUND`)                                                                                           |
| Export contains every category in §6.1 and nothing outside it                                                 | `DataExportContentsTest` (golden manifest)                                                                                                                                             |
| Deletion removes everything the manifest claims                                                               | `AccountDeletionVerificationTest` (seeds a fully-populated account, runs the saga, asserts zero live rows and zero S3 objects, asserts every survivor is pseudonymised)                |
| Deletion is idempotent and resumable at every step                                                            | `AccountDeletionSagaResumeTest`                                                                                                                                                        |
| Retention rules cover every table                                                                             | `RetentionPolicyCoverageTest`                                                                                                                                                          |
| Consent gating drops rather than buffers                                                                      | `ConsentRuleTest` (the server decision matrix, 17 cases) + `AnalyticsPropertyDenyListTest` (payload). **The client half has no test yet**                                              |
| Regional defaults are never weaker than `ROW`                                                                 | `PrivacyRegionTest` — asserts both that no profile is weaker than the `ROW` floor and that none is _stricter_ than the declared fallback, which is what makes naming the fallback safe |
| A recorded withdrawal beats a permissive setting or regional default                                          | `ConsentRuleTest.RecordedRefusal`                                                                                                                                                      |
| Minors are refused telemetry by default in every region                                                       | `PrivacyRegionTest.minorTelemetryDefaultIsOff` + `ConsentRuleTest.minorDefaultSurvivesAPermissiveRegion`                                                                               |
| No E2EE-implying copy anywhere                                                                                | `scripts/verify.sh` forbidden-phrase check + `apps/web/tests/copy/no-e2ee-claims.spec.ts`                                                                                              |
| Minor protective defaults applied and not loosenable where forced                                             | `MinorAccountDefaultsTest`                                                                                                                                                             |
| A birthday is shown only as its owner chose, and never for a minor                                            | `ProfileBirthdayGateTest` + `BirthdayVisibilityMinorLockTest`                                                                                                                          |
| Age band transitions do not loosen settings                                                                   | `AgeBandTransitionTest`                                                                                                                                                                |

---

## 12. Change log

| Date       | Change                                                                                                                                                                                                                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-08-27 | Initial baseline: 30 privacy settings, seven-stage visibility algorithm, block semantics matrix over 22 surfaces, data inventory, nine-step deletion workflow, retention table, consent model with four regional profiles, 18-item legal review list, explicit no-E2EE position, minor/age-assurance position with stated limits |
