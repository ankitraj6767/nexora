# Nexora — Analytics Event Schema

> Product analytics only. **Not** the same thing as domain events (`../architecture/EVENT_CATALOG.md`)
> or the audit log (`../moderation/MODERATION_SYSTEM.md#audit-log`). Those three are deliberately
> separate systems with different retention, different access control, and different consent rules.

| Field          | Value                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------- |
| Owner          | Data Engineer                                                                                                        |
| Consent model  | `../security/PRIVACY_MODEL.md` §8 — consent-gated events are **dropped**, never buffered                             |
| Client library | `packages/analytics-events` (TypeScript) and `apps/mobile/lib/analytics/` (Dart), generated from the same registry   |
| Ingestion      | `POST /api/v1/analytics/events` (batched) → `analytics.domain.EventIngestService` → `analytics_event`                |
| Retention      | Event rows 13 months (monthly partition drop). Aggregates indefinitely (no individual-level data, minimum bucket 25) |

---

## 1. Envelope

Every event, without exception, carries this envelope. Missing a required field is a client bug and
the event is rejected with `VALIDATION_FAILED` rather than silently accepted.

```json
{
  "eventId": "01998f40-9c31-7a02-bb14-77de91c4a501",
  "name": "post_created",
  "schemaVersion": 1,
  "occurredAt": "2026-08-27T09:15:04.221Z",
  "receivedAt": "2026-08-27T09:15:04.664Z",
  "actorKey": "ak_7f3c9d21e0b84a55",
  "userId": "01998a10-3311-7c02-8bd4-9911aa22bb33",
  "anonymousId": "an_5b1e77c40a2f",
  "sessionId": "01998f3a-1c02-7b31-9012-aa4471bb2210",
  "correlationId": "01K3XQ9M4T7VJ2C8ZR5N",
  "context": {
    "platform": "android",
    "appVersion": "1.4.0",
    "osVersion": "14",
    "deviceClass": "mid",
    "locale": "hi-IN",
    "timezone": "Asia/Kolkata",
    "networkType": "cellular",
    "isMetered": true,
    "screen": { "width": 1080, "height": 2400, "density": 2.75 },
    "region": "IN",
    "consent": { "analytics": true, "personalisation": false, "version": 3 }
  },
  "properties": {
    "postId": "01998f3c-...",
    "kind": "IMAGE",
    "audience": "FRIENDS",
    "mediaCount": 2
  }
}
```

