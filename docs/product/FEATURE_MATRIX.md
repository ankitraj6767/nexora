# Nexora — Feature Matrix

> Module names come from `CANONICAL_DECISIONS.md` §4. Phases from `../ROADMAP.md`.
>
> **This document lags the implementation, and `../../TODO.md` is authoritative on status.** It was written
> at the start of Phase 1, when "almost everything is `Planned`" was accurate, and most sections were never
> revised as modules were built — so a `Planned` row below may well be shipped and tested. Section 8
> (messaging) has been brought up to date; treat the others as a statement of scope and priority rather than
> of progress until each is revised the same way.
>
> Saying so here is cheaper than leaving a reader to discover it. A status table that is confidently wrong is
> worse than one that admits which parts of it are stale.

**Status values**

| Value         | Meaning                                                                            |
| ------------- | ---------------------------------------------------------------------------------- |
| `Implemented` | Built, tested, authorized, documented — passes the quality gate in `../ROADMAP.md` |
| `Partial`     | Some surfaces or states done; **not** shippable                                    |
| `Planned`     | Designed and scheduled in a named phase                                            |
| `Not started` | Acknowledged, not designed                                                         |
| `—`           | Deliberately not applicable to that client                                         |

**Platform columns**: W = web, M = mobile (Flutter), A = admin, CS = creator studio.
`○` = not applicable · `●` = in scope for that platform.

---

## 1. Foundation

| Feature                                                                              | W   | M   | A   | CS  | Module         | Pri | Phase | Status    |
| ------------------------------------------------------------------------------------ | --- | --- | --- | --- | -------------- | --- | ----- | --------- |
| Monorepo, shared packages, design tokens                                             | ●   | ●   | ●   | ●   | —              | P0  | 1     | `Planned` |
| Error envelope + error-code catalogue                                                | ●   | ●   | ●   | ●   | `platform`     | P0  | 1     | `Planned` |
| Correlation ids end to end                                                           | ●   | ●   | ●   | ●   | `platform`     | P0  | 1     | `Planned` |
| Structured JSON logging + redaction                                                  | ○   | ○   | ○   | ○   | `platform`     | P0  | 1     | `Planned` |
| Metrics, tracing, health endpoints                                                   | ○   | ○   | ○   | ○   | `platform`     | P0  | 1     | `Planned` |
| UUIDv7 ids + signed cursors                                                          | ●   | ●   | ●   | ●   | `platform`     | P0  | 1     | `Planned` |
| Rate limiting (composite keys, trust-aware)                                          | ○   | ○   | ○   | ○   | `platform`     | P0  | 1     | `Planned` |
| Transactional outbox + idempotent consumers                                          | ○   | ○   | ○   | ○   | `platform`     | P0  | 1     | `Planned` |
| Object-storage abstraction (S3 + local)                                              | ○   | ○   | ○   | ○   | `platform`     | P0  | 1     | `Planned` |
| Module-boundary enforcement (ArchUnit)                                               | ○   | ○   | ○   | ○   | —              | P0  | 1     | `Planned` |
| Docker Compose local stack                                                           | ○   | ○   | ○   | ○   | —              | P0  | 1     | `Planned` |
| CI: lint, test, build, security scan                                                 | ○   | ○   | ○   | ○   | —              | P0  | 1     | `Planned` |
| i18n scaffolding (en, hi) + RTL support                                              | ●   | ●   | ●   | ●   | `platform`     | P0  | 1     | `Planned` |
| Feature flags + runtime config                                                       | ●   | ●   | ●   | ●   | `featureflags` | P1  | 1     | `Planned` |
| App-version floor negotiation (`426`)                                                | ○   | ●   | ○   | ○   | `featureflags` | P0  | 1     | `Planned` |
| Design system + light/dark/system themes                                             | ●   | ●   | ●   | ●   | —              | P0  | 1     | `Planned` |
| Accessibility baseline (contrast, semantics, keyboard, dynamic text, reduced motion) | ●   | ●   | ●   | ●   | —              | P0  | 1–2   | `Planned` |

## 2. Authentication and identity

Status values: `API done` means the endpoint exists, is reachable, and is covered by
`scripts/smoke-auth.sh`; no client consumes it yet, because no client exists. `Planned` and
`Not started` mean no code.

