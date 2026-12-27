# Nexora — Module Boundaries

> The contract that keeps the monolith modular. Conforms to `CANONICAL_DECISIONS.md` §4.
> Every rule here is enforced by a test that fails the build, not by convention.

---

## 1. Package shape

```
com.nexora
├── platform/                 # shared kernel — imports NO module
│   ├── id  error  security  ratelimit  pagination  event  storage
│   ├── cache  logging  observability  text  http  config  time  i18n  branding
│   └── web                   # base controller plumbing, Jackson config, ProblemMapper
│
└── <module>/                 # one package per module key
    ├── api/                  # ★ PUBLIC. The only package other modules may import.
    │   ├── <Module>Service   #   interfaces
    │   ├── dto/              #   records crossing the boundary
    │   └── event/            #   domain events
    ├── domain/               # entities, value objects, domain services, guards
    ├── infrastructure/       # repositories, adapters, external clients
    ├── web/                  # @RestController + request/response records
    └── <Module>Configuration.java
```

## 2. The four rules

| #   | Rule                                                                                               | Enforced by                                                    |
| --- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | A module may import `com.nexora.<other>.api..` and nothing else from another module                | `ModuleBoundaryArchTest#modulesMayOnlyDependOnOtherModulesApi` |
| 2   | `com.nexora.platform..` imports no module                                                          | `ModuleBoundaryArchTest#platformIsIndependent`                 |
| 3   | No JPA relationship (`@ManyToOne`, `@OneToMany`, `@OneToOne`, `@ManyToMany`) crosses a module      | `ModuleBoundaryArchTest#noCrossModuleJpaRelationships`         |
| 4   | `web` never depends on `infrastructure`; controllers go through `domain` or another module's `api` | `LayerArchTest#webMustNotAccessInfrastructure`                 |

Supporting rules in the same suite: no `System.out`/`printStackTrace`; no `java.util.Random` for
security values; no `Pattern.compile` on non-constant input; no field named `role`/`roles`/
`permissions`/`isStaff`/`verified`/`strikeCount` on a `*Request` type; guards must be pure
(no repository writes, no event publishing); every `@RestController` method carries an
authorization declaration.

## 3. Modules

`Depends on` lists only `api`-level dependencies. `Owns tables` is the authoritative table
ownership map — no other module writes those tables.

> **This table was measured, not asserted.** Until `ModuleBoundaryArchTest` was written it had never been
> checked against the source, and it disagreed with it in **32 places** — 18 dependencies the code had and the
> table did not declare, and 14 the table declared and the code did not have. Both directions are now enforced
> by `ModuleBoundaryArchTest$DeclaredMatchesActual`, so a row that drifts fails the build. Every row below is
> now a measurement: `stories`, `shortvideo`, `pages`, `events`, `recommendations` and finally `creators` are
> implemented and constrained. The last of them, `creators`, is the one to read closely — it owns **no tables at
> all**, which is why its "Owns tables" cell names none.