| Field                 | Required           | Notes                                                                                                                                                                                                            |
| --------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eventId`             | Yes                | UUIDv7, client-generated. The **deduplication key** — an offline queue that retries must not double-count                                                                                                        |
| `name`                | Yes                | `snake_case`, must exist in the registry (§3). An unknown name is rejected, not stored, so the schema cannot drift silently                                                                                      |
| `schemaVersion`       | Yes                | Per event name, starts at 1                                                                                                                                                                                      |
| `occurredAt`          | Yes                | Client clock. May be well in the past for a queued offline event                                                                                                                                                 |
| `receivedAt`          | Server             | Server clock. `receivedAt - occurredAt` is the honest offline-lag measure                                                                                                                                        |
| `actorKey`            | Server             | `HMAC-SHA256(userId ‖ analyticsSalt)`, environment-scoped. **This is what the analytics schema joins on.** `ANALYST` never sees `userId` (`RBAC_MATRIX.md` §5.2)                                                 |
| `userId`              | When authenticated | Stripped at ingestion after `actorKey` is derived. It is not stored in `analytics_event`                                                                                                                         |
| `anonymousId`         | Always             | Device-scoped, rotates on logout and on app reinstall; web also rotates on authenticated session-scope change                                                                                                    |
| `sessionId`           | Yes                | New after inactivity or on app cold start; web foreground measurement uses a fresh client-generated interval ID                                                                                                  |
| `correlationId`       | When available     | Joins an event to the API request and its trace                                                                                                                                                                  |
| `context.deviceClass` | Yes                | `low` (< 4 GiB) \| `mid` (4–6) \| `high` (> 6). Derived on device. Performance metrics are **always** segmented by this, because a p75 across all devices hides the experience of the market we are building for |
| `context.isMetered`   | Yes                | Whether the connection is metered. Drives the autoplay and prefetch analysis                                                                                                                                     |
| `context.consent`     | Yes                | Re-verified server-side; a mismatch drops the event                                                                                                                                                              |

### 1.1 What never appears in `properties`

Enforced by `com.nexora.analytics.domain.PropertyDenyList`, checked by `AnalyticsPropertyDenyListTest`,
against a field-name deny-list **and** a value-shape deny-list — each catches what the other cannot. A hit
**drops the event** rather than stripping the property, and the rejection reports the property _path_ only:
echoing the value back would copy the personal data into a log with different retention and a wider
readership. Free text is caught two ways, by length and by word count, because a 119-character sentence
passes a length ceiling. The refused list:

post/comment/message **body text** · email · phone · full IP (the coarse region is derived
server-side and the IP is discarded) · precise coordinates · handle or display name · media URLs or
signed URLs · search **query text** (only its length, language and result count) · any free-text a
user typed. Identifiers and enumerations only.

---

## 2. Naming rules

| Rule                                       | Example                                                         |
| ------------------------------------------ | --------------------------------------------------------------- |
| `object_verb_past_tense`, `snake_case`     | `post_created`, `story_completed`                               |
| Never a UI element name                    | `post_created`, not `blue_button_tapped` — the button will move |
| One event per meaningful outcome           | `post_created` once, not on every keystroke                     |
| Funnel steps share a prefix                | `registration_started` → `registration_completed`               |
| Screen views are one event with a property | `screen_viewed { screenId: "HOME-01" }`, not 120 event names    |
| Errors are one event with a code           | `error_shown { code, screenId, retryable }`                     |
| No PII in the name                         | ever                                                            |

---

## 3. Event registry

`R` = requires consent (consent-gated bucket). `N` = strictly necessary, fires pre-consent.

### 3.1 Lifecycle and session

| Event                                    | Bucket | Properties                                                            |
| ---------------------------------------- | ------ | --------------------------------------------------------------------- |
| `app_opened`                             | N      | `coldStart`, `startupMs`, `fromNotification`, `deepLink`              |
| `app_backgrounded`                       | R      | `foregroundMs`                                                        |
| `session_started` / `session_ended`      | R      | `durationMs`, `screenCount`                                           |
| `screen_viewed`                          | R      | `screenId` (from `SCREEN_INVENTORY.md`), `referrerScreenId`, `loadMs` |
| `error_shown`                            | N      | `code`, `screenId`, `httpStatus`, `retryable`                         |
| `offline_detected` / `offline_recovered` | N      | `durationMs`, `queuedMutations`                                       |
| `forced_update_shown`                    | N      | `currentVersion`, `minimumVersion`                                    |
| `degradation_banner_shown`               | N      | `degradedSubsystems[]`                                                |

### 3.2 Registration and onboarding

| Event                                                                  | Bucket | Properties                                                                                   |
| ---------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------- |
| `registration_started`                                                 | N      | `method` (`email`\|`phone`\|`google`\|`apple`)                                               |
| `registration_completed`                                               | N      | `method`, `elapsedMs`, `ageBand`                                                             |
| `verification_sent` / `verification_completed` / `verification_failed` | N      | `channel`, `attempt`, `failureCode`                                                          |
| `login_started` / `login_completed` / `login_failed`                   | N      | `method`, `mfaUsed`, `newDevice`, `failureCode`                                              |
| `mfa_enrolled` / `mfa_challenge_completed`                             | N      | `factorType`                                                                                 |
| `onboarding_step_viewed` / `_completed` / `_skipped`                   | R      | `step` (1–15), `stepKey`, `elapsedMs`                                                        |
| `onboarding_completed`                                                 | R      | `stepsCompleted`, `stepsSkipped[]`, `totalElapsedMs`, `connectionsMade`, `communitiesJoined` |
| `handle_suggestion_accepted`                                           | R      | `suggestionIndex`                                                                            |
| `contact_discovery_consented` / `_declined`                            | N      | `contactCount`, `matchCount`                                                                 |

### 3.3 Feed and content

| Event                                                    | Bucket | Properties                                                                                                                                                                                                                      |
| -------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feed_viewed`                                            | R      | `feedKind`, `rankerVersion`, `itemCount`, `fromCache`, `loadMs`                                                                                                                                                                 |
| `feed_refreshed`                                         | R      | `feedKind`, `trigger` (`pull`\|`tab`\|`auto`), `newItemCount`                                                                                                                                                                   |
| `feed_impression`                                        | R      | Batched. `postIds[]`, `positions[]`, `feedKind`, `rankerVersion`, `sources[]` (`FOLLOW`\|`FRIEND`\|`COMMUNITY`\|`RECOMMENDED`), `dwellMs[]`. **`sources[]` is what measures the ≥70 % feed-composition floor in `PRD.md` §8.1** |
| `feed_paginated`                                         | R      | `feedKind`, `pageIndex`, `loadMs`                                                                                                                                                                                               |
| `post_impression`                                        | R      | `postId`, `authorIsFollowed`, `position`, `feedKind`, `dwellMs`, `mediaVisible`                                                                                                                                                 |
| `post_opened`                                            | R      | `postId`, `source`, `position`                                                                                                                                                                                                  |
| `post_created`                                           | R      | `postId`, `kind`, `audience`, `mediaCount`, `bodyLength`, `mentionCount`, `hashtagCount`, `hasAltText`, `composeMs`, `fromDraft`                                                                                                |
| `composer_opened` / `_abandoned`                         | R      | `entryPoint`, `hadContent`, `elapsedMs`                                                                                                                                                                                         |
| `post_edited` / `post_deleted` / `post_audience_changed` | R      | `postId`, `ageAtActionMs`, `from`, `to`                                                                                                                                                                                         |
| `reaction_added` / `_removed`                            | R      | `targetType`, `targetId`, `reactionType`, `previousType`                                                                                                                                                                        |
| `comment_created`                                        | R      | `postId`, `commentId`, `isReply`, `depth`, `bodyLength`, `heldForReview`                                                                                                                                                        |
| `share_created`                                          | R      | `postId`, `channel` (`repost`\|`quote`\|`copy_link`\|`dm`\|`external`)                                                                                                                                                          |
| `bookmark_added` / `_removed`                            | R      | `postId`                                                                                                                                                                                                                        |
| `post_hidden` / `post_not_interested` / `author_muted`   | R      | `postId`, `authorId`, `feedKind`, `position`. **Counter-metric input — treated as a first-class signal**                                                                                                                        |
| `negative_feedback`                                      | R      | `targetType` (`POST`\|`COMMENT`\|`PROFILE`), `targetId`. The general form, for a negative signal against something that is not a post. **Counter-metric input**                                                                 |

