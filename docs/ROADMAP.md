# Nexora — Roadmap

> Phases are **capability gates**, not calendar dates. A phase ends when its exit criteria are met.
> Working backlog: `../TODO.md`. Feature status: `product/FEATURE_MATRIX.md`.

---

## Priority definitions

| Tier   | Meaning                                      | Test                                                                                                    |
| ------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **P0** | The platform cannot safely launch without it | Would its absence expose data, lose an account, leave abuse unaddressable, or make recovery impossible? |
| **P1** | Important within weeks of launch             | Would its absence make the product visibly worse but not unsafe?                                        |
| **P2** | Growth and depth                             | Would its absence be unremarkable to a launch user?                                                     |

Authorization and privacy defects are **always P0**, whatever the phase.

---

## Phase 0 — Product foundation ✅ Complete

PRD, personas, user flows, feature matrix, information architecture, screen inventory, system
architecture, module boundaries, scaling strategy, event catalogue, ERD, API spec, threat model,
RBAC matrix, privacy model, moderation system, observability, disaster recovery, deployment,
runbooks, analytics event schema, test strategy, 12 ADRs.

**Exit criteria met:** every document in brief §75 exists and is internally consistent with
`architecture/CANONICAL_DECISIONS.md`.

---

## Phase 1 — Engineering foundation

**Goal:** a developer clones the repository, runs two commands, and has the whole stack running with
migrations applied, authentication working, and CI green.

| Priority | Deliverable                                                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | Maven multi-module backend: `platform`, `api`, `realtime`, `workers`                                                                                       |
| P0       | `platform`: UUIDv7, error envelope, correlation ids, structured logging with redaction, metrics, `Clock`, `SecretString`, config property sources          |
| P0       | `platform.security`: JWT verification, `PrincipalLoader`, `@RequiresPermission`, `@RequiresGuard`, `Guard` SPI, **deny-by-default startup coverage check** |
| P0       | `platform.pagination`: signed cursors bound to principal and endpoint                                                                                      |
| P0       | `platform.ratelimit`: Redis Lua token bucket, composite keys, documented fail-open/closed per call site                                                    |
| P0       | `platform.event`: transactional outbox, drain worker, idempotent consumer support                                                                          |
| P0       | `platform.storage`: `ObjectStoragePort` with S3 and local implementations                                                                                  |
| P0       | Flyway migrations for the full core schema (`database/ERD.md`), including partitioned tables and the append-only audit table                               |
| P0       | `auth` + `identity`: register, verify, login, refresh rotation with reuse detection, sessions, devices, password reset, TOTP MFA, Argon2id, login history  |
| P0       | RBAC seed data: 12 roles, permission catalogue                                                                                                             |
| P0       | ArchUnit module-boundary and layer tests; `SchemaOwnershipTest`                                                                                            |
| P0       | Docker Compose local stack: PostgreSQL, Redis, MinIO, Mailpit, OTel collector, Prometheus, Grafana                                                         |
| P0       | CI: format, lint, unit, arch, integration, authorization, security scan, build                                                                             |
| P0       | Shared packages: `design-tokens`, `shared-types`, `validation`, `contracts`, `analytics-events`                                                            |
| P0       | Next.js web and admin skeletons with the design system, auth flows, and the BFF cookie session                                                             |
| P0       | Flutter skeleton with the design system, navigation, and auth flows                                                                                        |
| P0       | `.env.example` as the enforced configuration contract; production fail-fast checks                                                                         |
| P1       | Terraform skeleton, Dockerfiles, seed data                                                                                                                 |
| P1       | `featureflags` module and runtime config                                                                                                                   |

**Exit criteria:** `pnpm bootstrap && pnpm infra:up && pnpm backend:run` works from a clean clone ·
a user can register, verify, log in, refresh, enrol MFA and log out on web and mobile · CI green ·
ArchUnit and authorization suites pass · an undeclared endpoint fails startup.

---

## Phase 2 — Core social MVP

**Goal:** the first launch scope in `product/PRD.md` §6.1, complete per the quality gate.