| Module            | Responsibility                                                                                                                        | Depends on                                                                                                                                                                                                                                                                    | Owns tables                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity`        | The account record: existence, state, contact points, verification, age band, roles, handles, registration clusters                   | —                                                                                                                                                                                                                                                                             | `identity_user`, `identity_email`, `identity_phone`, `identity_handle_history`, `identity_user_role`, `identity_age_assurance`, `identity_signup_attempt`, `identity_registration_cluster`, `identity_service_account_grant`, `identity_user_tombstone`                                                                                                                                                                                                             |
| `auth`            | Proving who you are: credentials, sessions, tokens, MFA, passkeys, OAuth, resets                                                      | `identity`, `security`, `admin`†, `users`†, `socialgraph` (invites)                                                                                                                                                                                                           | `auth_credential`, `auth_session`, `auth_refresh_token`, `auth_mfa_totp`, `auth_recovery_code`, `auth_webauthn_credential`, `auth_oauth_identity`, `auth_password_reset`, `auth_otp_challenge`, `auth_device`                                                                                                                                                                                                                                                       |
| `users`           | The user-facing façade over identity + profile + settings; onboarding state                                                           | `identity`, `notifications`                                                                                                                                                                                                                                                   | `users_onboarding_state`, `users_notification_setting`, `privacy_data_request_part`                                                                                                                                                                                                                                                                                                                                                                                 |
| `profiles`        | Profile content and its variants (personal/creator/business/organization), badges, verification                                       | `identity`, `privacy`, `socialgraph`, `media`                                                                                                                                                                                                                                 | `profiles_profile`, `profiles_link`, `profiles_badge`, `profiles_interest`                                                                                                                                                                                                                                                                                                                                                                                          |
| `privacy`         | Privacy settings and **the single visibility evaluator every read path calls**                                                        | `identity`, `socialgraph`                                                                                                                                                                                                                                                     | `privacy_settings`, `privacy_settings_change`, `privacy_consent_record`, `privacy_data_request`, `privacy_deletion_replay`                                                                                                                                                                                                                                                                                                                                          |
| `socialgraph`     | Follows, friendships, close friends, blocks, mutes, restricts, counters, mutuals, invite links                                        | `identity`, `privacy`                                                                                                                                                                                                                                                         | `socialgraph_follow`, `socialgraph_follower_daily`, `socialgraph_friend_request`, `socialgraph_friendship`, `socialgraph_close_friend`, `socialgraph_block`, `socialgraph_mute`, `socialgraph_restrict`, `socialgraph_counter`, `socialgraph_invite`, `socialgraph_invite_redemption`                                                                                                                                                                               |
| `posts`           | Posts, drafts, audiences, entities (mentions/hashtags/links), tags, polls, reposts, bookmarks                                         | `identity`, `privacy`, `socialgraph`, `media`, `moderation`, `communities`, `reactions`, `pages`, `notifications`                                                                                                                                                             | `posts_post`, `posts_media`, `posts_entity`, `posts_custom_audience_member`, `posts_tag`, `posts_poll`, `posts_poll_option`, `posts_poll_vote`, `posts_bookmark`, `posts_draft`, `posts_hashtag`, `posts_hashtag_follow`, `posts_link_preview`                                                                                                                                                                                                                      |
| `media`           | Upload tickets, asset lifecycle, variants, signed URLs, alt text                                                                      | `users` (`users.api.ExportFileSink`, so the data export carries the originals)                                                                                                                                                                                                | `media_asset`, `media_variant`, `media_upload_ticket`                                                                                                                                                                                                                                                                                                                                                                                                               |
| `comments`        | Comments, replies, comment controls, approval queue                                                                                   | `posts`, `privacy`, `socialgraph`, `identity`, `reactions`, `moderation`, `notifications`                                                                                                                                                                                     | `comments_comment`, `comments_entity`                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `reactions`       | Configurable reaction types and shard-based counters                                                                                  | `privacy` (batch profile visibility for actor lists; publishes `ReactableTarget`, `ViewerReactions`)                                                                                                                                                                          | `reactions_reaction`, `reactions_counter_shard`, `reactions_type`                                                                                                                                                                                                                                                                                                                                                                                                   |
| `feed`            | Timeline materialisation, fan-out, ranking, all feed reads                                                                            | `posts`, `socialgraph`, `privacy`, `communities`, `pages`, `moderation`, `profiles`, `featureflags`, `identity`                                                                                                                                                               | `feed_timeline_entry`, `feed_pull_author`, `feed_seen_marker`, `feed_negative_signal`, `feed_impression_cursor`, `feed_experiment_daily`, `feed_experiment_guardrail`                                                                                                                                                                                                                                                                                               |
| `stories`         | Stories, media, views, replies, reactions, expiry, archive, highlights, poll stickers                                                 | `identity`, `media`, `privacy`, `socialgraph`, `moderation`, `profiles`, `reactions`, `messaging` (story replies via `StoryReplyDelivery`, one-way)                                                                                                                           | `stories_story`, `stories_media`, `stories_view`, `stories_sticker`, `stories_highlight`, `stories_highlight_item`, `stories_poll_vote`                                                                                                                                                                                                                                                                                                                             |
| `shortvideo`      | Short-form vertical video, watch events, immersive feed                                                                               | `identity`, `media`, `privacy`, `recommendations`                                                                                                                                                                                                                             | `shortvideo_item`, `shortvideo_view`, `shortvideo_watch_event`                                                                                                                                                                                                                                                                                                                                                                                                      |
| `messaging`       | Conversations, participants, messages, receipts, requests, group admin                                                                | `identity`, `privacy`, `socialgraph`, `media`, `reactions`                                                                                                                                                                                                                    | `messaging_conversation`, `messaging_participant`, `messaging_message`, `messaging_receipt`, `messaging_reaction`, `messaging_request`                                                                                                                                                                                                                                                                                                                              |
| `notifications`   | Notification records, grouping, preferences, channel dispatch, device tokens                                                          | `socialgraph`                                                                                                                                                                                                                                                                 | `notifications_notification`, `notifications_group`, `notifications_group_actor`, `notifications_device_token`, `notifications_delivery`                                                                                                                                                                                                                                                                                                                            |
| `search`          | Indexing and querying across every searchable entity                                                                                  | `privacy`, `socialgraph`, `identity`, `moderation`, `posts`, `profiles`                                                                                                                                                                                                       | `search_document`, `search_query_log`, `search_trending`                                                                                                                                                                                                                                                                                                                                                                                                            |
| `communities`     | Communities/groups: visibility, membership, roles, rules, approval queue, bans, community moderation                                  | `identity`, `privacy`                                                                                                                                                                                                                                                         | `communities_community`, `communities_membership`, `communities_join_request`, `communities_rule`, `communities_ban`, `communities_announcement`, `communities_moderation_log`                                                                                                                                                                                                                                                                                      |
| `pages`           | Business/creator/organization pages, roles, followers, insights                                                                       | `identity`, `profiles`, `posts`                                                                                                                                                                                                                                               | `pages_page`, `pages_role`, `pages_follower`, `pages_verification_request`                                                                                                                                                                                                                                                                                                                                                                                          |
| `events`          | Events, visibility, invitations, RSVPs, reminders, discussions                                                                        | `identity`, `privacy`, `communities`                                                                                                                                                                                                                                          | `events_event`, `events_attendee`, `events_invite`, `events_cohost`                                                                                                                                                                                                                                                                                                                                                                                                 |
| `creators`        | The per-person creator dashboard: pages held, how their posts performed, daily engagement, held-comment queue, monetization readiness | `pages`, `posts` (`PagePerformance`, `CreatorContent`), `socialgraph` (`FollowerGrowth`, `SocialGraph`), `comments` (`CommentActivity`), `reactions` (`ReactionActivity`), `identity`, `auth` (`SecondFactorStatus`), `moderation` (`AccountStanding`), `media` (`MediaView`) | — (owns no tables; a read-only composition over other modules' ports)                                                                                                                                                                                                                                                                                                                                                                                               |
| `translation`     | "See translation" for posts and comments through an optional provider; owns no tables (results are a Redis TTL cache only)            | `posts` (`PostText`), `comments` (`CommentText`), `identity` (`ContentLanguagePreferences`)                                                                                                                                                                                   | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `moderation`      | Reports, cases, queues, decisions, enforcement, appeals, strikes, safety labels, policy                                               | `identity`, `privacy`, `posts`, `messaging`, `comments`, `stories`, `pages`, `communities`, `media`, `shortvideo`                                                                                                                                                             | `moderation_report`, `moderation_case`, `moderation_case_evidence`, `moderation_decision`, `moderation_appeal`, `moderation_strike`, `moderation_restriction`, `moderation_enforcement`, `moderation_safety_label`, `moderation_policy`, `moderation_queue`, `moderation_known_bad_hash`, `moderation_conflict`, `moderation_wellbeing_optout`, `moderation_exposure_ledger`, `moderation_quality_sample`, `moderation_sla_daily`, `moderation_transparency_report` |
| `security`        | Audit log, trust levels, risk signals, abuse detectors, blocklists, sensitive accounts, approvals                                     | `moderation`, `admin`†                                                                                                                                                                                                                                                        | `security_audit_event`, `security_login_event`, `security_signal`, `security_trust_override`, `security_blocklist`, `security_sensitive_account`, `security_approval`, `security_alert`                                                                                                                                                                                                                                                                             |
| `analytics`       | Event ingestion, aggregation, product metrics, dashboards                                                                             | `privacy`, `identity` (`AccountAdministration.totals`, account-state rollup)                                                                                                                                                                                                  | `analytics_event`, `analytics_actor`, `analytics_daily_metric`, `analytics_cohort`, `analytics_account_state_daily`                                                                                                                                                                                                                                                                                                                                                 |
| `recommendations` | Candidate generation, filtering, diversity, people/community/post/topic suggestions                                                   | `socialgraph`, `privacy`, `posts`, `communities`, `shortvideo`, `moderation`, `profiles`, `feed`, `reactions`, `comments`, `identity`                                                                                                                                         | `recommendations_feature`, `recommendations_candidate`, `recommendations_impression`                                                                                                                                                                                                                                                                                                                                                                                |
| `featureflags`    | Flag definitions, targeting, evaluation, runtime config, minimum app versions                                                         | —                                                                                                                                                                                                                                                                             | `featureflags_flag`, `featureflags_rule`, `featureflags_assignment`, `featureflags_config`, `featureflags_min_version`                                                                                                                                                                                                                                                                                                                                              |
| `admin`           | Staff-facing operations: user administration, staff/role management, announcements, data requests, legal holds                        | `identity`, `analytics` (`DailyMetrics`, `AccountStateSnapshots`, dashboard series)                                                                                                                                                                                           | `admin_announcement`, `admin_legal_hold`, `admin_incident`                                                                                                                                                                                                                                                                                                                                                                                                          |

`posts → notifications` and `comments → notifications` are one consumer-declared port,
`notifications.api.NotificationTextSource`: each lends the text behind a `POST` / `COMMENT` notification target so
`NotificationService` can drop a notification that matches the recipient's muted keywords. The same shape as
`users → notifications` (`NotificationPreferenceCheck`); the reverse import would close
`notifications → posts → media → users → notifications`. The text is matched and discarded, never stored.

`groups` is not a module. Groups are the concrete aggregate inside `communities`
(canonical §4). One authorization surface, one table set, one set of moderation semantics.

## 4. Dependency direction

```
                        ┌──────────────┐
                        │   platform   │  (imported by all, imports none)
                        └──────────────┘

 identity ◄── auth        identity ◄── privacy ◄── socialgraph
    ▲                          ▲            ▲
    │                          │            │
 profiles ── media         posts ───────────┤── comments ── reactions
    ▲                          ▲            │
    │                          │            │
  users                      feed ◄─── recommendations
                               ▲
              stories  shortvideo  messaging  notifications  search
                     communities     pages     events
                          ▲            ▲
                          │            │        (posts and feed both read `pages`
                       posts         posts        for page authorship — see §4)
                                     feed
                                       ▲
                                    creators ── (also reads posts; owns no tables,
                                                 depended on by nothing)
                            moderation ── security ── analytics
                                   featureflags
                                      admin   (depends on many, depended on by none)