> **Two ways to record a hide, and the preferred one.** `packages/analytics-events` emits
> `post_hidden` with a `reason` of `not_interested` \| `mute_author` \| `unfollow_author`, which covers the
> same ground as the separate `post_not_interested` and `author_muted` names. The property form is the
> better design and follows this document's own naming rule in §2 ("one event with a property, not 120
> event names"). The separate names are retained because §6 derives the hide rate from
> `post_hidden + post_not_interested`, so removing them would silently change a counter-metric. **New
> clients should send `post_hidden` with a reason.**

### 3.4 Media

| Event                                             | Bucket | Properties                                                         |
| ------------------------------------------------- | ------ | ------------------------------------------------------------------ |
| `media_upload_started`                            | R      | `mediaId`, `kind`, `byteSize`, `networkType`, `isMetered`          |
| `media_upload_progress`                           | R      | Sampled at 25/50/75 %. `mediaId`, `percent`, `elapsedMs`           |
| `media_upload_completed`                          | R      | `mediaId`, `byteSize`, `elapsedMs`, `throughputKbps`, `retryCount` |
| `media_upload_failed` / `_cancelled` / `_retried` | R      | `mediaId`, `failureCode`, `bytesTransferred`, `attempt`            |
| `media_processing_wait`                           | R      | `mediaId`, `waitMs`, `outcome`                                     |
| `media_viewed`                                    | R      | `mediaId`, `variant`, `loadMs`, `fromCache`                        |

### 3.5 Social graph

