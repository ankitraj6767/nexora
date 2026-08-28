# Nexora — Information Architecture

> Navigation, routes, auth requirements and SEO indexability for every surface.
> Screen IDs referenced here are defined in `SCREEN_INVENTORY.md`.

---

## 1. Mobile navigation

Bottom navigation, five items, fixed. Notifications live in the top bar, not the bottom, because a
badge in the primary nav trains compulsive checking and we would rather it be a deliberate visit.

```
┌──────────────────────────── Top bar (contextual) ─────────────────────────────┐
│  Nexora            [ Search ]                    [ Notifications ]  [ DM ]?   │
└───────────────────────────────────────────────────────────────────────────────┘

  Home            Discover          ( + )           Messages          Profile
  feed            explore/search    composer        inbox             own profile
```

```
Home
├── Story tray (horizontal)                       → Story viewer
├── Feed switcher: For you · Following · Friends · Communities
├── Feed cards                                    → Post detail → Comments
│   └── overflow: save · copy link · not interested · hide · mute · report
└── Pull to refresh · infinite scroll

Discover
├── Search entry (persistent)                     → Search results (tabs)
├── Trending topics
├── People you may know
├── Communities for you
├── Recommended posts
└── Short video entry                             → Short video feed (immersive)

Create  (modal, not a tab destination)
├── Post          (default)
├── Story
├── Short video
├── Poll
└── Go live       (absent in v1 — not shown, not greyed out)

Messages
├── Filter: All · Unread · Requests
├── Conversation list                             → Conversation
├── New message                                   → Recipient picker
└── New group                                     → Group creation

Profile
├── Header: avatar, cover, name, handle, bio, links, counts
├── Tabs: Posts · Media · Videos · Tagged · Communities
├── Own profile: Edit · Insights (creator/business) · Saved · Archive
└── Settings entry                                → Settings tree
```

**Why Create is a modal, not a tab.** A tab implies a place you can be. Composing is a task you
finish or abandon. The modal keeps the underlying context so dismissing returns you exactly where
you were, and the draft autosaves so dismissing never loses work.

## 2. Web navigation