```

No cycles. `ModuleBoundaryArchTest#noCyclesBetweenModules` asserts it, and the assertion is over
the actual import graph, not a hand-maintained list.

### Ports invert the arrow, and that is why this graph is hard to read

Three of the surprising edges above are marked †, and they are all the same thing: **a module declares the
interface it needs, and another module implements it.** The import then points from the implementer to the
declarer, which is the opposite of the direction control flows at runtime.

- `auth → users`†. `users.api.AccountSecurity` is the shape the account-lifecycle path needs — confirm a
  password, end every session — and `auth` implements it. The alternative, `users → auth`, would mean `auth`
  publishing a general "credentials and sessions" surface that any module could reach into.
- `auth → admin`† and `security → admin`†. `admin.api.AdminSessionAccess` and `admin.api.AdminAuditTrail`,
  implemented by adapters in those two modules.

The previous version of this section said "`admin` sits at the top and is depended on by nothing, which is why
it is safe for it to reach into several modules' `api` packages: it can be deleted without breaking anything
else." **That is backwards.** `admin` depends only on `identity`; `auth` and `security` depend on `admin`.
Deleting `admin` would break both of them.

**A port implemented by many modules belongs in `platform`, not in a module's `api`.** This was learned the
expensive way. `AccountErasure` and `AccountExport` lived in `users.api` and are implemented by seventeen
modules each, so seventeen modules imported `users` in order to be _called by_ it. That single decision
manufactured all four of the cycles the first run of `ModuleBoundaryArchTest` found, including
`identity ↔ users` and `identity → users → notifications → socialgraph → identity`. Moving those two
interfaces plus `AccountTombstone` to `com.nexora.platform.account` — `platform` imports nothing, so an
interface there creates no edge at all — removed 14 inverted edges and **every cycle in the graph**. The three
remaining consumer-declared ports are each implemented by exactly one module, which is why they stay where
they are.