| Event                                                            | Bucket | Properties                                                         |
| ---------------------------------------------------------------- | ------ | ------------------------------------------------------------------ |
| `profile_viewed`                                                 | R      | `targetUserId`, `source`, `relationship`, `isOwn`                  |
| `follow_created` / `follow_removed`                              | R      | `targetUserId`, `source`, `mutualCount`, `requiredApproval`        |
| `friend_request_sent` / `_accepted` / `_declined` / `_cancelled` | R      | `targetUserId`, `source`, `mutualCount`, `pendingMs`               |
| `close_friend_added` / `_removed`                                | R      | `targetUserId`                                                     |
| `user_blocked` / `_unblocked`                                    | N      | `targetUserId`, `source`, `alsoReported`. **Counter-metric input** |
| `user_muted` / `_restricted`                                     | R      | `targetUserId`, `scope`                                            |
| `suggestion_shown` / `_accepted` / `_dismissed`                  | R      | `suggestionType`, `targetId`, `position`, `reasonCode`             |

### 3.6 Stories and short video

| Event                                                        | Bucket | Properties                                                                               |
| ------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------- |
| `story_tray_viewed`                                          | R      | `trayItemCount`, `unseenCount`                                                           |
| `story_viewed`                                               | R      | `storyId`, `authorId`, `position`, `wasUnseen`                                           |
| `story_completed` / `story_skipped` / `story_exited`         | R      | `storyId`, `watchedMs`, `segmentIndex`                                                   |
| `story_replied` / `story_reacted`                            | R      | `storyId`, `reactionType`                                                                |
| `story_created`                                              | R      | `storyId`, `kind`, `audience`, `hasStickers`, `hasPoll`                                  |
| `video_started`                                              | R      | `itemId`, `autoplay`, `isMetered`, `startupMs`                                           |
| `video_25_percent` · `video_50_percent` · `video_75_percent` | R      | `itemId`, `watchedMs`                                                                    |
| `video_completed`                                            | R      | `itemId`, `watchedMs`, `loopCount`                                                       |
| `video_replayed`                                             | R      | `itemId`, `replayIndex`                                                                  |
| `video_skipped`                                              | R      | `itemId`, `watchedMs`, `completionRatio`                                                 |
| `video_rebuffered`                                           | R      | `itemId`, `rebufferMs`, `count`, `bitrateKbps`                                           |
| `follow_after_view`                                          | R      | `itemId`, `authorId`, `watchedMs`. **The key creator-value metric for `PERSONAS.md` P2** |

### 3.7 Messaging and notifications

| Event                                                        | Bucket | Properties                                                                                         |
| ------------------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------- |
| `conversation_opened`                                        | R      | `conversationId`, `type`, `unreadCount`, `isRequest`                                               |
| `message_sent`                                               | R      | `conversationId`, `kind`, `bodyLength`, `hasAttachment`, `viaWebsocket`, `queuedOffline`, `sendMs` |
| `message_send_failed`                                        | N      | `failureCode`, `retryCount`                                                                        |
| `message_request_received` / `_accepted` / `_declined`       | R      | `bulk`. **Decline rate is a counter-metric**                                                       |
| `typing_indicator_shown`                                     | R      | `conversationId`                                                                                   |
| `notification_received`                                      | R      | `notificationId`, `category`, `channel`, `grouped`, `groupSize`                                    |
| `notification_opened`                                        | R      | `notificationId`, `category`, `channel`, `latencyMs`                                               |
| `notification_permission_requested` / `_granted` / `_denied` | N      | `platform`                                                                                         |
| `notification_category_disabled`                             | R      | `category`, `channel`, `daysSinceSignup`. **Counter-metric**                                       |

### 3.8 Search, communities, settings, safety