| Feature                                                | W   | M   | A   | CS  | Module            | Pri | Phase | Status                                                                                                                                               |
| ------------------------------------------------------ | --- | --- | --- | --- | ----------------- | --- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Email/password signup + login                          | ●   | ●   | ●   | ○   | `auth`            | P0  | 1     | `API done`                                                                                                                                           |
| Email verification                                     | ●   | ●   | ○   | ○   | `identity`        | P0  | 1     | `API done`                                                                                                                                           |
| Phone OTP signup + verification                        | ●   | ●   | ○   | ○   | `identity`        | P0  | 1     | `Planned` — schema and `OtpService` support it; no code path                                                                                         |
| Argon2id hashing                                       | ○   | ○   | ○   | ○   | `auth`            | P0  | 1     | `API done` — parameters stored per hash, rehash on login                                                                                             |
| Breached-password corpus check                         | ○   | ○   | ○   | ○   | `auth`            | P0  | 2     | `Not started` — local deny-list only; no external corpus                                                                                             |
| Short access token + rotating refresh, reuse detection | ●   | ●   | ●   | ○   | `auth`            | P0  | 1     | `API done` — replay revokes the family, verified                                                                                                     |
| Session list, per-device revoke, logout all            | ●   | ●   | ●   | ○   | `auth`            | P0  | 1     | `API done`                                                                                                                                           |
| Login history + new-device alerts                      | ●   | ●   | ●   | ○   | `auth`/`security` | P0  | 1     | `API done` — alert email sent via the `log` provider locally                                                                                         |
| Password reset                                         | ●   | ●   | ○   | ○   | `auth`            | P0  | 1     | `API done`                                                                                                                                           |
| Change password                                        | ●   | ●   | ○   | ○   | `auth`            | P0  | 1     | `API done`                                                                                                                                           |
| Change email / phone                                   | ●   | ●   | ○   | ○   | `identity`        | P0  | 1     | `Planned`                                                                                                                                            |
| TOTP MFA + recovery codes                              | ●   | ●   | ●   | ○   | `auth`            | P0  | 1     | `API done`                                                                                                                                           |
| Step-up re-authentication                              | ●   | ●   | ●   | ○   | `auth`            | P0  | 1     | `API done`                                                                                                                                           |
| Staff MFA enforcement                                  | ○   | ○   | ●   | ○   | `auth`            | P0  | 1     | `API done` for TOTP roles. `TRUST_SAFETY_ADMIN`, `ADMIN` and `SUPER_ADMIN` require WebAuthn and are therefore **currently unusable** — see `TODO.md` |
| Account recovery (manual, two-person)                  | ○   | ○   | ●   | ○   | `admin`           | P0  | 2     | `Planned`                                                                                                                                            |
| Google OAuth                                           | ●   | ●   | ○   | ○   | `auth`            | P1  | 3     | `Not started` — flag false, endpoint returns `501`, clients hide the button                                                                          |
| Apple Sign In                                          | ●   | ●   | ○   | ○   | `auth`            | P1  | 3     | `Not started` — as above                                                                                                                             |
| Passkeys / WebAuthn                                    | ●   | ●   | ●   | ○   | `auth`            | P1  | 3     | `Not started` — table exists, no flow                                                                                                                |
| Trust levels (T0–T3, TR)                               | ○   | ○   | ●   | ○   | `security`        | P0  | 2     | `Partial` — `T0`/`T1` derived from account state; the full signal set is not computed                                                                |
| Registration clustering                                | ○   | ○   | ●   | ○   | `identity`        | P1  | 2     | `Partial` — `identity_signup_attempt` is written on every attempt; no clustering job                                                                 |

## 3. Profiles, onboarding, privacy

| Feature                                                   | W   | M   | A   | CS  | Module     | Pri | Phase | Status                                                                                                 |
| --------------------------------------------------------- | --- | --- | --- | --- | ---------- | --- | ----- | ------------------------------------------------------------------------------------------------------ |
| 15-step onboarding with skip logic                        | ●   | ●   | ○   | ○   | `users`    | P0  | 2     | `Planned`                                                                                              |
| Profile: bio, location, pronouns, workplace, education    | ●   | ●   | ○   | ○   | `profiles` | P0  | 2     | `API done` — read and self-edit, field-level gated                                                     |
| Profile: avatar and cover images                          | ●   | ●   | ○   | ○   | `profiles` | P0  | 2     | `Planned` — columns exist; needs the `media` module                                                    |
| Handle availability + confusable-skeleton rejection       | ●   | ●   | ●   | ○   | `identity` | P0  | 2     | `API done`                                                                                             |
| Handle change + change history                            | ●   | ●   | ●   | ○   | `identity` | P0  | 2     | `Planned` — `identity_handle_history` exists, no endpoint                                              |
| Profile variants (personal/creator/business/organization) | ●   | ●   | ●   | ●   | `profiles` | P1  | 5     | `Planned`                                                                                              |
| Interests + languages                                     | ●   | ●   | ○   | ○   | `profiles` | P1  | 2     | `Planned`                                                                                              |
| Badges + verification display                             | ●   | ●   | ●   | ○   | `profiles` | P2  | 5     | `Not started`                                                                                          |
| Highlights                                                | ●   | ●   | ○   | ○   | `profiles` | P2  | 4     | `Not started`                                                                                          |
| **Privacy settings (31 controls, one screen)**            | ●   | ●   | ○   | ○   | `privacy`  | P0  | 2     | `API done` — sparse PATCH, explicit-key tracking, change history                                       |
| **Backend visibility evaluator (single implementation)**  | ○   | ○   | ○   | ○   | `privacy`  | P0  | 2     | `API done` — verified by `scripts/smoke-privacy.sh`. Label/age stage is a no-op until moderation lands |
| Notification preferences (granular)                       | ●   | ●   | ○   | ○   | `users`    | P0  | 2     | `Planned` — permission granted, no endpoint. Today the per-pair budget is the only volume control      |
| Protective minor defaults                                 | ○   | ○   | ●   | ○   | `privacy`  | P0  | 2     | `API done` — applied in `PrivacySetting.defaultFor`; unknown age resolves as minor                     |
| Data export                                               | ●   | ●   | ●   | ○   | `privacy`  | P0  | 2     | `Planned`                                                                                              |
| Account deactivation                                      | ●   | ●   | ○   | ○   | `identity` | P0  | 2     | `Planned`                                                                                              |
| Account deletion (9-step saga)                            | ●   | ●   | ●   | ○   | `privacy`  | P0  | 2     | `Planned`                                                                                              |
| Consent records + regional profiles                       | ●   | ●   | ●   | ○   | `privacy`  | P0  | 2     | `Planned`                                                                                              |
| Contact discovery (hashed)                                | ●   | ●   | ○   | ○   | `identity` | P1  | 2     | `Planned`                                                                                              |

