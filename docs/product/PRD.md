# Nexora — Product Requirements Document

> Conforms to `docs/architecture/CANONICAL_DECISIONS.md`. Peer documents:
> `PERSONAS.md`, `USER_FLOWS.md`, `FEATURE_MATRIX.md`, `SCREEN_INVENTORY.md`,
> `INFORMATION_ARCHITECTURE.md`, `../ROADMAP.md`.

| Field         | Value                  |
| ------------- | ---------------------- |
| Owner         | Product Manager        |
| Status        | Active — v1 definition |
| Last reviewed | 2026-08-27             |

---

## 1. Problem

The dominant social platforms have converged on the same shape, and the same set of complaints:

1. **The feed no longer represents the people you chose.** Users follow friends and get a stream of
   recommended strangers. The most common complaint about Facebook and Instagram is not "too little
   content" — it is "where are my friends' posts".
2. **Privacy is a maze, and defaults favour reach.** Controls exist but are spread across a dozen
   screens, phrased inconsistently, and default to more exposure than most people want.
3. **Communities are second-class.** Reddit does communities well but has almost no identity or
   friendship. Facebook Groups have identity but are buried behind a feed that ignores them.
4. **Interfaces have accumulated.** Legacy social apps carry a decade of features in the navigation.
   On a mid-range Android on patchy 4G, that weight is measured in seconds.
5. **Moderation is opaque.** Users get "this violates our guidelines" with no rule cited, no
   evidence, and an appeal process that feels like a form submitted into a void.
6. **Creators and small businesses rent their audience.** Reach is throttled to sell it back.

None of these require a new social graph model to fix. They require different defaults, a different
information architecture, and the discipline to say no to a feature.

## 2. Vision

> **Nexora is where your people, your communities and your conversations live — fast enough for a
> mid-range phone, private by default, and honest about how it works.**

Concretely, three commitments that shape every decision:

- **Your choices are visible in your feed.** If you followed someone, you see them. Recommendations
  are a labelled, bounded share of the feed, not the substrate.
- **Privacy is one screen, in plain language, protective by default.**
- **When we act against you, we tell you which rule, show you the content, and give you a real
  appeal reviewed by someone else.**

## 3. Product principles

Each principle is a commitment with a cost. A principle you never pay for is a slogan.

### P1 — The feed serves the user's choices first

**This means we will** keep followed and friend content the majority of the home feed, label every
recommended item, always offer a strictly chronological Following feed one tap away, and treat
"not interested" and "hide" as first-class signals with visible effect.
**This means we won't** silently downrank content the user asked for to make room for content that
performs better, or remove the chronological option because engagement metrics prefer ranking.

### P2 — Privacy is a default, not a feature

**This means we will** ship protective defaults (posts to followers, friend requests from
friends-of-friends, search-engine indexing off, discoverability by phone/email limited), enforce
every control in the backend, put all of them on one screen in plain language, and evaluate blocks
before every other rule.
**This means we won't** default new accounts to public reach because it grows the graph faster, add a
feature whose privacy story is "we'll add controls later", or use a dark pattern to nudge someone
toward more exposure.

### P3 — Fast on the phone people actually have

**This means we will** budget against a mid-range Android on 4G: cold start under 2 s, first feed
paint under 1.5 s on a warm cache, 60 fps scroll, images requested at the size of their slot, and an
app-size budget that fails the build when exceeded.
**This means we won't** ship a feature that regresses the scroll frame budget, autoplay video on a
metered connection by default, or accept a page-weight increase without removing something.

### P4 — Communities are a first-class pillar, not a tab

**This means we will** give communities their own feed surface, real moderation tools for volunteer
moderators, and a place in the primary navigation and in the home feed.
**This means we won't** treat a community as a group chat with a title, or hand volunteer moderators
responsibility without the tooling and the escalation path to platform staff.

### P5 — Say what is true, especially about what we don't do

**This means we will** state plainly that messages are not end-to-end encrypted, that we run no
moderation classifiers, that age is self-declared, and that scale claims wait for load-test evidence.
CI fails on copy that implies otherwise.
**This means we won't** use "encrypted", "AI-powered safety", or "verified age" as marketing when the
implementation does not support it.

### P6 — Enforcement is explained and appealable

**This means we will** cite the specific rule, show the content, state the duration as an exact
timestamp, and route appeals to someone who was not the original decider — publishing our own
reversal rate.
**This means we won't** shadow-ban (reach limits are disclosed to the affected user), or hide the
strike state that governs an account.

### P7 — Every feature ships complete

**This means we will** require loading, skeleton, empty, error, offline, retry, pagination, disabled,
confirmation and success states, plus backend authorization tests, before a feature is "done"
(`../ROADMAP.md` quality gates).
**This means we won't** ship a button that does nothing, a screen that only handles the happy path,
or a "coming soon" that looks functional.