| Event                                                    | Bucket | Properties                                                                                                                            |
| -------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `search_performed`                                       | R      | `queryLength`, `queryLanguage`, `type`, `resultCount`, `latencyMs`, `fromSuggestion`, `hadTypoCorrection`. **Never the query text**   |
| `search_result_opened`                                   | R      | `resultType`, `position`, `resultId`                                                                                                  |
| `search_abandoned`                                       | R      | `queryLength`, `resultCount`                                                                                                          |
| `community_viewed` / `_joined` / `_left`                 | R      | `communityId`, `visibility`, `memberCount`, `source`, `requiredApproval`                                                              |
| `community_created`                                      | R      | `communityId`, `visibility`, `hasRules`, `approvalEnabled`                                                                            |
| `community_post_created`                                 | R      | `communityId`, `postId`, `heldForApproval`                                                                                            |
| `community_moderation_action`                            | R      | `communityId`, `action`, `queueDepth`, `decisionMs`                                                                                   |
| `privacy_settings_viewed`                                | N      | `entryPoint`                                                                                                                          |
| `privacy_setting_changed`                                | N      | `settingKey`, `from`, `to`, `moreRestrictive`                                                                                         |
| `data_export_requested` / `_downloaded`                  | N      | `requestId`, `elapsedMs`                                                                                                              |
| `account_deletion_started` / `_confirmed` / `_cancelled` | N      | `step`, `chose_deactivate_instead`. **A user choosing deactivation after an honest explanation is a good outcome, and we measure it** |
| `report_submitted`                                       | N      | `reason`, `targetType`, `alsoBlocked`, `source`. **Counter-metric**                                                                   |
| `appeal_submitted`                                       | N      | `decisionId`, `action`, `hoursSinceDecision`, `hadStructuredReason`                                                                   |
| `account_status_viewed`                                  | N      | `activeStrikeCount`                                                                                                                   |

### 3.9 Performance (always segmented by `deviceClass` and `networkType`)

| Event               | Bucket | Properties                                                             |
| ------------------- | ------ | ---------------------------------------------------------------------- |
| `perf_app_start`    | N      | `coldStart`, `ttfdMs`, `deviceClass`                                   |
| `perf_feed_paint`   | N      | `feedKind`, `ttfpMs`, `fromCache`. Target ≤ 1.5 s p75, mid Android, 4G |
| `perf_frame_drop`   | N      | `screenId`, `droppedFrames`, `windowMs`, `worstFrameMs`                |
| `perf_api_latency`  | N      | Sampled 5 %. `endpointClass`, `latencyMs`, `httpStatus`, `retryCount`  |
| `perf_image_decode` | N      | `variant`, `decodeMs`, `bytes`                                         |

---

## 4. Consent enforcement

```
Client                                 Server
──────                                 ──────
ConsentState.resolve(region)
  │
  ├─ N (strictly necessary) ──────────► accepted always
  │
  └─ R (consent-gated)
        ├─ GRANTED  ─────────────────► EventIngestService re-verifies against
        │                              privacy_consent_record; a mismatch DROPS it.
        │                              The client is never trusted to have honoured the gate.
        └─ DENIED / UNDECIDED ───────► DROPPED at the client. Not queued.
                                       A buffered event released on later consent
                                       would be retroactive collection.
```

`MINOR_UNDER_13` accounts: nothing beyond `N`. `MINOR_13_17`: `N` plus a restricted `R` subset with
no personalisation feature computation (`PRIVACY_MODEL.md` §10.1).

### 4.1 The `MINOR_13_17` `R` subset

The subset is declared per event on `AnalyticsEventName` (`MinorEligibility.MINOR_13_17_ELIGIBLE`) and
enforced by `EventIngestService` for a `MINOR_13_17` account **even when it has consented**: any other `R`
event is dropped and tallied as `minor_ineligible`. The default for a new event is _not eligible_, so adding
an event to the registry never widens what is collected from minors.

The rule that decides membership: an event is eligible only if it describes whether the product worked for the
account — its sessions, its own uploads, its own setup and settings — and never what content or which people it
looked at, engaged with, searched for or watched. Those are the personalisation inputs `PRIVACY_MODEL.md` §10.1
forbids computing for a minor, so every feed, impression, content-engagement, graph, story/video, messaging,
notification-engagement, search and community event is excluded. `AnalyticsEventRegistryTest` asserts that the
list below and the enum agree.

<!-- BEGIN MINOR_13_17 R SUBSET -->