Three columns above 1280px, two columns 1024–1280px (right rail drops), single column below 1024px
with the left rail collapsing to icons and then to a bottom bar below 768px.

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│ Nexora    [ Search ⌘K ]                                    [ Create ]  [ Avatar ]│
├───────────────┬──────────────────────────────────┬───────────────────────────────┤
│ Home          │                                  │  Suggested for you            │
│ Discover      │      Feed switcher               │  ├ person · Follow            │
│ Messages   ③  │                                  │  └ person · Follow            │
│ Notifications ⑦│      ┌────────────────────┐      │                               │
│ Communities   │      │  Composer (inline) │      │  Trending                     │
│ Saved         │      └────────────────────┘      │  ├ #topic                     │
│ Events        │                                  │  └ #topic                     │
│ Profile       │      ┌────────────────────┐      │                               │
│ ───────────   │      │  Post card         │      │  Active communities           │
│ Settings      │      └────────────────────┘      │                               │
│ Creator Studio│           …infinite scroll       │  Upcoming events              │
└───────────────┴──────────────────────────────────┴───────────────────────────────┘
```

The right rail is **three cards maximum** and is the first thing to go at narrow widths. Nothing in
it is required to use the product — it is discovery, and discovery is a side dish (`PRD.md` P1).

Keyboard: `⌘K`/`Ctrl+K` command palette, `g h` home, `g d` discover, `g m` messages, `g n`
notifications, `c` compose, `/` search, `j`/`k` feed navigation, `l` react, `r` reply, `Esc` dismiss.
Full keyboard operation is a release gate, not an enhancement.

## 3. Admin navigation

Separate deployable, separate origin, separate cookie. No product surfaces at all — a staff account
cannot post, follow, or message (`RBAC_MATRIX.md` §4).

```
Nexora Admin
├── Overview            DAU/WAU/MAU, new users, retention, content volume,
│                       open cases, SLA attainment, incidents
├── Moderation
│   ├── Queues          SEV_CRITICAL · MINOR_SAFETY · SEV_HIGH · SEV_STANDARD · SEV_LOW
│   │                   COMMUNITY_ESCALATION · ACCOUNT_SECURITY · LEGAL_ORDERS · IP_LEGAL
│   │                   LOW_CREDIBILITY · APPEALS · QUALITY_SAMPLE
│   ├── Case detail     evidence (blurred) · triage breakdown · history · decision form
│   ├── Appeals
│   ├── Policy          taxonomy, severities, SLAs, triage weights  (TRUST_SAFETY_ADMIN)
│   └── My wellbeing    category opt-outs, exposure ledger, my audit trail
├── Users
│   ├── Search          handle / id / verified-contact hash. No bulk export.
│   ├── Account detail  state, dates, strike summary, risk signals, sessions, case history
│   └── Data requests   export / deletion, verification, execution
├── Content             posts · comments · stories · videos · communities · pages
├── Security
│   ├── Alerts          suspicious logins, ATO signals, rate-limit violations, scraping
│   ├── Sessions        list / revoke for a subject account
│   └── Blocklists      IP / ASN / device signals, all time-boxed
├── Operations
│   ├── Feature flags   definitions, targeting, rollout, kill switches
│   ├── Configuration   limits, rate limits, branding, locales
│   └── Announcements
├── Staff               accounts, roles, MFA posture, access review
└── Audit               searchable, exportable with two-person approval
```

## 4. Web routes

**Public** = reachable without a session. **Indexable** = eligible for search engines, _subject to_
`privacy.search_engine_indexing` and profile visibility — the route being indexable is a
precondition, never a guarantee (`PRIVACY_MODEL.md` §2.3 #23).

| Route                                                                                               | Auth                        | Indexable   | Screen                | Notes                                                                                                                 |
| --------------------------------------------------------------------------------------------------- | --------------------------- | ----------- | --------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------- | --- |
| `/`                                                                                                 | Public                      | Yes         | `LAND-01` / `HOME-01` | Marketing landing when anonymous; feed when authenticated. Anonymous visitors never download the authenticated bundle |
| `/@:handle`                                                                                         | Public                      | Conditional | `PROF-02`             | SSR. `noindex` unless visibility is `EVERYONE` **and** indexing is on                                                 |
| `/@:handle/media` · `/videos` · `/communities`                                                      | Public                      | Conditional | `PROF-05..07`         |                                                                                                                       |
| `/@:handle/followers` · `/following` · `/friends`                                                   | Auth                        | No          | `PROF-08..10`         | Gated by list-visibility settings                                                                                     |
| `/p/:postId`                                                                                        | Public                      | Conditional | `HOME-03`             | `PUBLIC` posts only; OpenGraph + JSON-LD when indexable                                                               |
| `/c/:slug`                                                                                          | Public                      | Conditional | `COMM-02`             | `PUBLIC` communities only                                                                                             |
| `/c/:slug/members` · `/rules` · `/moderation`                                                       | Auth                        | No          | `COMM-04..06`         | Moderation requires `IsCommunityModerator`                                                                            |
| `/pages/:slug`                                                                                      | Public                      | Yes         | `PAGE-01`             | Business pages are meant to be found                                                                                  |
| `/e/:eventId`                                                                                       | Public                      | Conditional | `EVNT-02`             | `PUBLIC` events only                                                                                                  |
| `/t/:hashtag`                                                                                       | Public                      | Conditional | `DISC-03`             | Aggregates `PUBLIC` posts only                                                                                        |
| `/explore` · `/explore/people` · `/communities` · `/events`                                         | Public                      | Yes         | `DISC-01..02`         | Anonymous sees `PUBLIC` content only                                                                                  |
| `/search?q=`                                                                                        | Public                      | **No**      | `DISC-06`             | `noindex` always — indexing a search-results page is an SEO anti-pattern and a privacy leak                           |
| `/video`                                                                                            | Public                      | No          | `SVID-01`             | Immersive short video                                                                                                 |
| `/login` · `/signup` · `/verify` · `/forgot-password` · `/reset/:token` · `/mfa` · `/device-verify` | Public                      | No          | `AUTH-03..09`         | `noindex`, `Referrer-Policy: no-referrer` on token pages                                                              |
| `/onboarding/*`                                                                                     | Auth                        | No          | `ONB-01..09`          | Step machine; resumable                                                                                               |
| `/feed/following` · `/friends` · `/communities`                                                     | Auth                        | No          | `HOME-01`             |                                                                                                                       |
| `/messages` · `/messages/:conversationId` · `/messages/requests`                                    | Auth                        | No          | `MSG-01..03`          |                                                                                                                       |
| `/notifications[/mentions                                                                           | requests                    | security]`  | Auth                  | No                                                                                                                    | `NOTF-01..04` |     |
| `/saved` · `/archive`                                                                               | Auth                        | No          | `PROF-11..12`         |                                                                                                                       |
| `/settings/*`                                                                                       | Auth                        | No          | `SET-01..14`          |                                                                                                                       |
| `/creator/*`                                                                                        | Auth + `CREATOR`/`BUSINESS` | No          | `CRTR-01..05`         | Inside `apps/web` in v1; extractable                                                                                  |
| `/legal/terms` · `/privacy` · `/guidelines` · `/transparency`                                       | Public                      | Yes         | —                     | Static, MDX                                                                                                           |
| `/status`                                                                                           | Public                      | Yes         | —                     | Reads `GET /api/v1/meta/status`; honest degradation                                                                   |
| `/robots.txt` · `/sitemap.xml` · `/sitemap/:shard.xml`                                              | Public                      | —           | —                     | Sitemap contains only opted-in, `EVERYONE`-visible profiles and `PUBLIC` posts                                        |

### 4.1 SEO rules

| Rule                                    | Implementation                                                                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Private content never leaks through SEO | `generateMetadata` calls the same privacy gate as the API. When denied it emits `noindex, nofollow`, no OpenGraph description, no JSON-LD, and the route 404s for anonymous visitors |
| Default is `noindex`                    | Every authenticated route sets it at the layout level. Indexability is opt-in per route **and** per user setting                                                                     |
| Canonical URLs                          | `/@:handle` is canonical for a profile. A handle change 301s from the old handle for 30 days, then 410s                                                                              |
| Structured data                         | `Person` / `Organization` for profiles, `SocialMediaPosting` for posts, `Event` for events — only when indexable                                                                     |
| Sitemap                                 | Sharded 50 000 URLs per file, regenerated hourly from opted-in content only                                                                                                          |
| No search-results indexing              | `/search` and `/explore/*?q=` are always `noindex`                                                                                                                                   |

## 5. Mobile deep links

Scheme `nexora://` plus universal links (`https://nexora.example/...`) so a link works whether or not
the app is installed. Both resolve through one route table.

| Deep link                             | Universal link             | Destination              | Unauthenticated behaviour                      |
| ------------------------------------- | -------------------------- | ------------------------ | ---------------------------------------------- |
| `nexora://home`                       | `/`                        | Home feed                | → Welcome, then resume                         |
| `nexora://profile/:handle`            | `/@:handle`                | Profile                  | Public profile visible; actions prompt sign-in |
| `nexora://post/:postId`               | `/p/:postId`               | Post detail              | `PUBLIC` visible, else sign-in then re-check   |
| `nexora://post/:postId/comments`      | `/p/:postId#comments`      | Comments                 |                                                |
| `nexora://community/:slug`            | `/c/:slug`                 | Community                |                                                |
| `nexora://event/:eventId`             | `/e/:eventId`              | Event                    |                                                |
| `nexora://page/:slug`                 | `/pages/:slug`             | Page                     |                                                |
| `nexora://hashtag/:tag`               | `/t/:tag`                  | Hashtag feed             |                                                |
| `nexora://messages` · `/messages/:id` | `/messages/:id`            | Inbox / conversation     | Sign-in required                               |
| `nexora://notifications`              | `/notifications`           | Notifications            | Sign-in required                               |
| `nexora://story/:userId`              | —                          | Story viewer             | Sign-in required                               |
| `nexora://video/:itemId`              | `/video/:itemId`           | Short video              |                                                |
| `nexora://compose?text=&audience=`    | —                          | Composer, prefilled      | Sign-in required                               |
| `nexora://settings/privacy`           | `/settings/privacy`        | Privacy settings         | Sign-in required                               |
| `nexora://verify?token=`              | `/verify?token=`           | Verification             | Anonymous by design                            |
| `nexora://reset?token=`               | `/reset/:token`            | Password reset           | Anonymous by design                            |
| `nexora://appeal/:decisionId`         | —                          | Appeal form              | Sign-in required                               |
| `nexora://account-status`             | `/settings/account-status` | Strikes and appeal state | Sign-in required                               |

**Deep-link rules.** A link never bypasses authorization — it navigates, then the destination
authorizes and may 404. Pending links survive the auth flow and resume after sign-in. Every link is
validated against this table; an unknown path lands on Home rather than a blank screen. Tokens in
verification and reset links are single-use and never logged.

## 6. Navigation invariants

1. **Back always works.** Every push has a pop; the composer modal returns to its origin.
2. **State survives.** Feed scroll position, selected feed tab, and draft content survive navigation
   and process death (feed position for 30 minutes, drafts indefinitely).
3. **Max depth 3 from a tab root** before a screen must be dismissible in one action.
4. **No dead ends.** Every empty state has a primary action; every error state has retry.
5. **No feature is only reachable from a notification.** Anything a notification links to also has a
   navigable path.
6. **Absent, not greyed out.** A v1-absent feature (live, calls, marketplace) does not appear in
   navigation at all (`PRD.md` P7).