### P8 — Optimise for meaningful interaction, not time spent

**This means we will** treat conversations started, friend connections made, and communities joined
as primary metrics, and treat report rate, hide rate, block rate and negative feedback as
release-blocking counter-metrics.
**This means we won't** ship a change that increases session length while increasing hide rate or
report rate. That trade is explicitly forbidden (§7.3).

---

## 4. Market: India first, then global

Not sentiment — three concrete reasons.

| Reason                                                 | Detail                                                                                                                                                                                                                                            | Product consequence                                                                                                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Scale and growth**                                   | India is the largest market by users for every incumbent social app, and the one with the most new-account growth. Winning attention here is possible in a way it is not in a saturated market                                                    | Android-first, then iOS                                                                                                                                                 |
| **The device and network reality is the hardest case** | The median device is a 4–6 GiB Android on intermittent 4G with a metered data plan. Building for that constraint produces an app that is fast everywhere. Building for a flagship on Wi-Fi produces an app that is unusable for most of the world | App-size budget, image-variant discipline, offline cache, upload queue, data-saver mode, no autoplay on metered connections by default                                  |
| **Language and identity plurality**                    | Users routinely mix English with Hindi and a regional language in one sentence. Handles, search and content must handle mixed scripts without breaking, and impersonation via confusable scripts is a real risk                                   | i18n and RTL support from the first commit, Unicode-aware validation, confusable-skeleton handle checks, English + Hindi at launch with the architecture ready for more |

Sequence: India (English + Hindi) → English-speaking markets → EU/UK once the
`PRIVACY_MODEL.md#legal-review` items are cleared → wider localisation.

The `PrivacyRegion` model (`EU_UK`, `IN`, `US_STATE`, `ROW`) exists from day one so market expansion
is a configuration and legal exercise, not a re-architecture.

---

## 5. The six pillars

| Pillar            | What it means                                                                                                                           | Primary surfaces                                  | v1?                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------- |
| **People**        | A single extensible identity supporting both friendship (mutual, accepted) and following (asymmetric). Close friends as a real audience | Profile, social graph, suggestions                | Yes                                            |
| **Communities**   | Public, restricted and private communities with real moderation, their own feed, and a place in navigation                              | Community pages, community feed, moderation tools | Yes (basic); full tooling P1                   |
| **Conversations** | Direct and group messaging, plus comment threads treated as conversations rather than reaction dumps                                    | Messaging, comments                               | Yes                                            |
| **Content**       | Text, images, galleries, video, polls, links; stories and short video as distinct experiences                                           | Composer, post detail, stories, short video       | Text + images v1; video/stories/short-video P2 |
| **Discovery**     | Explicit, labelled, bounded. Search that works, trending that is transparent, recommendations the user can steer                        | Discover, search, suggestions                     | Search v1; recommendations P1–P2               |
| **Privacy**       | One screen, plain language, protective defaults, backend-enforced, blocking that actually blocks                                        | Settings → Privacy, blocking, visibility          | Yes — non-negotiable                           |

## 6. Scope

### 6.1 First launch (v1)

```
Signup/Login · Onboarding · Profile · Friends · Followers · Text posts · Images ·
Home feed · Reactions · Comments · Search · Notifications · Messaging · Privacy ·
Blocking · Reporting · Admin moderation · Settings · Account recovery · Account deletion
```

Nothing else. Every item on that list ships complete per P7, including the admin moderation console —
launching a social product without a working moderation console is launching without brakes.

### 6.2 Explicitly not in v1

| Not in v1                                                       | Why                                                                                                                   | When                                                                                                |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Marketplace                                                     | An entirely separate trust, payments and fraud problem                                                                | Not on the roadmap                                                                                  |
| Advertising                                                     | Requires scale we do not have, and would compromise P1 before we have earned trust                                    | Phase 8, after product-market fit                                                                   |
| Live streaming                                                  | Real-time moderation of live video is unsolved for a team our size                                                    | Phase 8+                                                                                            |
| Voice/video calls                                               | A separate media stack (WebRTC, TURN, quality tuning)                                                                 | Phase 8+                                                                                            |
| "Complex AI" — ML ranking, ML moderation, recommendation models | We have no training data and no labelled set. Heuristics first, honestly labelled                                     | Phase 6 (ranking), Phase 7–8 (moderation), each gated on `MODERATION_SYSTEM.md` §10.2 prerequisites |
| Multi-region database                                           | Single region plus cross-region backups is correct until a residency requirement or a measured latency problem exists | Phase 5                                                                                             |
| End-to-end encryption                                           | Not implemented, and we say so. `PRIVACY_MODEL.md#messaging` lists what adding it would require                       | Unscheduled                                                                                         |
| Creator monetisation, subscriptions, payouts                    | `billing` is a reserved namespace returning `501`                                                                     | Phase 8                                                                                             |