- Session health: `app_backgrounded`, `session_started`, `session_ended`
- Own account setup: `onboarding_step_viewed`, `onboarding_step_completed`, `onboarding_step_skipped`,
  `onboarding_completed`, `handle_suggestion_accepted`
- Own uploads (reliability): `media_upload_started`, `media_upload_progress`, `media_upload_completed`,
  `media_upload_failed`, `media_upload_cancelled`, `media_upload_retried`, `media_processing_wait`
- Own settings: `notification_category_disabled`

<!-- END MINOR_13_17 R SUBSET -->

`PRIVACY_MODEL.md` §10.1 summarises the minor data limit as "product analytics limited to strictly-necessary";
this subset is the only exception to that summary and is limited to the reliability and setup events above.

## 5. Delivery from the client

| Concern          | Behaviour                                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Batching         | Up to 50 events or 15 s, whichever first. Flushed on backgrounding                                                                            |
| Offline          | Persisted in the local store, capped at 500 events and 24 hours. Oldest dropped first, and the drop is itself counted so we know we lost data |
| Retry            | Exponential backoff, max 5 attempts, then discarded (analytics is never worth blocking the app)                                               |
| Deduplication    | Server rejects a duplicate `eventId` — an offline retry cannot inflate a metric                                                               |
| Metered networks | On `isMetered`, the flush interval extends to 60 s and the batch cap to 100. We do not spend a user's data plan on our telemetry              |
| Payload cap      | 32 KiB per batch                                                                                                                              |

### 5.1 Web-specific delivery and current-consent boundaries

- The web queue is **in-memory**, not an offline durable store. A tab may lose queued events
  on interruption or navigation. Same-scope retries reuse the exact event ID within the
  existing bounded attempt limit, and are re-filtered before every dispatch, retry or
  background beacon. A withdrawn consent, changed minor policy or owner/session change
  retires pending work, including failures that return after the change. Already-dispatched
  requests cannot be recalled; the backend rechecks current consent and authority.
- A one-way, nonsecret current authenticated session-scope marker is checked against the
  current cookie by the same-origin browser relay. It is not authentication, a new event
  property or a backend analytics join key. Only the existing `{events}` backend envelope
  is forwarded after the check; unbound, mismatched and malformed scopes are discarded.
  Pending server-action cookies are short-lived and similarly scoped to their originating
  owner/session. Anonymous strictly-necessary events retain their separate anonymous scope.
- A deliberate web analytics opt-out retires the current document queue before the privacy
  write receipt, even if the receipt is ambiguous. A stale rendered grant cannot restore
  it; a newly authorized document reads current consent. An ephemeral same-origin
  broadcast can retire other open tabs of the exact same session scope where supported;
  it stores no additional raw user/session identifier. It is not a cross-device or
  guaranteed broadcast mechanism. Backend consent remains authoritative.
- Web `session_started` and `session_ended` are consent-gated foreground-document
  intervals: monotonic elapsed time while focused and visible, paused on blur or hidden,
  terminated on pagehide or 30 minutes of observed inactivity. A policy/scope change,
  observed Global Privacy Control opt-out or invalid/overlong measurement discards the
  interval instead of claiming time. A positive end duration is capped by rejection above
  12 hours, not by rounding an overlong interval down. Each interval has a new generated
  analytics session ID, at most one qualifying end, and only the measured integer duration and count of
  observed visible in-app screen transitions (including the initial screen). No path,
  key, coordinate, interaction content or new raw identity is sent. The count and time
  are partial observed browser foreground coverage, not proof of attention or complete
  activity. No concurrent tab/device deduplication, native producer or real production
  metric is inferred from this implementation.

## 6. Derived metrics

`analytics_daily_metric` is computed nightly by `DailyMetricsWorker`. All primary and
counter-metrics in `PRD.md` §8 are derived here, so the dashboard, the experiment readout, and any
external report all read the same table and cannot disagree.

`Built` marks a derivation `DailyMetricsWorker` actually computes today. The rest are designed and not
yet implemented; they are listed so the intended derivation is fixed, not so the table can be read as a
description of what the dashboard shows.