## 4. Social graph

| Feature                                   | W   | M   | A   | CS  | Module        | Pri | Phase | Status                                                                                                                                                                                 |
| ----------------------------------------- | --- | --- | --- | --- | ------------- | --- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Follow / unfollow                         | ●   | ●   | ●   | ●   | `socialgraph` | P0  | 2     | `API done` — incl. approval-required and churn refusal                                                                                                                                 |
| Follow approval mode                      | ●   | ●   | ○   | ○   | `socialgraph` | P1  | 2     | `API done` — a PENDING edge grants no visibility, and the request queue, approve and reject exist so the setting restricts followers rather than blocking all of them                  |
| Friend request lifecycle                  | ●   | ●   | ●   | ○   | `socialgraph` | P0  | 2     | `API done` — send, accept, decline, cancel, unfriend; a reciprocal send completes the friendship; a decline starts a 30-day cooldown reported with the same code as a settings refusal |
| Friends list (own and others')            | ●   | ●   | ○   | ○   | `socialgraph` | P1  | 2     | `API done` — gated by `FRIENDS_LIST_VISIBILITY`; hidden is 403, never an empty array                                                                                                   |
| Followers / following lists               | ●   | ●   | ○   | ○   | `socialgraph` | P1  | 2     | `Planned` — the settings that gate them are enforced on the counts; the list endpoints do not exist                                                                                    |
| Close friends                             | ●   | ●   | ○   | ○   | `socialgraph` | P1  | 2     | `API done` — requires an existing friendship; an unfriend drops the grant, so a CLOSE_FRIENDS post cannot outlive the friendship it depended on                                        |
| **Block (bidirectional, edge cascade)**   | ●   | ●   | ●   | ○   | `socialgraph` | P0  | 2     | `API done` — destroys follow, friendship and close-friend edges; verified                                                                                                              |
| Block list (see and undo your own blocks) | ●   | ●   | ○   | ○   | `socialgraph` | P0  | 2     | `API done` — required, not a convenience: a blocked profile 404s for the blocker too, so this is the only surface that can name someone you blocked                                    |
| Block fan-out across content surfaces     | ●   | ●   | ●   | ○   | `socialgraph` | P0  | 2     | `Planned` — needs posts, comments, messaging, search                                                                                                                                   |
| Mute (user)                               | ●   | ●   | ○   | ○   | `socialgraph` | P1  | 2     | `API done` — incl. timed expiry honoured in the query, no cleanup job needed                                                                                                           |
| Mute (keyword)                            | ●   | ●   | ○   | ○   | `socialgraph` | P1  | 2     | `Partial` — stored and queryable; no content filter consumes it yet                                                                                                                    |
| Restrict                                  | ●   | ●   | ○   | ○   | `socialgraph` | P1  | 2     | `Partial` — set and read, and deliberately never reported over the API; the comment-hold behaviour needs the comments module                                                           |
| Limit interactions (7-day)                | ●   | ●   | ○   | ○   | `socialgraph` | P1  | 2     | `Planned`                                                                                                                                                                              |
| Mutual friends / followers                | ●   | ●   | ○   | ○   | `socialgraph` | P1  | 2     | `API done` — SQL intersection, capped at 100; computed only when FRIENDS_OF_FRIENDS decides                                                                                            |
| Counters + nightly reconciliation         | ○   | ○   | ●   | ○   | `socialgraph` | P0  | 2     | `Partial` — counts are correct but computed live; the denormalised table and reconciliation job are not built                                                                          |
| Follow-churn + spam brakes                | ○   | ○   | ●   | ○   | `socialgraph` | P1  | 2     | `API done` — 2 cycles per pair per 7 days, upserted atomically                                                                                                                         |

## 5. Content and media

| Feature                                                       | W   | M   | A   | CS  | Module          | Pri | Phase | Status                                                                                                          |
| ------------------------------------------------------------- | --- | --- | --- | --- | --------------- | --- | ----- | --------------------------------------------------------------------------------------------------------------- |
| Text posts                                                    | ●   | ●   | ●   | ●   | `posts`         | P0  | 2     | `API done` — plain text only; create, read, edit in window, soft delete                                         |
| Image posts + galleries                                       | ●   | ●   | ●   | ●   | `posts`/`media` | P0  | 2     | `Planned`                                                                                                       |
| Per-post audience (6 values incl. CUSTOM)                     | ●   | ●   | ○   | ●   | `posts`         | P0  | 2     | `API done` — all six enforced, narrowest-wins against the account ceiling; verified by `scripts/smoke-posts.sh` |
| Reply settings per post                                       | ●   | ●   | ○   | ●   | `posts`         | P0  | 2     | `API done` — computed server-side into `canReply`; no reply endpoint yet, so it gates nothing                   |
| Mentions, hashtags, links as entity spans                     | ●   | ●   | ○   | ●   | `posts`         | P0  | 2     | `API done` — code-point offsets; a declined mention stays plain text and notifies nobody                        |
| Alt text                                                      | ●   | ●   | ○   | ●   | `media`         | P0  | 2     | `Planned`                                                                                                       |
| Premium composer (autosave, reorder, progress, retry, cancel) | ●   | ●   | ○   | ●   | `posts`         | P0  | 2     | `Planned`                                                                                                       |
| Signed-URL upload pipeline                                    | ●   | ●   | ○   | ●   | `media`         | P0  | 2     | `Planned`                                                                                                       |
| Image variants + blurhash                                     | ○   | ○   | ○   | ○   | `media`         | P0  | 2     | `Planned`                                                                                                       |
| Edit / delete / archive / pin                                 | ●   | ●   | ●   | ●   | `posts`         | P0  | 2     | `Planned`                                                                                                       |
| Bookmarks                                                     | ●   | ●   | ○   | ○   | `posts`         | P1  | 4     | `Planned`                                                                                                       |
| Repost / quote                                                | ●   | ●   | ○   | ●   | `posts`         | P1  | 4     | `Planned`                                                                                                       |
| Polls                                                         | ●   | ●   | ○   | ●   | `posts`         | P1  | 4     | `Planned`                                                                                                       |
| Link previews (SSRF-hardened)                                 | ●   | ●   | ○   | ●   | `posts`         | P1  | 4     | `Planned`                                                                                                       |
| Video posts + HLS transcode                                   | ●   | ●   | ●   | ●   | `media`         | P2  | 4     | `Not started`                                                                                                   |
| GIF support                                                   | ●   | ●   | ○   | ●   | `posts`         | P2  | 4     | `Not started`                                                                                                   |
| Location posts (coarse)                                       | ●   | ●   | ○   | ●   | `posts`         | P2  | 4     | `Not started`                                                                                                   |
| Feeling / activity                                            | ●   | ●   | ○   | ○   | `posts`         | P2  | 4     | `Not started`                                                                                                   |
| Scheduled posts                                               | ●   | ○   | ○   | ●   | `creators`      | P2  | 5     | `Not started`                                                                                                   |
| Malware scanning (ClamAV)                                     | ○   | ○   | ○   | ○   | `media`         | P1  | 2     | `Planned`                                                                                                       |
| Image-bomb / polyglot guard                                   | ○   | ○   | ○   | ○   | `media`         | P0  | 2     | `Planned`                                                                                                       |

## 6. Engagement

| Feature                                    | W   | M   | A   | CS  | Module      | Pri | Phase | Status                                                                                                             |
| ------------------------------------------ | --- | --- | --- | --- | ----------- | --- | ----- | ------------------------------------------------------------------------------------------------------------------ |
| Reactions (6 configurable types)           | ●   | ●   | ●   | ○   | `reactions` | P0  | 2     | `API done` — idempotent PUT; types are rows, not an enum, so adding one is not a deploy                            |
| Sharded reaction counters                  | ○   | ○   | ○   | ○   | `reactions` | P0  | 2     | `API done` — 16 shards keyed by `actor_id % 16`; reconciliation job not built                                      |
| Comments + replies (depth 3)               | ●   | ●   | ●   | ●   | `comments`  | P0  | 2     | `API done` — denormalised thread root, so a thread is one indexed scan                                             |
| Comment sorting (4 modes)                  | ●   | ●   | ○   | ○   | `comments`  | P1  | 2     | `Partial` — oldest-first only (a thread read newest-first is incoherent); the indexes for the other three exist    |
| Comment controls + approval queue          | ●   | ●   | ○   | ●   | `comments`  | P1  | 2     | `API done` — who-can-comment, hold-for-review, keyword list; a held comment is created and labelled, never dropped |
| Hide / delete others' comments on own post | ●   | ●   | ○   | ●   | `comments`  | P1  | 2     | `API done` — hiding is silent to the commenter by design                                                           |
| Pin a comment on own post                  | ●   | ●   | ○   | ●   | `comments`  | P1  | 2     | `Planned` — column exists and orders the thread; no endpoint sets it                                               |
| Comment reactions                          | ●   | ●   | ○   | ○   | `reactions` | P1  | 2     | `API done` — gated on both the comment and its post being visible                                                  |
| Optimistic UI + rollback                   | ●   | ●   | ○   | ○   | —           | P0  | 2     | `Planned`                                                                                                          |
| Share dialog + copy link                   | ●   | ●   | ○   | ○   | `posts`     | P1  | 2     | `Planned`                                                                                                          |
| Not interested / hide (negative feedback)  | ●   | ●   | ○   | ○   | `feed`      | P0  | 2     | `Planned`                                                                                                          |

## 7. Feeds and discovery

| Feature                                                     | W   | M   | A   | CS  | Module            | Pri | Phase | Status                                                                                                                                             |
| ----------------------------------------------------------- | --- | --- | --- | --- | ----------------- | --- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home feed (ranked)                                          | ●   | ●   | ○   | ○   | `feed`            | P0  | 2     | `Planned`                                                                                                                                          |
| Following feed (chronological)                              | ●   | ●   | ○   | ○   | `feed`            | P0  | 2     | `API done` — strictly reverse-chronological and never reordered; reports `rankingVersion: 0` so a metric shift cannot be misattributed to weights  |
| Friends feed                                                | ●   | ●   | ○   | ○   | `feed`            | P0  | 2     | `API done` — friends only, also unranked                                                                                                           |
| Home feed (ranked, hybrid fan-out)                          | ●   | ●   | ●   | ○   | `feed`            | P0  | 2     | `API done` — write fan-out below the threshold, read-time pull above it, driven by the outbox drain worker                                         |
| Transactional outbox + drain worker                         | ○   | ○   | ●   | ○   | `platform`        | P0  | 2     | `API done` — at-least-once, `FOR UPDATE SKIP LOCKED`, bounded retries, idempotent handlers                                                         |
| Not interested / hide post / hide author                    | ●   | ●   | ○   | ○   | `feed`            | P1  | 2     | `API done` — real effect: hard filters before ranking, plus a repetition penalty. Hide-topic returns 501 rather than pretending                    |
| Communities feed                                            | ●   | ●   | ○   | ○   | `feed`            | P1  | 5     | `Planned`                                                                                                                                          |
| Discover feed                                               | ●   | ●   | ○   | ○   | `feed`            | P1  | 6     | `Planned`                                                                                                                                          |
| Hybrid fan-out + threshold                                  | ○   | ○   | ●   | ○   | `feed`            | P0  | 2     | `Planned`                                                                                                                                          |
| Heuristic ranker + chronological fallback                   | ○   | ○   | ●   | ○   | `feed`            | P0  | 2     | `Planned`                                                                                                                                          |
| Feed-composition floor (≥70% followed)                      | ○   | ○   | ●   | ○   | `feed`            | P0  | 2     | `Partial` — measured and reported per page, and breaches are logged; there is nothing to dilute the feed yet because recommendations are not built |
| Cursor pagination everywhere                                | ●   | ●   | ●   | ●   | `platform`        | P0  | 1     | `Planned`                                                                                                                                          |
| Impression reporting                                        | ●   | ●   | ○   | ○   | `feed`            | P1  | 2     | `Planned`                                                                                                                                          |
| Search: people                                              | ●   | ●   | ●   | ○   | `search`          | P0  | 2     | `Planned`                                                                                                                                          |
| Search: posts, communities, pages, events, hashtags, videos | ●   | ●   | ●   | ○   | `search`          | P1  | 4–5   | `Planned`                                                                                                                                          |
| Autocomplete, recent, trending                              | ●   | ●   | ○   | ○   | `search`          | P1  | 4     | `Planned`                                                                                                                                          |
| Typo tolerance (`pg_trgm`)                                  | ○   | ○   | ○   | ○   | `search`          | P1  | 4     | `Planned`                                                                                                                                          |
| People you may know                                         | ●   | ●   | ○   | ○   | `recommendations` | P1  | 6     | `Planned`                                                                                                                                          |
| Community / creator / content recommendations               | ●   | ●   | ○   | ○   | `recommendations` | P2  | 6     | `Planned`                                                                                                                                          |
| OpenSearch migration                                        | ○   | ○   | ○   | ○   | `search`          | P2  | 7     | `Not started`                                                                                                                                      |

## 8. Messaging and realtime

| Feature                                              | W   | M   | A   | CS  | Module      | Pri | Phase | Status                               |
| ---------------------------------------------------- | --- | --- | --- | --- | ----------- | --- | ----- | ------------------------------------ |
| 1:1 conversations                                    | ●   | ●   | ○   | ○   | `messaging` | P0  | 3     | `Implemented` — API + web            |
| Group conversations + admin roles                    | ●   | ●   | ○   | ○   | `messaging` | P1  | 3     | `Implemented` — API + web            |
| Message request folder                               | ●   | ●   | ○   | ○   | `messaging` | P0  | 3     | `Implemented` — API + web            |
| WebSocket gateway + Redis fan-out                    | ●   | ●   | ○   | ○   | `messaging` | P0  | 3     | `Partial` — API only; web polls      |
| Delivery states (sending→sent→delivered→read→failed) | ●   | ●   | ○   | ○   | `messaging` | P0  | 3     | `Partial` — read only                |
| Typing indicators                                    | ●   | ●   | ○   | ○   | `messaging` | P1  | 3     | `Implemented` — API + web            |
| Presence (opt-in, reciprocal)                        | ●   | ●   | ○   | ○   | `messaging` | P1  | 3     | `Partial` — API only, no web surface |
| Read receipts (reciprocal)                           | ●   | ●   | ○   | ○   | `messaging` | P1  | 3     | `Implemented` — API + web            |
| Image / video / document attachments                 | ●   | ●   | ○   | ○   | `messaging` | P1  | 3     | `Partial` — API only, no web upload  |
| Voice notes                                          | ●   | ●   | ○   | ○   | `messaging` | P2  | 4     | `Not started`                        |
| Reply, unsend, edit, hide-for-me                     | ●   | ●   | ○   | ○   | `messaging` | P1  | 3     | `Implemented` — API + web            |
| Message reactions                                    | ●   | ●   | ○   | ○   | `reactions` | P1  | 3     | `Partial` — web renders, no control  |
| Forwarding                                           | ●   | ●   | ○   | ○   | `messaging` | P1  | 3     | `Not started` — column unset         |
| Conversation report (bounded evidence window)        | ●   | ●   | ○   | ○   | `messaging` | P0  | 3     | `Partial` — API only, no web control |
| Offline queue for outgoing messages                  | ○   | ●   | ○   | ○   | —           | P0  | 3     | `Not started` — needs the mobile app |
| **End-to-end encryption**                            | ○   | ○   | ○   | ○   | —           | —   | —     | **Not implemented and not claimed**  |

Three qualifications, because a status column is too narrow to be honest on its own:

- **The web client does not use the WebSocket gateway.** The gateway is built and covered by 55 passing
  assertions, but `apps/web` polls on a six-second interval. It authenticates with the bearer JWT, which
  `adr/0012` deliberately keeps in an httpOnly cookie where JavaScript cannot reach it, so a browser socket
  needs a server-side relay or a socket-only ticket first. Messaging on the web is therefore functional and
  not live.
- **Delivery states stop at `read`.** The API records `DELIVERED` and `READ` receipts, but only `READ` is
  ever broadcast or exposed — whether a message reached somebody's device is not something the other side is
  told. There is no `sending→sent→delivered` ladder on any surface, and no client renders a grey tick,
  because there is no data behind one.
- **Attachments and reactions exist on the API and have no control in the web client.** A message with media
  is labelled as carrying an attachment rather than rendering it, and `reactionCount` is displayed while
  there is no way to add a reaction. Both are stated in the UI rather than faked.

## 9. Notifications

| Feature                                    | W   | M   | A   | CS  | Module          | Pri | Phase | Status                                                                                                                                                                                                         |
| ------------------------------------------ | --- | --- | --- | --- | --------------- | --- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| In-app notifications                       | ●   | ●   | ○   | ○   | `notifications` | P0  | 2     | `API done` — 10 categories with a producer: follow, follow-request, friend-request, friend-accepted, reaction, comment, reply, mention (+2 critical with none yet). Driven by 6 real events through the outbox |
| Grouping ("Ankit and 14 others…")          | ●   | ●   | ○   | ○   | `notifications` | P1  | 2     | `API done` — collapsed at write time, not render time, so the unread badge cannot overstate. Reading a group closes it, so the next actor opens a fresh one                                                    |
| Per-pair rate caps (anti-harassment)       | ○   | ○   | ●   | ○   | `notifications` | P0  | 2     | `API done` — 5/hour and 15/day per (actor,target), one atomic upsert. Past the cap the ping is **dropped**, not queued and not marked delivered; the content stays and stays reportable                        |
| Email notifications                        | ○   | ○   | ○   | ○   | `notifications` | P1  | 2     | `Planned`                                                                                                                                                                                                      |
| Push (FCM / APNs)                          | ○   | ●   | ○   | ○   | `notifications` | P0  | 3     | `Not started` — no provider, no device-token endpoint. `notifications_device_token` and `notifications_delivery` are deliberately left unwritten rather than filled with fictional sends                       |
| Preview privacy (FULL/SENDER_ONLY/GENERIC) | ○   | ●   | ○   | ○   | `notifications` | P1  | 3     | `Planned`                                                                                                                                                                                                      |
| Security alerts                            | ●   | ●   | ●   | ○   | `notifications` | P0  | 2     | `Partial` — the category exists and correctly bypasses budgets and preferences, but **no module raises one yet**, so the security tab is real and always empty                                                 |
| Delivery retry + DLQ                       | ○   | ○   | ●   | ○   | `notifications` | P1  | 3     | `Planned`                                                                                                                                                                                                      |

## 10. Stories, short video, communities, pages, events, creators

| Feature                                            | W   | M   | A   | CS  | Module        | Pri | Phase | Status                                                                                                                                                                                                                                                                         |
| -------------------------------------------------- | --- | --- | --- | --- | ------------- | --- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Photo / video / text stories                       | ●   | ●   | ●   | ○   | `stories`     | P2  | 4     | `Not started`                                                                                                                                                                                                                                                                  |
| Story tray, viewer, progress, viewers list         | ●   | ●   | ○   | ○   | `stories`     | P2  | 4     | `Not started`                                                                                                                                                                                                                                                                  |
| Story replies, reactions, polls, stickers, archive | ●   | ●   | ○   | ○   | `stories`     | P2  | 4     | `Not started`                                                                                                                                                                                                                                                                  |
| Short-video immersive feed                         | ●   | ●   | ●   | ●   | `shortvideo`  | P2  | 4     | `Not started`                                                                                                                                                                                                                                                                  |
| Watch-event telemetry (10 signals)                 | ●   | ●   | ○   | ●   | `shortvideo`  | P2  | 4     | `Not started`                                                                                                                                                                                                                                                                  |
| Short-video upload + trim                          | ●   | ●   | ○   | ●   | `shortvideo`  | P2  | 4     | `Not started`                                                                                                                                                                                                                                                                  |
| Communities: public / restricted / private         | ●   | ●   | ●   | ○   | `communities` | P1  | 5     | `Implemented` — API + web. Three visibilities with distinct denial shapes: PRIVATE is 404 by id and by slug, RESTRICTED publishes its shell and refuses its contents with 403. All three asserted from a browser                                                               |
| Community roles (owner / moderator / member)       | ●   | ●   | ●   | ○   | `communities` | P1  | 5     | `Implemented` — API + web. Container-scoped, three roles per the `communities_membership_role_valid` constraint. A platform role grants nothing inside a community, and a community role grants nothing outside one                                                            |
| Approval queue, rules, announcements, bans         | ●   | ●   | ●   | ○   | `communities` | P1  | 5     | `Partial` — all four have a web surface. Missing: sending an invitation, editing a rule, and choosing a ban duration (web sends indefinite only)                                                                                                                               |
| Community moderation log + escalation              | ●   | ●   | ●   | ○   | `communities` | P1  | 5     | `Partial` — the log is on the web moderation page, visible to the community's own moderators. **Escalation to platform T&S is not wired** — a community moderator cannot raise a case, and the log is not an audit trail                                                       |
| Community posts + post approval                    | ●   | ●   | ●   | ○   | `communities` | P1  | 5     | `Implemented` — API + web. `PENDING_APPROVAL` state, member-only fan-out, moderator approval queue. No new audience value: the evaluator gained an independent container stage, so a PUBLIC post in a RESTRICTED community stays gated. Excluded from global search on purpose |
| Community discovery + search                       | ●   | ●   | ○   | ○   | `communities` | P1  | 5     | `Implemented` — API + web. Keyset discovery by member count, full-text over name and description, slug-prefix fallback. PRIVATE is excluded at index time. Note universal `/search` does not index communities                                                                 |
| Community recommendations                          | ●   | ●   | ○   | ○   | `communities` | P2  | 6     | `Planned`                                                                                                                                                                                                                                                                      |
| Pages + roles + insights + CTA                     | ●   | ●   | ●   | ●   | `pages`       | P2  | 5     | `Not started`                                                                                                                                                                                                                                                                  |
| Events + RSVP + invites + reminders                | ●   | ●   | ●   | ○   | `events`      | P2  | 5     | `Not started`                                                                                                                                                                                                                                                                  |
| Creator profile + insights (retention curve)       | ●   | ●   | ○   | ●   | `creators`    | P2  | 5     | `Not started`                                                                                                                                                                                                                                                                  |
| Content library, audience demographics             | ●   | ○   | ○   | ●   | `creators`    | P2  | 5     | `Not started`                                                                                                                                                                                                                                                                  |

## 11. Trust, safety, admin

| Feature                                          | W   | M   | A   | CS  | Module         | Pri | Phase | Status                              |
| ------------------------------------------------ | --- | --- | --- | --- | -------------- | --- | ----- | ----------------------------------- |
| Reporting (32 reasons)                           | ●   | ●   | ●   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Deterministic triage (10 signals)                | ○   | ○   | ●   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Queues + SLAs + exclusive locking                | ○   | ○   | ●   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Immediate escalation (child safety, terrorism)   | ○   | ○   | ●   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Decision form with policy citation               | ○   | ○   | ●   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Enforcement ladder (15 rungs)                    | ●   | ●   | ●   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Strike model with decay                          | ●   | ●   | ●   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Appeals (different decider)                      | ●   | ●   | ●   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Account status (visible strikes)                 | ●   | ●   | ○   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Blur-by-default evidence + wellbeing controls    | ○   | ○   | ●   | ○   | `moderation`   | P0  | 2     | `Planned`                           |
| Immutable hash-chained audit log                 | ○   | ○   | ●   | ○   | `security`     | P0  | 1     | `Planned`                           |
| RBAC + ABAC guards                               | ●   | ●   | ●   | ●   | `platform`     | P0  | 1     | `Planned`                           |
| Deny-by-default endpoint coverage check          | ○   | ○   | ○   | ○   | `platform`     | P0  | 1     | `Planned`                           |
| Admin dashboard (DAU/WAU/MAU, retention, volume) | ○   | ○   | ●   | ○   | `admin`        | P0  | 2     | `Planned`                           |
| User management + sessions + risk signals        | ○   | ○   | ●   | ○   | `admin`        | P0  | 2     | `Planned`                           |
| Staff + role management, access review           | ○   | ○   | ●   | ○   | `admin`        | P0  | 2     | `Planned`                           |
| Feature flags + kill switches (admin UI)         | ○   | ○   | ●   | ○   | `featureflags` | P1  | 2     | `Planned`                           |
| Announcements                                    | ○   | ○   | ●   | ○   | `admin`        | P1  | 2     | `Planned`                           |
| Two-person approvals + break-glass               | ○   | ○   | ●   | ○   | `admin`        | P0  | 2     | `Planned`                           |
| Anti-spam / anti-bot detectors                   | ○   | ○   | ●   | ○   | `security`     | P1  | 2     | `Planned`                           |
| Transparency report generation                   | ○   | ○   | ●   | ○   | `moderation`   | P2  | 6     | `Not started`                       |
| **ML moderation classifiers**                    | ○   | ○   | ○   | ○   | —              | —   | 7–8   | **Not implemented and not claimed** |

## 12. Analytics, quality, infrastructure

| Feature                                       | W   | M   | A   | CS  | Module      | Pri | Phase | Status        |
| --------------------------------------------- | --- | --- | --- | --- | ----------- | --- | ----- | ------------- |
| Analytics event schema + ingestion            | ●   | ●   | ●   | ●   | `analytics` | P1  | 2     | `Planned`     |
| Consent-gated telemetry                       | ●   | ●   | ○   | ○   | `analytics` | P0  | 2     | `Planned`     |
| Product metrics + cohorts                     | ○   | ○   | ●   | ○   | `analytics` | P1  | 2     | `Planned`     |
| Creator insights                              | ○   | ○   | ○   | ●   | `creators`  | P2  | 5     | `Not started` |
| Unit + integration + API tests                | ○   | ○   | ○   | ○   | —           | P0  | 1     | `Planned`     |
| Authorization test suites (P0 class)          | ○   | ○   | ○   | ○   | —           | P0  | 1     | `Planned`     |
| E2E (Playwright web, integration_test mobile) | ●   | ●   | ●   | ○   | —           | P0  | 2     | `Planned`     |
| Load tests (k6, S1/S2/S3)                     | ○   | ○   | ○   | ○   | —           | P1  | 3     | `Planned`     |
| Offline cache + durable mutation queue        | ○   | ●   | ○   | ○   | —           | P0  | 2–3   | `Planned`     |
| Data-saver mode                               | ○   | ●   | ○   | ○   | —           | P1  | 2     | `Planned`     |
| SSR / SEO for public content                  | ●   | ○   | ○   | ○   | —           | P1  | 2     | `Planned`     |
| Terraform (AWS)                               | ○   | ○   | ○   | ○   | —           | P0  | 1     | `Planned`     |
| Kubernetes manifests (staged)                 | ○   | ○   | ○   | ○   | —           | P2  | 4     | `Planned`     |
| Backups + tested restore drills               | ○   | ○   | ○   | ○   | —           | P0  | 1     | `Planned`     |
| Runbooks per failure mode                     | ○   | ○   | ○   | ○   | —           | P0  | 1     | `Planned`     |
| Kafka                                         | ○   | ○   | ○   | ○   | `platform`  | P2  | 7     | `Not started` |

---

## Summary

| Status        | Count |
| ------------- | ----- |
| `Implemented` | 0     |
| `Partial`     | 0     |
| `Planned`     | 121   |
| `Not started` | 30    |

Zero `Implemented` at the start of Phase 1 is the correct and honest number. This table is updated in
the same pull request that changes a feature's state — a status change without the corresponding code
is a documentation bug.