| Priority | Deliverable                                                                                                                                                          |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | `users` + `profiles`: profile CRUD, handle management, 15-step onboarding state machine                                                                              |
| P0       | **`privacy`: 30 settings, one screen, and the single `VisibilityEvaluator` every read path calls**                                                                   |
| P0       | `socialgraph`: follows, friend requests, friendships, close friends, blocks, mutes, restricts, counters                                                              |
| P0       | `posts` + `media`: text and image posts, per-post audience, reply settings, entity spans, signed-URL upload pipeline, variants, blurhash, alt text, image-bomb guard |
| P0       | `comments` + `reactions`: threads to depth 3, sorting, comment controls, six configurable reactions, sharded counters                                                |
| P0       | `feed`: home (ranked), following (chronological), friends; hybrid fan-out; heuristic ranker with chronological fallback; feed-composition floor                      |
| P0       | `search`: people search over PostgreSQL FTS                                                                                                                          |
| P0       | `notifications`: in-app, grouping, per-pair caps, granular preferences, email                                                                                        |
| P0       | `moderation`: reports, deterministic triage, queues with SLAs, exclusive locking, decisions citing a rule, enforcement ladder, strikes, appeals, account status      |
| P0       | `security`: append-only hash-chained audit log, trust levels                                                                                                         |
| P0       | `admin`: dashboard, user management, moderation console, staff and role management, two-person approvals                                                             |
| P0       | Web + mobile: every screen in `product/SCREEN_INVENTORY.md` for the v1 scope, with **every required state**                                                          |
| P0       | Data export and account deletion (9-step saga)                                                                                                                       |
| P0       | E2E journeys 1–22 green                                                                                                                                              |
| P1       | Analytics ingestion with consent gating; product metrics                                                                                                             |
| P1       | Anti-spam detectors, registration clustering                                                                                                                         |
| P1       | SSR/SEO for public profiles, posts and pages                                                                                                                         |
| P1       | Mobile offline cache and durable mutation queue                                                                                                                      |

**Exit criteria:** all 25 critical E2E journeys pass on web and mobile · authorization and privacy
matrices exhaustive and green · a moderator can take a report from queue to enforced decision to
resolved appeal in the admin console · a user can export and delete their account · zero known P0
defects.

---

## Phase 3 — Realtime communication

| Priority | Deliverable                                                                                                                 |
| -------- | --------------------------------------------------------------------------------------------------------------------------- |
| P0       | `nexora-realtime`: WebSocket gateway, frame protocol, channel subscription guards, Redis pub/sub fan-out                    |
| P0       | `messaging`: 1:1 conversations, message request folder, delivery states, conversation report with a bounded evidence window |
| P0       | Push notifications (FCM + APNs) with preview privacy                                                                        |
| P1       | Group conversations with admin roles                                                                                        |
| P1       | Typing indicators, presence (opt-in, reciprocal), read receipts (reciprocal)                                                |
| P1       | Attachments (image, video, document)                                                                                        |
| P1       | Reply, forward, reactions, unsend                                                                                           |
| P1       | Google OAuth, Apple Sign In, passkeys                                                                                       |
| P1       | Load-test stages S1 and S2 with committed results                                                                           |

**Exit criteria:** two devices exchange messages with correct delivery states over WebSocket · a
dropped connection queues and delivers without loss or duplication · a non-member cannot subscribe to
a conversation channel · push works on both platforms · S1 and S2 results committed.

---

## Phase 4 — Rich content

| Priority | Deliverable                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------ |
| P1       | Bookmarks, reposts, quotes, polls, link previews (SSRF-hardened)                                 |
| P1       | Full search: posts, hashtags, communities, pages, events; autocomplete, trending, typo tolerance |
| P2       | Video posts: HLS transcode ladder, adaptive playback                                             |
| P2       | `stories`: photo/video/text, tray, viewer, viewers list, replies, reactions, expiry, archive     |
| P2       | `shortvideo`: immersive feed, watch-event telemetry, upload with trim                            |
| P2       | Voice notes                                                                                      |

**Exit criteria:** a 1080p video uploads, transcodes and plays adaptively · stories expire on schedule
and archive correctly · short-video watch events land with correct completion ratios · media backlog
p95 under 5 minutes at load.

---

## Phase 5 — Communities

| Priority | Deliverable                                                                                                                                           |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1       | `communities`: public/restricted/private, roles, membership, approval queue, rules, announcements, bans, moderation log, escalation to platform staff |
| P1       | Communities feed surface                                                                                                                              |
| P2       | `pages`: creation, roles, posting-as, insights, verification requests                                                                                 |
| P2       | `events`: creation, visibility, invitations, RSVP, reminders, discussion                                                                              |
| P2       | `creators`: creator profile, insights with a retention curve, content library, scheduled posts                                                        |
| P2       | Creator Studio surfaces                                                                                                                               |