| Metric                          | Derivation                                                                                                                          | Status                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| DAU / WAU / MAU                 | Distinct `actorKey` with any `N`-bucket event                                                                                       | **Built**                                                                                              |
| Activation                      | `registration_completed` → `onboarding_completed` → ≥3 connection events → ≥1 `post_created`\|`comment_created`, within 7 days      | Not built — needs a multi-step funnel join                                                             |
| D1/D7/D30 retention             | Cohort by `registration_completed` date                                                                                             | **Built** (`analytics_cohort`)                                                                         |
| Meaningful interactions per DAU | `comment_created` + `message_sent` + `friend_request_accepted` + `community_post_created`                                           | **Built**                                                                                              |
| Feed-composition share          | `feed_impression.sources[]` unnested: per source ÷ all items; `all` = `FOLLOW`+`FRIEND` (the ≥70 % floor)                           | **Built** (`feed_composition_share`, dimensioned by source)                                            |
| Post success rate               | `post_created` ÷ `composer_opened`                                                                                                  | **Built**                                                                                              |
| Hide rate                       | (`post_hidden` + `post_not_interested`) per 1 000 `post_impression`                                                                 | **Built**                                                                                              |
| Report rate                     | `report_submitted` per 1 000 `post_impression`                                                                                      | **Built**                                                                                              |
| Block rate                      | `user_blocked` per 100 DAU                                                                                                          | **Built**                                                                                              |
| Notification CTR                | `notification_opened` ÷ `notification_received`, by category                                                                        | **Built** (dimensioned by category)                                                                    |
| Notification disable rate       | `notification_category_disabled` per 1 000 `notification_received`                                                                  | **Built** — counter-metric                                                                             |
| Video watch time                | per (session, `itemId`): max `watchedMs` of `video_*` progress, capped 10 min; ×0.5 when `video_started.autoplay`; ÷ viewers        | **Built** (`weighted_video_watch_minutes_per_viewer`) — context                                        |
| Time spent (context only)       | Sum valid `session_ended.durationMs` ÷ 60,000 ÷ distinct actors with valid ended intervals; invalid or over-12-hour values excluded | **Built** (`TIME_SPENT_MINUTES_PER_ACTOR`); web foreground coverage only, not total person/device time |
| Upload success rate             | `media_upload_completed` ÷ `media_upload_started`                                                                                   | **Built**                                                                                              |

The worker recomputes a **trailing 3 days** on every run rather than only yesterday, because events
arrive late by design: a client queues offline for up to 24 hours and the server accepts a `occurredAt`
up to 48 hours old. That window must exceed the accepted backdate or a late event lands in a day whose
totals were already final; `AnalyticsInvariantTest` asserts the inequality. Every write is an upsert, so
recomputing overwrites rather than accumulates and a concurrent second run is harmless.

## 7. Governance

| Rule                                                                                 | Mechanism                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The registry is the schema                                                           | `com.nexora.analytics.api.AnalyticsEventName` is the server registry and mirrors §3. `AnalyticsEventRegistryTest` asserts that every name `packages/analytics-events` can emit is registered server-side — one-directional, because the server is deliberately a superset of any one client's subset. The direction it guards is the one that loses data: a client emitting a name the server refuses |
| An unregistered event is rejected                                                    | Server returns `VALIDATION_FAILED`. No silent schema drift                                                                                                                                                                                                                                                                                                                                            |
| Adding a property is additive; removing or retyping one bumps `schemaVersion`        | `EventSchemaCompatibilityTest` with golden fixtures                                                                                                                                                                                                                                                                                                                                                   |
| Every event has a named owner and a stated purpose                                   | A column in the registry. An event nobody owns is deleted at the quarterly review                                                                                                                                                                                                                                                                                                                     |
| Unused events are deleted                                                            | Quarterly: any event with no query referencing it in 90 days goes. Collecting data we do not use is a privacy cost with no benefit                                                                                                                                                                                                                                                                    |
| No event may be added without a `../security/PRIVACY_MODEL.md` §5 data-inventory row | Reviewed by the Privacy Engineer (`CODEOWNERS` covers the registry)                                                                                                                                                                                                                                                                                                                                   |
| Cardinality budget                                                                   | No property may exceed 200 distinct values without review. `userId`-like values are never metric labels                                                                                                                                                                                                                                                                                               |