---

## 7. Differentiation

We adopt good ideas openly. What matters is what we change and why.

| Source        | Concept we adopt                                                       | How we change it                                                                                                                                                                  | Why                                                                                                                                                            |
| ------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Facebook**  | Mutual friendship, life-sharing, groups, events                        | Friendship coexists with following instead of being bolted to it. Groups are a navigation pillar, not a buried tab. The interface carries v1 features only                        | Friendship is genuinely different from following and deserves its own audience (`FRIENDS`, `CLOSE_FRIENDS`). Facebook's problem is accumulation, not the model |
| **Instagram** | Visual-first presentation, stories, close friends                      | Close friends is a real audience value across posts, stories and events — not a stories-only feature. Image presentation prioritises correct variant sizing over maximum fidelity | Close friends is the audience most people actually want and rarely get outside stories. And a 2048px image in a 360px slot is a data bill, not a feature       |
| **X**         | Public conversation, following without approval, quote-with-commentary | Reply settings are per-post (`EVERYONE`/`FOLLOWERS`/`FRIENDS`/`MENTIONED`/`NO_ONE`) and set at compose time. Quote requires the original author to allow resharing                | Most harassment arrives through replies and quotes. Author-controlled reply scope is the highest-leverage safety control we can ship in v1                     |
| **Reddit**    | Topic communities, community-specific rules, volunteer moderation      | Communities sit on top of real identity and friendship. Volunteer moderators get an approval queue, a moderation log and an escalation path to platform staff                     | Reddit's communities work and its identity does not. Combining them is the actual opportunity                                                                  |
| **Discord**   | Persistent group conversation, roles, presence                         | Group conversations are messaging, not a server hierarchy. Presence is opt-in with a reciprocity rule (hide yours and you stop seeing others')                                    | Discord's server model is powerful and heavy. Reciprocal presence removes the asymmetry where lurkers watch without being watched                              |
| **LinkedIn**  | Professional identity, business pages                                  | Business and creator identities are **variants of one account**, not a separate product with a separate login                                                                     | People are one person. Maintaining two accounts is a tax that produces worse data for everyone                                                                 |
| **TikTok**    | Immersive short video, watch-signal ranking                            | Short video is a **separate, opt-in surface**, not the home feed. Watch signals are recorded but not used for ranking until we can say honestly what the model does               | An algorithmic video feed replacing the social feed is precisely the P1 failure we exist to avoid                                                              |
| **WhatsApp**  | Fast, reliable 1:1 and group messaging; delivery states                | Same reliability discipline (queued sends, honest delivery states, nothing silently lost) — but we do **not** claim E2EE                                                          | Message reliability is table stakes. Claiming encryption we do not have is not acceptable                                                                      |
| **Telegram**  | Large groups, media handling, cross-device sync                        | Cross-device sync via server-side history (which is honest, given no E2EE) and a request folder for non-friend messages                                                           | The request folder is the single most effective DM-spam control available without a classifier                                                                 |

**What we will not copy:** engagement-maximising ranking that overrides explicit user choice, dark
patterns in privacy or notification settings, silent reach throttling, opaque enforcement, or
"suggested for you" as the default first screen.

---

## 8. Success metrics

### 8.1 Primary (v1, first 90 days after public launch)

| Metric                                                | Definition                                                                          | Target                                       |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------- |
| Activation                                            | Signup → onboarding complete → ≥ 3 connections → ≥ 1 post or comment, within 7 days | ≥ 40 % of verified signups                   |
| D1 retention                                          | Returned the day after signup                                                       | ≥ 45 %                                       |
| D7 retention                                          | Returned within days 5–9                                                            | ≥ 28 %                                       |
| D30 retention                                         | Returned within days 26–34                                                          | ≥ 18 %                                       |
| DAU/MAU                                               | Stickiness                                                                          | ≥ 0.22 by day 90                             |
| Connections per activated user                        | Friends + follows at day 7                                                          | ≥ 8 median                                   |
| Meaningful interactions per DAU                       | Comments + DMs + friend accepts + community posts                                   | ≥ 3.0 median                                 |
| Conversations started per DAU                         | New DM threads with ≥ 1 reply                                                       | ≥ 0.15                                       |
| Community participation                               | Activated users in ≥ 1 community by day 14                                          | ≥ 35 %                                       |
| Feed composition                                      | Share of home-feed impressions from followed/friend accounts                        | ≥ 70 % (a **floor**, enforced in the ranker) |
| Post success rate                                     | Composer started → post published                                                   | ≥ 92 %                                       |
| Time to first feed paint (p75, mid-range Android, 4G) |                                                                                     | ≤ 1.5 s                                      |
| API p95                                               | Across authenticated endpoints                                                      | ≤ 400 ms                                     |
| Crash-free sessions                                   |                                                                                     | ≥ 99.5 %                                     |

### 8.2 Counter-metrics (release-blocking)

| Counter-metric               | Definition                                         | Ceiling                                       |
| ---------------------------- | -------------------------------------------------- | --------------------------------------------- |
| Report rate                  | Reports per 1 000 content impressions              | ≤ 0.8                                         |
| Hide rate                    | "Hide"/"not interested" per 1 000 feed impressions | ≤ 4.0                                         |
| Block rate                   | New blocks per 100 DAU                             | ≤ 1.2                                         |
| Unfollow rate                | Unfollows per 100 follows                          | ≤ 12                                          |
| DM decline rate              | Message requests declined / received               | ≤ 35 %                                        |
| Notification opt-out rate    | Users disabling a category within 14 days          | ≤ 15 %                                        |
| Moderation SLA breach        | Cases past SLA, `SEV_CRITICAL`/`MINOR_SAFETY`      | ≤ 5 %                                         |
| Appeal reversal rate         | Our own error rate                                 | ≤ 8 % (published, `MODERATION_SYSTEM.md` §13) |
| Uninstall rate within 7 days |                                                    | ≤ 22 %                                        |

### 8.3 The rule about time spent

**We do not ship a change that increases session length while increasing hide rate, report rate,
block rate, or notification opt-out rate.** Time spent is reported as context, never as a goal, and
never alone.

Every experiment readout must show the primary metric **and** all §8.2 counter-metrics. An experiment
that improves engagement and degrades any counter-metric beyond its ceiling does not ship, regardless
of the engagement lift. This is enforced in the experiment review template, and the reviewer is
required to reject a readout that omits counter-metrics.

---

## 9. Risks

| Risk                                                                         | Likelihood | Impact   | Mitigation                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------- | ---------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cold start / empty network** — a social product with no people in it       | High       | Critical | Onboarding requires interest selection and offers suggested communities and people before the first feed. Communities give value at N=1 in a way a friend feed cannot. Public content is visible pre-signup for SEO and for a non-empty first impression. Invite flows are a P1 priority |
| **Moderation capacity** — reports arrive faster than a small team can review | High       | Critical | Deterministic triage, severity-driven SLAs, immediate escalation for child safety and terrorism, community moderators handling severity-1 locally, honest published SLAs that we change in the document rather than quietly missing                                                      |
| **Abuse at launch** — bots, spam, harassment on a young platform             | High       | High     | Trust levels gating reach, verification before reach-granting actions, registration clustering, DM request folder, per-pair notification caps, author-controlled reply settings                                                                                                          |
| **Performance regression as features land**                                  | High       | High     | Frame budget and app-size budgets that fail the build; query-count assertions in integration tests; k6 load stages before each release                                                                                                                                                   |
| **Privacy or authorization bug**                                             | Medium     | Critical | One visibility evaluator, matrix tests over both enums, deny-by-default startup check, authorization tests as a build gate, P0 classification for any authorization defect                                                                                                               |
| **Legal exposure in a new market**                                           | Medium     | High     | 18-item legal review list in `PRIVACY_MODEL.md#legal-review` gates each market launch. We do not claim compliance                                                                                                                                                                        |
| **Feature creep before v1 ships**                                            | High       | Medium   | §6.1 is a closed list. Anything else is P1 or later, tracked in `../ROADMAP.md`. Scope additions require removing something                                                                                                                                                              |
| **Creator supply** — no creators means no discovery content                  | Medium     | Medium   | Creator identity is a variant of a normal account (no separate onboarding), insights from day one, and no reach throttling to sell back                                                                                                                                                  |
| **Trust deficit** — "why would I leave the platform my family is on"         | High       | High     | Honesty as positioning (P5, P6): published reversal rates, plain-language privacy, explicit statements about what we do not do. This is slow and it is the only durable answer                                                                                                           |
| **Single-region outage**                                                     | Low        | High     | Multi-AZ, tested restores, documented degradation per dependency, honest in-product status via `GET /meta/status`                                                                                                                                                                        |

## 10. Open questions requiring legal review

Tracked authoritatively in **`docs/security/PRIVACY_MODEL.md#legal-review`** (18 items) — not
duplicated here to avoid divergence. The items that gate v1 public launch specifically:

1. Lawful basis for each data category (item 1)
2. Privacy notice and per-purpose consent copy (item 3)
3. Processor inventory and DPAs (item 5)
4. Breach-notification thresholds and templates (item 8)
5. Law-enforcement request handling (item 11)
6. Terms of service aligned to the enforcement ladder (item 16)

The items that gate **allowing under-18 accounts** in India, EU/UK and the US: item 6 (age assurance
and verifiable parental consent). Until that is cleared, `MINOR_13_17` accounts run with the forced
protective defaults in `PRIVACY_MODEL.md` §10.1 and under-13 signup is refused.
