# Nexora — Domain Event Catalogue

> Naming and envelope per `CANONICAL_DECISIONS.md` §9. Every event lives in
> `com.nexora.<module>.api.event`. Critical DB→event consistency uses the transactional outbox.

---

## 1. Envelope

Every event is a Java record implementing `com.nexora.platform.event.DomainEvent`:

```java
public interface DomainEvent {
    UUID           eventId();       // UUIDv7, assigned at append time
    Instant        occurredAt();
    String         eventType();     // e.g. "posts.PostCreated"
    int            schemaVersion();
    UUID           actorId();       // nullable: system events have none
    String         correlationId(); // nullable: the X-Request-Id that caused it
    UUID           aggregateId();   // partition key when Kafka is enabled
}
```

Wire form (what the outbox row's `payload` column holds, and what a Kafka value looks like):

```json
{
  "eventId": "01998f3c-6a2e-7b41-9f10-2c8a4d6e1b73",
  "eventType": "posts.PostCreated",
  "schemaVersion": 1,
  "occurredAt": "2026-08-27T09:15:04.221Z",
  "actorId": "01998a10-3311-7c02-8bd4-9911aa22bb33",
  "correlationId": "01K3XQ9M4T7VJ2C8ZR5N",
  "aggregateId": "01998f3c-6a2e-7b41-9f10-2c8a4d6e1b73",
  "data": {
    "postId": "01998f3c-6a2e-7b41-9f10-2c8a4d6e1b73",
    "authorId": "01998a10-3311-7c02-8bd4-9911aa22bb33",
    "audience": "FOLLOWERS",
    "kind": "IMAGE",
    "communityId": null,
    "mediaCount": 2,
    "hasLinks": false,
    "mentionedUserIds": ["01998b22-..."],
    "hashtags": ["monsoon"]
  }
}
```

### 1.1 Delivery contract

| Property           | Value                                                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordering           | Per `aggregateId`. No global ordering, and consumers must not assume any                                                                                                                                 |
| Delivery           | **At-least-once.** Every consumer is idempotent                                                                                                                                                          |
| Idempotency        | `platform_consumed_event (consumer_name, event_id)` unique. A consumer records the pair in the same transaction as its side effect; a duplicate is a no-op                                               |
| Retry              | 5 attempts, exponential backoff with jitter (1 s → 2 s → 8 s → 30 s → 120 s), then dead-letter                                                                                                           |
| Dead letter        | `platform_dead_letter_event` with the last error, alerting on any row                                                                                                                                    |
| Payload discipline | Events carry **identifiers and immutable facts**, never mutable projections. A consumer that needs current state reloads the aggregate by id and re-authorizes. This is what makes a replayed event safe |
| Versioning         | Additive changes bump nothing. Any removal or semantic change bumps `schemaVersion` and the old version stays supported for two releases. `EventSchemaCompatibilityTest` keeps golden fixtures           |
| No PII in payloads | No emails, phones, message bodies, or post text. Identifiers only, plus non-identifying facts (`mediaCount`, `hasLinks`). Enforced by `EventPayloadPiiTest` against a field-name deny-list               |

---

## 2. Catalogue

Legend for **Consumers**: the module that reacts. `∅` = recorded for audit/analytics only.

### 2.0 What is actually published today

> **Read §2.1 onwards as a design, not as a description.** The catalogue below names well over a hundred
> events. **Only those in the table below exist in code** (it is not exhaustive for modules outside socialgraph, comments,
> posts, identity, users and messaging — `auth`, `moderation`, `stories`, `pages` and `events` publish more). Everything
> else is a designed shape with no event class and no publisher —
> which is a normal state for a product mid-build, but it means a consumer author cannot assume a row below
> is available to subscribe to. This section is the authoritative list, and it is the one to update first.

The `TYPE` string is what the outbox stores and what a handler's `handles()` must return; it is
`<module>.<EventName>` and is declared as a constant on each event record.

| `TYPE`                             | Published by                                        | Consumed by                                                      |
| ---------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------- |
| `posts.PostCreated`                | `PostService.create`                                | `FeedFanoutHandler`, `SearchIndexer`, `NotificationEventHandler` |
| `posts.PostDeleted`                | `PostService.delete`                                | `FeedPurgeHandler`                                               |
| `comments.CommentCreated`          | `CommentService.create`                             | `FeedEngagementHandler`, `NotificationEventHandler`              |
| `reactions.ReactionCreated`        | `ReactionService.react`                             | `FeedEngagementHandler`, `NotificationEventHandler`              |
| `socialgraph.FollowCreated`        | `RelationshipWriteService.follow`                   | `NotificationEventHandler`                                       |
| `socialgraph.FollowRemoved`        | `RelationshipWriteService.unfollow` **and** `block` | `FeedRelationshipPurgeHandler`                                   |
| `socialgraph.UserBlocked`          | `RelationshipWriteService.block`                    | `FeedRelationshipPurgeHandler`, `NotificationPurgeHandler`       |
| `socialgraph.UserUnblocked`        | `RelationshipWriteService.unblock`                  | `NotificationUnblockHandler` (closes orphaned notification groups; restores nothing) |
| `socialgraph.FriendshipRemoved`    | `RelationshipWriteService.block` (`cascaded=true`) **and** `FriendRequestService.unfriend` (`cascaded=false`) | `FeedRelationshipPurgeHandler`                  |
| `socialgraph.FollowRequestApproved` | `RelationshipWriteService.approveFollowRequest`    | _nobody yet_                                                     |
| `socialgraph.FriendRequestDeclined` / `FriendRequestCancelled` | `FriendRequestService.decline` / `cancel` | _nobody_ (audit only; the requester is never told) |
| `socialgraph.CloseFriendAdded` / `CloseFriendRemoved` | `RelationshipWriteService.addCloseFriend` / `removeCloseFriend` | _nobody yet_                    |
| `socialgraph.UserMuted` / `UserUnmuted` | `RelationshipWriteService.muteUser` / `unmuteUser` (account mutes only — a keyword is user text and publishes nothing) | _nobody yet_ |
| `socialgraph.UserRestricted` / `UserUnrestricted` | `RelationshipWriteService.restrict` / `unrestrict` | _nobody_ — restrict is enforced at read/write time (comments, messaging, notifications), never by an event a consumer could surface |
| `comments.CommentDeleted`          | `CommentService.delete`                             | _nobody yet_                                                     |
| `comments.CommentHeldForReview`    | `CommentService.create` / `edit` — **only** for the post author's own controls, never for a restricted or interaction-limited commenter | _nobody yet_ |
| `posts.PostUpdated`                | `PostService.edit` (flags only: `textChanged`, `locationChanged`, `feelingChanged`, `published`) | _nobody yet_ |
| `posts.PostAudienceChanged`        | `PostService.changeAudience` (effective audience, only on change or a `CUSTOM` edit) | _nobody yet_ — the feed prune is the intended consumer |
| `posts.PostReposted`               | `PostService` repost/quote                          | _nobody yet_                                                     |
| `identity.UserRegistered`          | `AccountDirectoryService.provision` / `provisionWithVerifiedPhone` | _nobody yet_                                      |
| `identity.UserVerified`            | `completeEmailVerification`, phone-first provisioning, `replaceVerifiedPhone` | _nobody yet_                            |
| `identity.UserStateChanged`        | `AccountDirectoryService.transitionState` (every caller: users, auth, admin) and email activation | _nobody yet_ |
| `identity.UserContactChanged`      | `completePrimaryEmailChange`, `replaceVerifiedPhone`, `removePhone` | _nobody yet_                                     |
| `identity.UserRoleGranted` / `UserRoleRevoked` | `AccountAdministrationService.grantRole` / `revokeRole` | _nobody yet_                                  |
| `users.UserDeletionRequested`      | `AccountLifecycleService.requestDeletion`           | _nobody yet_                                                     |
| `users.UserDeleted`                | `AccountDeletionWorker.complete` — in the same `REQUIRES_NEW` transaction (a `TransactionTemplate`) that marks the request `COMPLETED`/`PARTIALLY_FULFILLED`; only on the transition, so once per deletion | _nobody yet_ |
| `socialgraph.FriendRequestCreated` | `FriendRequestService.request`                      | `NotificationEventHandler`                                       |
| `socialgraph.FriendshipCreated`    | `FriendRequestService` (accept, 2 sites)            | `NotificationEventHandler`                                       |
| `messaging.MessageSent`            | `MessageService.send`                               | `MessageRealtimeFanout`, `NotificationEventHandler`              |
| `messaging.MessageRequestAccepted` | `MessageRequestService.accept`                      | `NotificationEventHandler`                                       |
| `messaging.ConversationCreated`    | `ConversationService` (2 sites)                     | _nobody_                                                         |
| `messaging.ParticipantLeft`        | `ConversationService` (2 sites)                     | _nobody_                                                         |
| `messaging.MessageDelivered`       | `ReceiptService.markDelivered` — first delivery per (message, recipient) only | _nobody yet_                           |
| `messaging.MessageRead`            | `ReceiptService.markRead` — only when a shared receipt was written (never with `READ_RECEIPTS` off, never for a restrictor's read in a direct conversation) | _nobody yet_ |
| `messaging.MessageDeleted`         | `MessageService.deleteForEveryone` (`EVERYONE`) / `deleteForSelf` (`SELF`) — once per effective change | _nobody yet_                 |
| `messaging.ConversationReported`   | `MessageAccessImpl.openEvidenceWindow` — only when a new evidence window is opened | _nobody yet_ (moderation already calls the port synchronously) |
| `communities.CommunityCreated`     | `CommunityService.create`                           | _nobody_                                                         |
| `communities.MemberJoined`         | `CommunityService`, `MembershipService`             | _nobody_                                                         |
| `communities.MemberLeft`           | `MembershipService` (3 sites)                       | _nobody_                                                         |
| `communities.JoinRequested`        | `MembershipService.requestToJoin`                   | `NotificationEventHandler`                                       |
| `communities.MemberInvited`        | `InviteService.invite`                              | `NotificationEventHandler`                                       |

**Naming drift to be aware of.** §2.7 below calls three of these `CommunityMemberJoined`,
`CommunityMemberLeft` and `CommunityJoinRequested`; the code uses `communities.MemberJoined`,
`communities.MemberLeft` and `communities.JoinRequested`. The code is authoritative because the string is the
dispatch key. Three published events (`MessageRequestAccepted`, `ParticipantLeft`, `MemberInvited`) have no
row below at all.

**An event with no consumer is not an error.** `OutboxDrainWorker.dispatch` marks it published immediately and
logs at debug. The row stays in `platform_outbox_event` for anyone replaying history. That is the intended
build-out behaviour, but it does mean the "_nobody_" rows above are currently written and discarded.

**Payload rules for every row added in the V1053–V1054 release.** Schema version 1 (`DomainEvent.schemaVersion`,
stored on the outbox row), ids, enums, flags and timestamps only — no handle, name, address, number, birth date,
body or keyword (`EventPayloadPiiTest`). Two deliberate departures from §2.1+: `UserStateChanged` carries no
`reason` (the value `transitionState` receives is free text the owner typed) and `UserRegistered` carries no
`clusterId` (the cluster is a security signal, not an account fact).

**Catalogued and deliberately not published.** `FollowRequested` is `FollowCreated` with `pending=true`.
`UserHandleChanged` is `identity.HandleChanged` (ids only; the old and new handles would fail the PII rule).
`UserAgeBandChanged` has no writer — nothing calls `UserEntity.refreshAgeBand`. `PostBookmarked` and `PollVoted`
are private acts with no consumer; an outbox row is a second, unerased copy of who saved or voted for what. The §2.6
`notifications` events stay unbuilt: the badge is a realtime bus notice by design (`NotificationService.announce`),
and delivery outcomes are rows in `notifications_delivery`.

**`UserDeleted` is now built.** It used to be blocked: `AccountDeletionWorker.complete` was self-invoked, so its
`@Transactional(REQUIRES_NEW)` was inert and the outbox had no transaction to join. The worker's status writes now
open their transaction explicitly through a `REQUIRES_NEW` `TransactionTemplate`, and the terminal status and the
event commit (or roll back) together. The payload is `userId`, `requestId`, `partial`, `completedAt` — **no
`pseudonymId`**: it is derived inside `identity`'s tombstone writer and `AccountTombstone.seal` does not return it.
`actorId` is null (a scheduled saga).

**All six §2.6 `messaging` events are now published.** Drift from the §2.6 key-data column, code authoritative:
`MessageSent` carries `recipientIds`, `kind`, `group`, `replyToMessageId` rather than `hasAttachment`/`bodyLength`;
`ConversationCreated` has no `routedToRequests` (routing is decided on the first send, not at creation);
`MessageRead` adds `markedRead` (a count — not `receiptsWritten`, whose "ip" trips `EventPayloadPiiTest`) and
`group`; `ConversationReported` adds `conversationReportId` and never carries the reason or free-text detail.
Group **member additions** (`ConversationService.addMembers`) publish nothing: no event is catalogued for them,
unlike `ParticipantLeft`. A consumer fanning out `MessageRead` in a group must withhold it from members the reader
restricts, as `ConversationProjector.visibleReaders` and the realtime gateway do.

**Envelope drift.** §1 shows the payload nested under `"data"`. `DomainEventPublisher.serialise` writes the
event record **flat**, so payload fields sit alongside `eventId` and `eventType`, and consumers read them flat
(`payload.get("postId")`). §1 also omits `aggregateType`, which `DomainEvent` requires.

### 2.1 `identity`

| Event                                 | Emitted when                                                             | Key data                                                         | Consumers                                                                                                                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UserRegistered` **(built)**          | An account row is created                                                | `userId`, `registrationMethod`, `clusterId`, `ageBand`, `region` | `users` (create onboarding state), `privacy` (seed settings), `profiles` (seed profile), `socialgraph` (seed counters), `notifications` (welcome), `analytics`, `security` |
| `UserVerified` **(built)**            | Email or phone becomes verified                                          | `userId`, `channel`, `verifiedAt`                                | `security` (trust level), `notifications`, `recommendations` (becomes eligible), `analytics`                                                                               |
| `UserContactChanged` **(built)**      | Email/phone changed                                                      | `userId`, `channel`                                              | `notifications` (dual-channel notice), `search`, `security`                                                                                                                |
| `UserHandleChanged`                   | Handle changed                                                           | `userId`, `previousHandle`, `newHandle`                          | `search`, `profiles`, `analytics`                                                                                                                                          |
| `UserRoleGranted` / `UserRoleRevoked` **(built)** | Role change                                                              | `userId`, `role`, `grantedBy`                                    | `auth` (invalidate the principal cache), `security` (audit), `admin`                                                                                                       |
| `UserStateChanged` **(built)**        | `ACTIVE`/`DEACTIVATED`/`SUSPENDED`/`BANNED`/`DELETION_PENDING`/`DELETED` | `userId`, `previousState`, `newState`, `reason`                  | `feed`, `search`, `recommendations`, `messaging`, `notifications`, `sessions` via `auth`                                                                                   |
| `UserAgeBandChanged`                  | Birthday crosses a band, or a correction                                 | `userId`, `previousBand`, `newBand`                              | `privacy` (apply/keep protective defaults), `moderation`, `recommendations`                                                                                                |
| `UserDeletionRequested` **(built)**   | Deletion requested                                                       | `userId`, `requestId`, `graceEndsAt`                             | `auth` (revoke everything), `notifications` (kill push), `privacy` (start the saga)                                                                                        |
| `UserDeleted` **(built, `users.UserDeleted`)** | Deletion saga completed                                         | `userId`, `requestId`, `partial` (no `pseudonymId` — see §2.0)   | every module with a purge step; `security` (audit)                                                                                                                         |

### 2.2 `auth`

| Event                        | Emitted when                                   | Key data                                                            | Consumers                                                                 |
| ---------------------------- | ---------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `SessionCreated`             | Successful login                               | `userId`, `sessionId`, `deviceId`, `platform`, `amr`, `isNewDevice` | `notifications` (new-device alert), `security` (login event), `analytics` |
| `SessionRevoked`             | Logout, remote revoke, or forced               | `userId`, `sessionId`, `reason`                                     | `messaging`/`realtime` (close sockets), `security`                        |
| `AllSessionsRevoked`         | Password change, MFA change, takeover response | `userId`, `reason`                                                  | same                                                                      |
| `LoginFailed`                | Failed attempt                                 | `userId?`, `reason`, `ipHash`                                       | `security` (throttle + detection)                                         |
| `RefreshTokenReuseDetected`  | A used refresh token was replayed              | `userId`, `familyId`                                                | `security` (revoke family, alert), `notifications`                        |
| `PasswordChanged`            | Password changed or reset                      | `userId`, `via`                                                     | `notifications`, `security`                                               |
| `MfaEnrolled` / `MfaRemoved` | Second-factor change                           | `userId`, `factorType`                                              | `notifications`, `security`                                               |

### 2.3 `socialgraph`

| Event                                              | Emitted when                 | Key data                                                  | Consumers                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------- | ---------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FollowCreated`                                    | Follow becomes active        | `followerId`, `followeeId`, `viaApproval`                 | `feed` (backfill the follower's timeline), `notifications`, `recommendations`, `socialgraph` (counters), `analytics`                                                                                                                                                                                                                                                                                                                                                            |
| `FollowRemoved` **(built)**                        | Unfollow, or a block cascade | `followerId`, `followeeId`, `pendingApproval`, `cascaded` | `feed` (prune — `FeedRelationshipPurgeHandler`), `recommendations`, counters. `cascaded` distinguishes a block's side effect from a deliberate unfollow, so a consumer does not record churn for an edge the user never chose to drop                                                                                                                                                                                                                                           |
| `FollowRequested`                                  | Follow needs approval        | `followerId`, `followeeId`                                | `notifications`                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `FriendRequestCreated`                             | Request sent                 | `requesterId`, `addresseeId`                              | `notifications`, `analytics`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `FriendRequestDeclined` / `FriendRequestCancelled` **(built)** | Terminal, no acceptance      | `requesterId`, `addresseeId`                              | `∅` (audit)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `FriendshipCreated`                                | Request accepted             | `userAId`, `userBId`                                      | `feed`, `notifications`, `recommendations`, counters, `analytics`                                                                                                                                                                                                                                                                                                                                                                                                               |
| `FriendshipRemoved` **(built, consumed)**          | Unfriend, or a block cascade | `removedBy`, `formerFriendId`, `cascaded`                 | **Built:** `FeedRelationshipPurgeHandler` (drops `FRIEND`-sourced rows on an unfriend). Published by both the block cascade (`cascaded=true`) and a deliberate unfriend (`FriendRequestService.unfriend`, `cascaded=false`). Counters are **not** a consumer: `socialgraph_counter` is adjusted in the same transaction as the edge. Named by role in the action, not `userAId`/`userBId`: the row is stored canonically (low/high uuid) and neither position means anything to a consumer |
| `CloseFriendAdded` / `CloseFriendRemoved` **(built)** | Close-friends list edited    | `ownerId`, `targetId`                                     | `feed` (re-evaluate `CLOSE_FRIENDS` audience visibility)                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `UserBlocked` **(built, partly consumed)**         | Block created                | `blockerId`, `blockedId`                                  | **Designed:** `feed`, `search`, `recommendations`, `messaging`, `notifications`, `stories`, `communities` — the widest fan-out in the system, by design. **Built:** `FeedRelationshipPurgeHandler` (both timelines) and `NotificationPurgeHandler` (both trays). The follow/friendship/close-friend edges are destroyed **inline** in the same transaction, not via this event. Search, recommendations, stories, communities and the realtime presence close are **not built** |
| `UserUnblocked` **(built, consumed)**              | Block removed                | `blockerId`, `blockedId`                                  | **Built:** `NotificationUnblockHandler` closes open notification groups whose fronting row the block purge deleted — the one piece of suppression a block left behind (an orphaned open group swallowed every later actor on that target). **Restores nothing:** edges, counters and purged notifications stay gone. `recommendations` (block-excluded candidates re-become eligible when the cached set expires) is the remaining intended consumer; every other surface filters blocks at read time |
| `UserMuted` / `UserUnmuted` **(built)**            | Mute toggled                 | `muterId`, `mutedId`                                      | `feed`, `notifications`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `UserRestricted` / `UserUnrestricted` **(built)**  | Restrict toggled             | `ownerId`, `targetId`                                     | `comments`, `messaging`, `notifications`                                                                                                                                                                                                                                                                                                                                                                                                                                        |

### 2.4 `posts`, `media`, `comments`, `reactions`

| Event                     | Emitted when                                   | Key data                                                                                                           | Consumers                                                                                                              |
| ------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `PostCreated`             | Post published                                 | `postId`, `authorId`, `audience`, `kind`, `communityId?`, `mediaCount`, `hasLinks`, `mentionedUserIds`, `hashtags` | `feed` (fan-out), `search`, `notifications` (mentions/tags), `moderation` (heuristics), `analytics`, `recommendations` |
| `PostUpdated` **(built)** | Body or entities edited                        | `postId`, `authorId`, `editedAt`                                                                                   | `search`, `moderation` (re-snapshot), `feed` (invalidate cache)                                                        |
| `PostAudienceChanged` **(built)** | Audience changed                               | `postId`, `previousAudience`, `newAudience`                                                                        | `feed` (re-fan-out or prune), `search`                                                                                 |
| `PostDeleted`             | Deleted by the author                          | `postId`, `authorId`, `deletedAt`                                                                                  | `feed`, `search`, `notifications` (retract), `analytics`                                                               |
| `PostReposted` **(built)** | Repost or quote                                | `repostId`, `originalPostId`, `actorId`, `withQuote`                                                               | `feed`, `notifications`, counters, `analytics`                                                                         |
| `PostBookmarked`          | Saved                                          | `postId`, `actorId`                                                                                                | `analytics` (private; **never** notifies the author)                                                                   |
| `PollVoted`               | Vote cast                                      | `pollId`, `optionId`, `actorId`                                                                                    | counters, `analytics`                                                                                                  |
| `MediaUploadTicketIssued` | Presign issued                                 | `mediaId`, `ownerId`, `declaredType`, `declaredBytes`                                                              | `security` (abuse tracking)                                                                                            |
| `MediaUploaded`           | Client confirmed the PUT                       | `mediaId`, `ownerId`                                                                                               | **media worker** (validate + transcode)                                                                                |
| `MediaReady`              | Variants produced and published                | `mediaId`, `ownerId`, `variants[]`, `width`, `height`, `durationMs?`                                               | `posts`/`stories`/`shortvideo`/`messaging` (publish anything waiting), `analytics`                                     |
| `MediaRejected`           | Validation, bomb guard, or malware scan failed | `mediaId`, `ownerId`, `reasonCode`                                                                                 | `notifications` (tell the uploader), `security`, `moderation`                                                          |
| `MediaProcessingFailed`   | Transient pipeline failure after retries       | `mediaId`, `ownerId`, `attempts`                                                                                   | `notifications`, on-call alert                                                                                         |
| `CommentCreated`          | Comment or reply posted                        | `commentId`, `postId`, `authorId`, `parentCommentId?`, `mentionedUserIds`                                          | `notifications`, `search`, `moderation`, counters, `feed` (conversation signal), `analytics`                           |
| `CommentDeleted` **(built)** | Deleted by author or post author               | `commentId`, `postId`, `deletedBy`                                                                                 | counters, `search`, `notifications` (retract)                                                                          |
| `CommentHeldForReview` **(built)** | Held by the post author's controls             | `commentId`, `postId`                                                                                              | `notifications` (tell the post author)                                                                                 |
| `ReactionCreated`         | Reaction added or changed                      | `targetType`, `targetId`, `actorId`, `reactionType`, `previousType?`                                               | `notifications` (aggregated), counters, `feed` (engagement signal), `analytics`                                        |
| `ReactionRemoved`         | Reaction removed                               | `targetType`, `targetId`, `actorId`                                                                                | counters, `notifications` (debounce/retract)                                                                           |

### 2.5 `stories`, `shortvideo`

| Event                 | Key data                                                            | Consumers                                                              |
| --------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `StoryCreated`        | `storyId`, `authorId`, `audience`, `expiresAt`                      | `feed` (story tray), `notifications` (close friends only), `analytics` |
| `StoryViewed`         | `storyId`, `viewerId`, `completed`                                  | `stories` (viewer list), `analytics`, `recommendations`                |
| `StoryExpired`        | `storyId`, `authorId`                                               | `feed` (drop from tray), `media` (archive)                             |
| `StoryReplied`        | `storyId`, `authorId`, `responderId`                                | `messaging` (creates/uses a conversation), `notifications`             |
| `ShortVideoPublished` | `itemId`, `authorId`, `durationMs`, `hashtags`                      | `recommendations`, `search`, `feed`, `analytics`                       |
| `ShortVideoWatched`   | `itemId`, `viewerId`, `watchedMs`, `completionRatio`, `replayCount` | `recommendations` (the core training signal later), `analytics`        |

### 2.6 `messaging`, `notifications`

| Event                                          | Key data                                                                                      | Consumers                                                                                      |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ConversationCreated` **(built)**              | `conversationId`, `type`, `participantIds`, `createdBy`, `routedToRequests`                   | `notifications`, `analytics`                                                                   |
| `MessageSent` **(built)**                      | `messageId`, `conversationId`, `senderId`, `hasAttachment`, `bodyLength` (**never the body**) | `realtime` (fan-out), `notifications` (push, if not in requests), `analytics`, unread counters |
| `MessageDelivered` **(built)**                 | `messageId`, `recipientId`                                                                    | `realtime` (status update to the sender)                                                       |
| `MessageRead` **(built)**                      | `messageId`, `conversationId`, `readerId`                                                     | `realtime`, unread counters                                                                    |
| `MessageDeleted` **(built)**                   | `messageId`, `conversationId`, `scope` (`SELF`/`EVERYONE`)                                    | `realtime`, counters                                                                           |
| `ConversationReported` **(built)**             | `conversationId`, `reporterId`, `anchorMessageId`, `evidenceFrom`, `evidenceTo`               | `moderation` (opens the only case type that can expose message content)                        |
| `NotificationCreated`                          | `notificationId`, `recipientId`, `category`, `actorId?`, `targetRef`                          | `realtime` (badge), dispatch worker                                                            |
| `NotificationGrouped`                          | `groupId`, `recipientId`, `category`, `actorCount`                                            | `realtime`                                                                                     |
| `NotificationDelivered` / `NotificationFailed` | `notificationId`, `channel`, `providerRef?`, `error?`                                         | `analytics`, retry scheduler                                                                   |
| `NotificationOpened`                           | `notificationId`, `recipientId`                                                               | `analytics` (CTR)                                                                              |

### 2.7 `communities`, `pages`, `events`

| Event                                            | Key data                                                      | Consumers                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `CommunityCreated`                               | `communityId`, `ownerId`, `visibility`                        | `search`, `recommendations`, `analytics`                                       |
| `CommunityUpdated`                               | `communityId`, `changedFields`                                | `search`, `recommendations`                                                    |
| `CommunityMemberJoined`                          | `communityId`, `userId`, `viaInvite`, `viaApproval`           | `feed` (include community posts), `notifications`, counters, `recommendations` |
| `CommunityMemberLeft` / `CommunityMemberRemoved` | `communityId`, `userId`, `removedBy?`                         | `feed` (prune), counters                                                       |
| `CommunityJoinRequested`                         | `communityId`, `userId`                                       | `notifications` (moderators)                                                   |
| `CommunityRoleAssigned`                          | `communityId`, `userId`, `role`                               | `notifications`, `security` (audit)                                            |
| `CommunityPostRemoved`                           | `communityId`, `postId`, `removedBy`, `reason`                | `feed`, `notifications` (author), `communities_moderation_log`                 |
| `CommunityQuarantined`                           | `communityId`, `caseId`                                       | `search`, `recommendations`, `feed`, `notifications`                           |
| `PageCreated` / `PageUpdated`                    | `pageId`, `ownerUserId`, `category`                           | `search`, `analytics`                                                          |
| `PageRoleAssigned`                               | `pageId`, `userId`, `role`                                    | `notifications`, `security`                                                    |
| `PageFollowed` / `PageUnfollowed`                | `pageId`, `userId`                                            | `feed`, counters, `recommendations`                                            |
| `EventCreated`                                   | `eventId`, `hostId`, `startsAt`, `visibility`, `communityId?` | `search`, `notifications` (invitees), `recommendations`                        |
| `EventUpdated` / `EventCancelled`                | `eventId`, `changedFields` / `reason`                         | `notifications` (attendees)                                                    |
| `EventRsvpChanged`                               | `eventId`, `userId`, `status`                                 | counters, `notifications` (host), reminder scheduler                           |
| `EventReminderDue`                               | `eventId`, `userId`, `leadMinutes`                            | `notifications`                                                                |

### 2.8 `moderation`, `security`, `privacy`

| Event                                               | Key data                                                                                           | Consumers                                                                                                                                                        |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ReportCreated`                                     | `reportId`, `caseId`, `reporterId`, `reason`, `targetType`, `targetId`                             | `moderation` (triage), `analytics`, `security`                                                                                                                   |
| `ModerationCaseCreated`                             | `caseId`, `reason`, `severity`, `queue`, `priorityScore`, `escalationFlag`                         | queue metrics, paging for immediate-escalation categories                                                                                                        |
| `ModerationCaseAssigned` / `ModerationCaseReleased` | `caseId`, `assigneeId`, `lockExpiresAt`                                                            | metrics, `security` (audit)                                                                                                                                      |
| `ModerationCaseEscalated`                           | `caseId`, `fromQueue`, `toQueue`, `by`                                                             | paging, metrics                                                                                                                                                  |
| `ModerationDecisionMade`                            | `caseId`, `decisionId`, `action`, `policyVersion`, `subjectUserId`, `contentRefs[]`, `strikeDelta` | `moderation` (enforcement), `notifications`, `analytics`, `security`                                                                                             |
| `ModerationActionApplied`                           | `enforcementId`, `subjectUserId`, `action`, `expiresAt?`, `capability?`                            | `feed`, `search`, `recommendations`, `posts`, `messaging`, `auth`, `notifications`                                                                               |
| `ModerationActionExpired`                           | `enforcementId`, `subjectUserId`, `action`                                                         | same set (restore)                                                                                                                                               |
| `ModerationActionReversed`                          | `enforcementId`, `appealId`, `subjectUserId`                                                       | same set (restore), `notifications` (correction notice), quality metrics                                                                                         |
| `ContentRemoved`                                    | `contentType`, `contentId`, `authorId`, `caseId`                                                   | `feed`, `search`, `recommendations`, `media`                                                                                                                     |
| `SafetyLabelApplied` / `SafetyLabelRemoved`         | `contentType`, `contentId`, `labelType`                                                            | `feed`, `search`, read paths                                                                                                                                     |
| `StrikeIssued` / `StrikeExpired` / `StrikeExpunged` | `strikeId`, `userId`, `severity`, `weight`                                                         | `security` (trust level), `notifications`, `recommendations`                                                                                                     |
| `AppealCreated`                                     | `appealId`, `decisionId`, `appellantId`                                                            | `moderation` (appeal queue), metrics                                                                                                                             |
| `AppealDecided`                                     | `appealId`, `outcome`, `decidedBy`                                                                 | `moderation` (reversal), `notifications`, quality metrics                                                                                                        |
| `TrustLevelChanged`                                 | `userId`, `previousLevel`, `newLevel`                                                              | `platform.ratelimit`, `recommendations`, `messaging`, `posts`                                                                                                    |
| `RiskSignalRaised`                                  | `signalType`, `subjectRef`, `score`, `detector`                                                    | `moderation` (may open a case), `security` (alert)                                                                                                               |
| `AuditEventRecorded`                                | `auditEventId`, `actorId`, `action`, `targetRef`                                                   | archive worker, anomaly detector. **Note: the audit row is written synchronously in the action's transaction; this event only triggers archiving and detection** |
| `PrivacySettingsChanged`                            | `userId`, `changedKeys[]`                                                                          | `search` (visibility flags), `recommendations` (eligibility), `feed`, `realtime` (re-evaluate open presence subscriptions)                                       |
| `ConsentDecisionRecorded`                           | `userId?`, `deviceId?`, `purpose`, `decision`, `consentVersion`, `region`                          | `analytics` (gate), `recommendations`                                                                                                                            |
| `DataExportRequested` / `DataExportCompleted`       | `requestId`, `userId`, `manifestHash?`                                                             | export worker, `notifications`                                                                                                                                   |
| `DataDeletionStepCompleted`                         | `requestId`, `userId`, `step`, `retentionExceptions[]`                                             | saga orchestrator, `notifications` (progress)                                                                                                                    |

### 2.9 `featureflags`, `analytics`

| Event                    | Key data                                | Consumers                                                            |
| ------------------------ | --------------------------------------- | -------------------------------------------------------------------- |
| `FeatureFlagChanged`     | `flagKey`, `before`, `after`, `actorId` | every pod (cache invalidation via Redis pub/sub), `security` (audit) |
| `KillSwitchFlipped`      | `flagKey`, `enabled`, `incidentRef`     | every pod, on-call page                                              |
| `RuntimeConfigChanged`   | `configKey`, `before`, `after`          | every pod, `security`                                                |
| `AnalyticsEventIngested` | internal, not published                 | —                                                                    |
| `DailyMetricsComputed`   | `date`, `metricCount`                   | admin dashboard cache warm                                           |

---

## 3. Fan-out map for the widest events

The three events whose subscriber lists must be reviewed on every change, because getting them
wrong is a privacy or safety bug rather than a feature bug:

**`UserBlocked`** → `socialgraph` (destroy follow + friendship + close-friend edges bidirectionally)
· `feed` (purge both timelines of each other's content, including third-party reshares)
· `search` (mutual exclusion flags) · `recommendations` (mutual exclusion, both directions)
· `messaging` (archive the 1:1 conversation read-only, collapse group messages)
· `notifications` (suppress both directions, retract pending) · `stories` (mutual exclusion)
· `communities` (re-route community moderation if the blocked party is a moderator)
· `realtime` (close presence subscriptions both ways) · `security` (audit).

> **Built so far:** the `socialgraph` edge destruction (inline in the same transaction, not via the event),
> `feed` (both timelines — but **not** third-party reshares, which have no repository query yet), and
> `notifications` (both trays, hard-deleted). **Not built:** `search`, `recommendations`, `messaging`
> archival, `stories`, `communities` moderation re-routing, the `realtime` presence close with `4403`, and
> the `security` audit row.
>
> What makes the unbuilt half tolerable rather than a live disclosure is that every one of those surfaces
> already filters blocked pairs **at read time** through `SocialGraphService`/`BlockRepository`. The event
> consumers exist to stop stale rows consuming a page and a badge count, not to enforce the block. Worth
> being precise about, because the reverse — an event-driven control with no read-time filter — would be a
> genuine timed-disclosure bug. Tracked in `TODO.md`.

**`UserStateChanged` → `SUSPENDED`/`BANNED`/`DELETION_PENDING`** → `auth` (revoke all sessions)
· `feed` (remove authored content from every timeline) · `search` (de-index)
· `recommendations` (de-list) · `messaging` (block sends, keep reads)
· `notifications` (stop delivery, delete device tokens on deletion) · `realtime` (close sockets)
· `pages`/`communities`/`events` (suspend owned surfaces where policy requires).

**`ModerationActionApplied`** → whichever capability the action restricts, plus `feed`, `search`,
`recommendations`, `notifications` (the user-facing notice), and `security` (audit). The reverse
event (`...Reversed`) must restore **every** one of those, which is why `EnforcementReversalTest`
walks the full subscriber list rather than spot-checking.

---

## 4. Anti-patterns, explicitly banned

| Anti-pattern                                                   | Why it is banned                                                                      | Instead                                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Event carries a full entity snapshot                           | Goes stale, grows without bound, and leaks fields the consumer should not see         | Carry ids and immutable facts; reload and re-authorize                                                                                                                 |
| Event carries PII (email, phone, message body, post text)      | Events land in logs, DLQs, and Kafka retention. `EventPayloadPiiTest` fails the build | Carry ids; the consumer fetches what it is authorized to fetch                                                                                                         |
| Consumer assumes exactly-once                                  | Delivery is at-least-once                                                             | Be idempotent. Structurally where possible (see below); otherwise record `(consumer, eventId)` in `platform_consumed_event` in the same transaction as the side effect |
| Consumer assumes cross-aggregate ordering                      | There is none                                                                         | Make handlers commutative, or key the work by aggregate                                                                                                                |
| Publishing outside a transaction                               | The event can exist without the state change, or vice versa                           | Always `outbox.append(...)` inside the same `@Transactional`                                                                                                           |
| Event as a request ("SendEmailCommand")                        | Events are facts, not instructions; a replay would re-send                            | Name it in the past tense; the consumer decides what to do                                                                                                             |
| Chained event cascades more than 3 deep                        | Undebuggable, and a cycle risk                                                        | Flatten. `EventDepthTest` asserts a maximum causal depth of 3 via `correlationId` chains in integration tests                                                          |
| Consumer calling back into the publishing module synchronously | Reintroduces the coupling the event was meant to break                                | Build a read model, or accept the sync `api` call and drop the event                                                                                                   |

### 4.1 How idempotency is actually achieved today

`platform_consumed_event` exists in `V1001` with a comment describing it as the idempotency ledger, and
**nothing writes to it.** That is not the gap it looks like: every handler built so far is idempotent
_structurally_, which is strictly better than a ledger because there is no bookkeeping to forget.

| Handler shape                      | Mechanism                                                                  | Example                                                                        |
| ---------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Delete                             | A second run matches zero rows                                             | `FeedPurgeHandler`, `FeedRelationshipPurgeHandler`, `NotificationPurgeHandler` |
| Insert with a natural key          | `ON CONFLICT ... DO NOTHING`                                               | `TimelineEntryRepository.fanOut`                                               |
| Absolute-value update              | Setting, not incrementing, so a repeat is a no-op and a miss self-corrects | `TimelineEntryRepository.refreshEngagement`                                    |
| Insert with an existence pre-check | A uniqueness query on the meaningful tuple                                 | `NotificationRepository.exists`                                                |

The ledger becomes necessary for the first handler whose side effect is **not** naturally idempotent — an
outbound email or push, or a counter that must increment. Until then, writing it would be ceremony that
obscures which handlers genuinely need protecting. Tracked in `TODO.md`.

`platform_dead_letter_event` is in the same position: the table exists, and `OutboxDrainWorker` leaves
exhausted rows in place (`attempts >= 5`, excluded from claiming) rather than moving them. Nothing inserts a
dead-letter row and nothing alerts on the exhausted set, which means a permanently-failing handler is
currently silent. That one **is** a real gap.