### One acknowledged mutual pair

`privacy → socialgraph` (to evaluate `FRIENDS_OF_FRIENDS`) and `socialgraph → privacy` (to check who may
follow). `socialgraph` exposes a narrow `RelationshipQuery` port in its `api` that `privacy` consumes, while
`socialgraph` consumes `privacy`'s `PrivacyDecisionService`. Both interfaces live in `api`, the implementations
never reference each other, and the request-scoped `RelationshipSnapshot` resolves the whole thing in one
query.

### `posts ↔ moderation` is a real cycle, and this document used to deny it

This section previously listed it alongside the pair above as "an apparent cycle that is not a cycle", on the
grounds that it was "broken by having `moderation` consume `PostCreated`/`PostUpdated` events and store its own
denormalised evidence snapshot, rather than calling back into `posts`."

Half of that is true. `moderation_case_evidence` is a real snapshot and the evidence path does not call back.
But `moderation/domain/ReportableTargetResolver` imports `posts.api.PostAccess` and calls
`resolveForActor` directly, so that a reported post's visibility is decided by the reporter's own gate rather
than re-derived inside `moderation`. That is a defensible design — and it is a cycle. The same shape exists
one-way for `moderation → messaging`, which was not declared at all.

It is recorded in `ModuleBoundaryArchTest.ACKNOWLEDGED_MUTUAL_PAIRS` with this reasoning, so the cycle check
runs over everything else instead of being deleted for failing on a known case. Breaking it properly means
`moderation` resolving a report target from its own evidence snapshot, which is an open item in `TODO.md`.