**Exit criteria:** a volunteer moderator can run a 10 000-member community end to end from a desktop
browser with keyboard navigation · a private community is undiscoverable · a page can be managed by
two admins with distinct roles.

---

## Phase 6 — Intelligence

| Priority | Deliverable                                                                  |
| -------- | ---------------------------------------------------------------------------- |
| P1       | Personalised ranking with measured lift **and no counter-metric regression** |
| P1       | People you may know                                                          |
| P2       | Community, creator and content recommendations                               |
| P2       | Trending with a transparency note                                            |
| P2       | Risk scoring for abuse detection                                             |
| P2       | Transparency report generation                                               |

**Exit criteria:** the ranker improves a primary metric without breaching any counter-metric ceiling
(`product/PRD.md` §8.3) · recommendations respect blocks, mutes, privacy settings and
`suggest_to_others` · the first transparency report publishes with a known-gaps section.

---

## Phase 7 — Scale

Entered only on the triggers in `architecture/SCALING_STRATEGY.md` §7. Never on schedule.

Kafka · OpenSearch · read replicas at scale · pgbouncer · table partitioning · module extraction
starting with `media` · Kubernetes · autoscaling · load-test stage S3.

**Exit criteria:** each change made in response to a documented trigger, with a before/after metric
and a rollback path.

---

## Phase 8 — Monetisation

Only after product-market fit. Nothing in the `billing` namespace exists before this
(`501 NOT_IMPLEMENTED` today).

Creator monetisation · subscriptions · promoted content · advertising · business tools ·
marketplace capability.

**Entry criteria:** D30 retention above 25 % · a creator cohort with real audiences ·
`PRIVACY_MODEL.md#legal-review` cleared for payments in the target market · a written commitment that
advertising will not override `product/PRD.md` P1.

---

## Quality gate (every feature, every phase)

A feature is not complete until **all** of these hold:

```
[ ] UI implemented on every platform in its FEATURE_MATRIX row
[ ] All required states from SCREEN_INVENTORY.md implemented AND tested
[ ] API implemented, documented in API_SPEC.md, in the OpenAPI document
[ ] Database migration written, safe on a live table, no cross-module FK
[ ] Authorization: permission declared, guards declared, RBAC_MATRIX.md updated
[ ] Authorization tests written and passing (P0 - never skippable)
[ ] Privacy: visibility path goes through PrivacyDecisionService; matrix extended if enums changed
[ ] Validation on both client and server; server never trusts the client
[ ] Analytics events added to EVENT_SCHEMA.md and the registry
[ ] Logs and metrics added; an alert if it can fail silently
[ ] Error handling with a stable code and a human message
[ ] Unit + integration + API tests; E2E if it is a critical journey
[ ] Accessibility: screen reader, keyboard, contrast, dynamic text, reduced motion
[ ] Responsive from 320px to desktop
[ ] Security reviewed; threat model updated if a new surface appeared
[ ] Documentation updated in the SAME pull request
[ ] FEATURE_MATRIX.md status changed in the SAME pull request
```

A status change in `FEATURE_MATRIX.md` without the corresponding code is a documentation bug, and the
reverse is an undocumented feature. Both fail review.

---

## What we will not do

| Not doing                                                        | Why                                                              |
| ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| Claim a user-count capacity without committed load-test evidence | `testing/TEST_STRATEGY.md` §11 stages are all "not yet run"      |
| Claim legal compliance                                           | 18 items need counsel (`security/PRIVACY_MODEL.md#legal-review`) |
| Claim end-to-end encryption                                      | Not implemented; CI fails on copy that implies it                |
| Claim AI moderation                                              | No classifier in production; CI fails on copy that implies it    |
| Claim verified age                                               | Self-declared, with stated limits                                |
| Ship a feature that only handles the happy path                  | `product/PRD.md` P7                                              |
| Ship a button that does nothing                                  | Same                                                             |
| Extract a microservice without evidence                          | `architecture/adr/0010`                                          |
| Adopt Kubernetes, Kafka or OpenSearch without a trigger          | `architecture/SCALING_STRATEGY.md` §7                            |
| Trade a counter-metric for engagement                            | `product/PRD.md` §8.3                                            |