### `comments ↔ moderation` and `stories ↔ moderation`: the same shape, twice more

Both appeared when comments and stories became reportable, and both are the `posts ↔ moderation` pattern
exactly: `moderation` resolves the report target through the owning module's `api` port
(`CommentAccess`, `StoryAccess`) so that visibility is decided by the reporter's own gate, while the owning
module reads safety labels back through `moderation.api.ContentSafety`.

The `comments → moderation` direction deserves a note of its own, because it was **missing** rather than new.
`ContentSafety.ContentType` has listed `COMMENT` since moderation was built, the enforcement ladder wrote
`moderation_safety_label` rows against comment ids, and nothing ever read them: `CommentService.thread`
filtered on the post's gate and on the comment's own `state`, and `state` is the _post author's_ control
(`PUBLISHED`/`HELD`/`HIDDEN`), not moderation's. So a reviewer could remove a comment, watch the case close and
the strike apply, and the comment stayed visible to every reader.

That is why this edge is not a convenience. `comments.domain.CommentSafety` is the label stage, and without it
comment removal does not exist. The cost of having it is a declared cycle; the cost of not having it was a
moderation console that reported outcomes it had not achieved.

`stories → moderation` needed nothing new — `StoryVisibility` has consulted `ContentSafety` since stories were
built, and §3 already declared it. Only the intake direction was added.

The staff content browser (`GET /moderation/content/{type}`) added **no edge**. It reads each type through a
narrow list port in the owning module's `api` package — `PostStaffListing`, `CommentStaffListing`,
`ShortVideoStaffListing`, `StoryStaffListing`, `PageStaffListing`, `CommunityStaffListing` — over the
`moderation → posts / comments / shortvideo / stories / pages / communities` edges the lookup already declared.
Each port returns metadata only (no body, caption, name or media id) and is ungated, like the `*CaseSnapshots`
ports; moderation gates the route. None of the six modules imports anything new.

### `posts ↔ communities`: the direction was corrected rather than broken

The table above used to say `communities → posts` and say nothing about the reverse. That was wrong in a
way worth recording, because it was wrong on the strength of an integration that had only ever been
planned: `communities` imported nothing from `posts` at all, and never had. The declared dependency
described an intention.

Community posting needs the opposite direction. `posts` consumes `communities.api.CommunityAccess` for
three things it cannot answer itself — whether a community admits a viewer (`canReadContent`, the container
stage of the visibility pipeline), whether an author may write into it (`isActiveMember` plus `isBanned`),
and the community's post counter. So the table now reads `posts → communities`, and `communities` no longer
claims a dependency it does not have.

**This is a real one-way dependency, not a broken cycle**, and keeping it one-way is a constraint on future
work rather than a fact about the present:

- `communities` must not import from `posts`. The tempting reason to is the post counter — a
  `PostCreated` consumer in `communities` could own it, which reads as cleaner. It was rejected because
  registering for that event means importing `com.nexora.posts.api.PostCreated` for its `TYPE` constant,
  which would close the cycle. `CommunityAccess.adjustPostCount` exists instead, and rule 3 explicitly
  permits a cross-module write through the other module's `api`.
- `ModuleBoundaryArchTest#noCyclesBetweenModules` asserts this over the actual import graph, so the
  constraint is enforced rather than merely documented. If somebody adds the import, the build fails.

  That sentence was written before the test existed and was therefore false when written. It is true now.

### `feed → profiles`, and `recommendations → moderation | posts | profiles`: interests and reach limits

Four one-way edges, each through an `api` port and none returning:

- **`feed → profiles`** — `InterestProfile.impliedHashtags`, the hashtags a viewer's chosen interests cover.
  The ranker's `userInterest` term is a tag overlap, because posts carry hashtags and no topic assignment, so
  an interest only reaches ranking through the tags it is defined to cover (`InterestHashtags`).
- **`recommendations → profiles`** — the interest vocabulary and the viewer's chosen topics, for
  `recommendations.topics`.
- **`recommendations → posts`** — `HashtagFollows.followedAmong`, so a topic whose tags the viewer already
  follows is suggested first.
- **`recommendations → moderation`** — `ReachLimits`, checked live on every serve: a reach-limited profile is
  not suggested as a person or creator, a reach-limited community is not suggested, and a reach-limited post or
  short video is not recommended.
  `feed` already depended on `moderation` for labels and now also reads `ReachLimits` through the same edge.

`profiles`, `posts` and `moderation` import nothing from `feed` or `recommendations`, so
`ModuleBoundaryArchTest#noCyclesBetweenModules` has nothing to find. Handle changes live in `auth`
(`HandleChangeService`), not `users`, for the same reason: they raise `auth.api.SecurityEvents`, and `auth`
already depends on `users` — a `users → auth` edge would have been a cycle. The change also raises
`identity.api.IdentityEvents.HandleChanged` (ids only), which `search` consumes over its existing `search →
identity` edge to rewrite the account's people-search document.

### `feed → featureflags`, and `feed → posts` carrying impressions

- **`feed → featureflags`** — `FeatureFlags.isEnabled` buckets a viewer into the personalised-ranking variant
  (the evaluator's own per-account bucketing; feed adds none), and `FlagAutomation.disableAutomatically` is the
  guardrail's off switch, audited as the system actor. `featureflags` depends on nothing, so the edge closes no
  cycle. `FlagAutomation` can only turn a flag off, and refuses kill switches.
- **`feed → posts` (`PostImpressionSink`)** — the existing edge, one more port. `feed` owns `feed_seen_marker`
  and pushes counted impressions into `posts_post.impression_count`; `posts` never reads feed's table, which
  would need the reverse edge.

### `feed → identity`: Discover's reading-language preference

- **`feed → identity`** (V1073) — `ContentLanguagePreferences.of(viewer)` is read once per Discover page, and
  `ContentLanguages.primarySubtag` reduces a post's `language` tag (`hi-IN`) to the code the viewer listed
  (`hi`). `DiscoverRanker` v2 multiplies a matching post's score; nothing is excluded. A narrow port rather than
  `AccountDirectory`, which every module hydrates and which does not carry the languages. `identity` imports
  nothing, so the edge closes no cycle.

### RECOMMENDATIONS: recommended posts, and `recommendations → feed | reactions | comments | identity`

Recommended posts (brief §48) live in `recommendations` (`PostCandidateGenerator`) and are served two ways:
`GET /recommendations/posts` (ids with reasons) and `GET /feed/discover` (hydrated). The second is the
interesting one for boundaries, because Discover is a `feed` surface and `recommendations` must stay at the
leaf of the graph.

- **`recommendations → feed`** — a port `feed` declares and does not implement: `feed.api.DiscoverCandidates`.
  `recommendations.domain.RecommendedDiscoverCandidates` implements it; `FeedService` looks it up through an
  `ObjectProvider` and imports nothing from `recommendations`. With no bean, a `null` answer (switched off by
  `nexora.recommendations.posts.enabled`) or an exception, Discover serves its own velocity window — the
  exception case logged and counted as `nexora.feed.discover.fallback`. The implementation runs in its own
  read-only transaction (`REQUIRES_NEW`) so a failure inside it cannot mark the feed's transaction
  rollback-only and take the fallback page down with it. The same edge carries `feed.api.FeedNegativeSignals`:
  the viewer's hidden posts and authors, their "not interested" authors inside feed's 90-day window, and the
  one write — a `POSTS` dismissal records feed's `NOT_INTERESTED` (gated through `PostAccess`), so both
  surfaces honour it.
- **`recommendations → reactions`, `→ comments`** — `ReactedPosts` / `CommentedPosts`: the viewer's own
  recently engaged post ids, ids only. Their hashtags are resolved through
  `posts.api.PostCandidates.publicHashtagsOf`, which reads **public** posts only, so engaging with a
  friends-only post never turns its content into an input.
- **`recommendations → identity`** — `ContentLanguagePreferences`, the same soft language boost Discover v2 has.
- `posts` gained four candidate reads (`publicPostsByAuthors`, `publicPostsWithHashtags`, `publicCommunityPosts`,
  `publicHashtagsOf`), each selecting published, live, `PUBLIC` originals in the query; `socialgraph` gained
  `restrictedByOwnerAmong` (whom the viewer restricted, one query).

Personalisation is decided by `privacy.api.TelemetryConsent` for `ConsentPurpose.PERSONALISATION` (the one
enforcement path for `privacy.data.personalised_recommendations`, never for a minor); refused, the page is global
candidates ranked by velocity and content language. None of `feed`, `reactions`, `comments` or `identity` imports
`recommendations`, which is still depended on by nothing.

### `posts → pages` and `feed → pages`: two one-way edges added for page authorship

Publishing as a page (`posts_post.author_page_id`, written since `V1022`) needs `posts` to answer two
questions it does not own, and needs `feed` to answer a third:

- **may this account publish as this page?** `PageAccess.publishAs`, which returns an enum rather than a
  boolean. The distinction matters because `pages` owes the caller three different refusals — a draft page
  is a `404` because its existence is secret, a visible page the caller holds no publish role on is a `403`,
  and a page the caller _can_ publish from but which is not published is a field-shaped `400` naming the
  state. A boolean forced `posts` to re-derive which of the three it was, from data the port deliberately
  does not export, and that re-derivation would be a second copy of the rule.
- **what is this page called?** `PageAccess.summary` / `summaries`, for the byline. Writing the batch caller
  found that those two methods disagreed about an unpublished page — `summary` filtered on public visibility
  and `summaries` did not — which would have shown a page's name in a feed and no name at all on the same
  post's own screen. Fixed in `pages`, because the contract the port documented was the correct one.
- **who receives it?** `PageAccess.followerIds`, for fan-out. A page post goes to the _page's_ followers;
  falling through to the ordinary path would deliver a brand's announcement to the personal followers of
  whichever employee pressed publish, and to none of the page's own audience.

Both edges are one-way and must stay that way: `pages` imports nothing from `posts` or `feed`, so
`ModuleBoundaryArchTest#noCyclesBetweenModules` has no cycle to find. The constraint on future work is the
same shape as the `communities` one above — a page's post count is served by `PostPerformance`, a port in
`posts`, rather than by a `PostCreated` consumer inside `pages`, because registering for that event would mean
importing `com.nexora.posts.api.PostCreated` for its `TYPE` constant and closing the cycle.

### `creators`: a module that owns no tables

`creators` is the only module in the table with an empty "Owns tables" cell, and that is the point of it. The
question it answers — "how are my pages doing?" — is about a _person_, and the answer spans two modules:
`pages` holds the role model and knows nothing about engagement, `posts` holds the engagement and knows nothing
about roles. A dashboard living in either would have to read the other's tables, which rule 1 forbids.

So the join happens in a third module that reads both through their ports and writes nothing. It sits at the
leaf of the graph like `recommendations`: nothing depends on it, so the entire creator surface can be
extracted, replaced or switched off without touching anything upstream.

## 5. How modules talk

Three mechanisms, in order of preference.

### 5.1 Synchronous, through the other module's `api` interface

For reads a request cannot proceed without.

```java
// posts/domain/PostReadService.java
private final PrivacyDecisionService privacy;   // com.nexora.privacy.api
private final RelationshipQuery relationships;  // com.nexora.socialgraph.api

public Optional<PostView> read(Principal viewer, UUID postId) {
    PostEntity post = repository.findById(postId).orElse(null);
    return privacy.canView(viewer, PrivacyTarget.post(post)).isAllowed()
        ? Optional.of(projection.of(post, viewer))
        : Optional.empty();       // controller turns empty into 404
}
```

### 5.2 Asynchronous, via a domain event

For anything the originating transaction should not wait for: fan-out, indexing, notifications,
analytics, moderation heuristics, counter maintenance.

```java
// posts/domain/PostCreateService.java  — one transaction
@Transactional
public PostView create(Principal author, CreatePostCommand cmd) {
    PostEntity post = repository.save(PostEntity.from(author, cmd));
    outbox.append(new PostCreated(post.id(), author.userId(), post.audience(), post.createdAt()));
    return projection.of(post, author);
}
```

### 5.3 A shared read model owned by the consumer

When a module needs another module's data on a hot path, it keeps its own denormalised copy, built
from events, and owns that table. `feed_timeline_entry` holds `authorId` and `createdAt` copied
from `posts`; `search_document` holds a text projection; `moderation_case_evidence` holds a content
snapshot. The copy is explicitly a copy, with a `sourceEventId`, and a reconciliation job that
compares it against the owner periodically and reports drift.

What is **never** allowed: a module reading another module's table directly, whether by JPA, native
SQL, or a view. `SchemaOwnershipTest` parses every `@Table`, `@Query(nativeQuery = true)`, and
JdbcTemplate string literal in the codebase and asserts the table prefix matches the owning
module's prefix.

## 6. Extraction readiness

A module is extractable when all six hold. The checklist is a real gate, not a wish.

| Criterion                                                                       | How we verify                                                                                                                                                                  |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. No inbound dependency except through `api`                                   | `ModuleBoundaryArchTest`                                                                                                                                                       |
| 2. No cross-module FK into or out of its tables                                 | `SchemaOwnershipTest` reads `information_schema.table_constraints` against the migrated schema in a Testcontainer and asserts every FK has both ends in the same module prefix |
| 3. Every cross-module read is either an `api` call or an event-built read model | Code review + `SchemaOwnershipTest`                                                                                                                                            |
| 4. Its tables are cleanly separable                                             | `pg_dump --table='<prefix>_*'` produces a self-contained dump; asserted by a nightly job in staging                                                                            |
| 5. Its `api` interfaces are network-shaped                                      | No `Stream`, no lazy JPA proxy, no `Optional<Entity>` crossing the boundary — only records and primitives. `ApiSurfaceArchTest` enforces it                                    |
| 6. Its events are versioned                                                     | Every event has `schemaVersion`; `EventSchemaCompatibilityTest` keeps golden JSON fixtures per version                                                                         |

Current extraction readiness, honestly assessed:

| Module          | Ready  | Blocker                                                                                                                                                            |
| --------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `media`         | Yes    | — (the most natural first extraction: separate scaling, ffmpeg CPU profile, no inbound sync calls)                                                                 |
| `search`        | Yes    | —                                                                                                                                                                  |
| `notifications` | Yes    | —                                                                                                                                                                  |
| `analytics`     | Yes    | —                                                                                                                                                                  |
| `messaging`     | Yes    | — (already deployed separately for realtime)                                                                                                                       |
| `feed`          | Nearly | Reads `posts` synchronously during hydration; needs a batch `PostBatchQuery` port, which is planned                                                                |
| `moderation`    | Nearly | Depends on the same audit table as `security`; extract them together                                                                                               |
| Everything else | No     | Deliberately. `identity`/`auth`/`privacy`/`socialgraph` are the core and should stay together — splitting the authorization core is how you get authorization bugs |

Extraction only happens when `adr/0010-microservice-extraction-criteria.md` conditions are met and
a measured bottleneck exists. "Microservices scale" is not a reason.

## 7. Adding a module

1. Add the key to `CANONICAL_DECISIONS.md` §4 and to this document.
2. Create `com.nexora.<module>/{api,domain,infrastructure,web}` and `<Module>Configuration`.
3. Add the table prefix to `SchemaOwnershipTest`'s ownership map.
4. Write the Flyway migration with the prefix; cross-module references are bare `uuid` with a
   comment naming the logical owner.
5. Declare the module in `docs/api/API_SPEC.md` if it exposes endpoints, and add permissions to
   `docs/security/RBAC_MATRIX.md` §3.
6. Add events to `docs/architecture/EVENT_CATALOG.md`.
7. `./mvnw -pl backend/api test -Dtest='*ArchTest'` must pass before the PR is reviewable.
