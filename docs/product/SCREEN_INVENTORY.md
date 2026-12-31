# Nexora — Screen Inventory

> Every screen, its platforms, and the states it must implement before it can be called done
> (`PRD.md` P7). Routes in `INFORMATION_ARCHITECTURE.md`. Endpoints in `../api/API_SPEC.md`.

**Platforms**: `W` web · `M` mobile · `A` admin.

**State codes** — the required-states contract:

| Code | State      | Meaning                                                              |
| ---- | ---------- | -------------------------------------------------------------------- |
| `L`  | Loading    | Spinner or progress for a first, uncached load                       |
| `K`  | Skeleton   | Shaped placeholder matching the final layout, so nothing jumps       |
| `E`  | Empty      | Zero results, **with a primary action**                              |
| `X`  | Error      | Failure with a human message and a retry                             |
| `O`  | Offline    | Explicit offline treatment; cached content shown where available     |
| `R`  | Retry      | An action to re-attempt without losing input                         |
| `P`  | Pagination | Loading-more indicator, end-of-list treatment, cursor error handling |
| `D`  | Disabled   | Unavailable actions visibly and semantically disabled with a reason  |
| `C`  | Confirm    | Destructive or irreversible actions require confirmation             |
| `S`  | Success    | Explicit confirmation of a completed action                          |

A screen is not complete until every code listed for it is implemented **and** covered by a test.
`—` means the state is genuinely not applicable (documented per row, not assumed).

---

## 1. Authentication

| ID        | Screen              | Platforms | Purpose                                                              | States          | Primary endpoints                                                      |
| --------- | ------------------- | --------- | -------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------- |
| `AUTH-01` | Splash              | M         | Restore session, check version floor, route                          | `L X O R`       | `GET /api/v1/meta/minimum-versions`, `POST /api/v1/auth/token/refresh` |
| `AUTH-02` | Welcome             | W M       | First impression, value proposition, sign-in/up entry                | `L O`           | —                                                                      |
| `AUTH-03` | Sign up             | W M       | Email or phone, password, birth date, terms                          | `L X R D C S`   | `POST /api/v1/auth/signup`                                             |
| `AUTH-04` | Log in              | W M       | Credentials, provider buttons (hidden when unconfigured)             | `L X R D S`     | `POST /api/v1/auth/login`                                              |
| `AUTH-05` | Verify contact      | W M       | 6-digit code, resend with cooldown, change contact                   | `L X R D S`     | `POST /api/v1/auth/verify`, `/verify/resend`                           |
| `AUTH-06` | Forgot password     | W M       | Request a reset; response is always identical                        | `L X R S`       | `POST /api/v1/auth/password/reset/request`                             |
| `AUTH-07` | Reset password      | W M       | New password with a strength meter                                   | `L X R D S`     | `POST /api/v1/auth/password/reset/complete`                            |
| `AUTH-08` | MFA challenge       | W M A     | TOTP or recovery code, attempts remaining                            | `L X R D S`     | `POST /api/v1/auth/login/mfa`                                          |
| `AUTH-09` | Device verification | W M       | New-device code, "this wasn't me" escape hatch                       | `L X R S`       | `POST /api/v1/auth/verify`                                             |
| `AUTH-10` | Forced update       | M         | Version floor not met, store link                                    | `— ` (terminal) | `GET /api/v1/meta/minimum-versions`                                    |
| `AUTH-11` | Suspended notice    | W M       | Rule, duration, appeal, export — reachable because login still works | `L X R`         | `GET /api/v1/users/me/account-status`                                  |

## 2. Onboarding

| ID       | Screen                         | Platforms | Purpose                                                                     | States          | Primary endpoints                                                                   |
| -------- | ------------------------------ | --------- | --------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------- |
| `ONB-01` | Intro                          | W M       | What Nexora is, three cards, skip to feed                                   | `L O`           | `GET /api/v1/users/me/onboarding`                                                   |
| `ONB-02` | Handle + name                  | W M       | Handle with live availability, display name                                 | `L X R D S`     | `GET /api/v1/users/handle-available`, `PATCH /api/v1/users/me`                      |
| `ONB-03` | Avatar                         | W M       | Camera/gallery, crop, skip → monogram                                       | `L X R P S`     | `POST /api/v1/media/upload-tickets`, `PATCH /api/v1/users/me`                       |
| `ONB-04` | Bio                            | W M       | 300 chars, live counter, skip                                               | `L X R S`       | `PATCH /api/v1/users/me`                                                            |
| `ONB-05` | Interests, languages, location | W M       | Min 3 interests to continue, or skip                                        | `L K E X R S`   | `GET /api/v1/meta/interests`, `PATCH /api/v1/users/me`                              |
| `ONB-06` | Contact discovery consent      | W M       | Explicit consent, explains hashing, skip                                    | `L X R D C S`   | `POST /api/v1/identity/contacts/discover`                                           |
| `ONB-07` | Suggested people               | W M       | Follow/friend inline, optimistic                                            | `L K E X R P S` | `GET /api/v1/recommendations/people`, `POST /api/v1/users/{id}/follow`              |
| `ONB-08` | Suggested communities          | W M       | Join inline; the strongest cold-start lever                                 | `L K E X R P S` | `GET /api/v1/communities/recommended`, `POST /api/v1/communities/{id}/join`         |
| `ONB-09` | Privacy review + notifications | W M       | Shows the protective defaults already applied; OS permission with rationale | `L X R D S`     | `GET/PUT /api/v1/users/me/privacy`, `PUT /api/v1/users/me/notification-preferences` |

## 3. Home

| ID        | Screen             | Platforms | Purpose                                                                   | States            | Primary endpoints                                                             |
| --------- | ------------------ | --------- | ------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------- |
| `HOME-01` | Feed               | W M       | Ranked home + Following/Friends/Communities switcher, story tray          | `L K E X O R P S` | `GET /api/v1/feed/home`, `/following`, `/friends`, `GET /api/v1/stories/tray` |
| `HOME-02` | Composer           | W M       | Text, media, audience, reply settings, mentions, alt text, poll, autosave | `L X O R P D C S` | `POST /api/v1/media/upload-tickets`, `POST /api/v1/posts`                     |
| `HOME-03` | Post detail        | W M       | Full post, entities, media viewer, comments                               | `L K E X O R P`   | `GET /api/v1/posts/{id}`, `/comments`                                         |
| `HOME-04` | Comments thread    | W M       | Sorting, replies to depth 3, optimistic insert                            | `L K E X O R P S` | `GET /api/v1/posts/{id}/comments`, `POST` same                                |
| `HOME-05` | Reactions sheet    | W M       | Six types, who reacted, filter by type                                    | `L K E X P`       | `PUT /api/v1/posts/{id}/reactions`, `GET` same                                |
| `HOME-06` | Share dialog       | W M       | Copy link, repost, quote, send in a message                               | `L X R D S`       | `POST /api/v1/posts/{id}/repost`                                              |
| `HOME-07` | Media viewer       | W M       | Pinch zoom, swipe gallery, alt text, save                                 | `L X R P`         | `GET /api/v1/media/{id}/url`                                                  |
| `HOME-08` | Post overflow menu | W M       | Save, copy link, not interested, hide, mute, report, delete               | `D C S`           | `POST /api/v1/feed/{id}/not-interested`, `POST /api/v1/reports`               |
| `HOME-09` | Report sheet       | W M       | Reason picker, detail, "also block"                                       | `L X R D C S`     | `GET /api/v1/reports/reasons`, `POST /api/v1/reports`                         |

## 4. Discover

| ID        | Screen                | Platforms | Purpose                                                   | States          | Primary endpoints                                         |
| --------- | --------------------- | --------- | --------------------------------------------------------- | --------------- | --------------------------------------------------------- |
| `DISC-01` | Explore               | W M       | Trending, suggested people/communities, recommended posts | `L K E X O R P` | `GET /api/v1/feed/discover`, `/search/trending`           |
| `DISC-02` | Trending topics       | W M       | Hashtags with volume and a transparency note              | `L K E X R P`   | `GET /api/v1/search/trending`                             |
| `DISC-03` | Hashtag feed          | W M       | Public posts for a tag, follow the tag                    | `L K E X R P S` | `GET /api/v1/search?type=posts&q=%23tag`                  |
| `DISC-04` | Suggested people      | W M       | Reason shown ("2 mutual friends"), dismissible            | `L K E X R P S` | `GET /api/v1/recommendations/people`                      |
| `DISC-05` | Suggested communities | W M       | Category filters                                          | `L K E X R P S` | `GET /api/v1/communities/recommended`                     |
| `DISC-06` | Search                | W M       | Autocomplete, recents, tabs, filters, safe search         | `L K E X O R P` | `GET /api/v1/search`, `/search/suggest`, `/search/recent` |

## 5. Profiles

| ID        | Screen                     | Platforms | Purpose                                                          | States              | Primary endpoints                                             |
| --------- | -------------------------- | --------- | ---------------------------------------------------------------- | ------------------- | ------------------------------------------------------------- |
| `PROF-01` | Own profile                | W M       | Header, counts, tabs, edit, insights entry                       | `L K E X O R P`     | `GET /api/v1/users/me`, `/users/{id}/posts`                   |
| `PROF-02` | Other user profile         | W M       | Relationship-aware actions; SSR + SEO on web when permitted      | `L K E X O R P D S` | `GET /api/v1/users/{handle}`, `/relationship`                 |
| `PROF-03` | Edit profile               | W M       | Avatar, cover, name, bio, links, pronouns, location              | `L X R D C S`       | `PATCH /api/v1/users/me`, `POST /api/v1/media/upload-tickets` |
| `PROF-04` | Private/blocked profile    | W M       | Honest "not available" — identical for private, blocked, deleted | `— `                | `GET /api/v1/users/{handle}` → 404                            |
| `PROF-05` | Media tab                  | W M       | Grid, lazy, blurhash placeholders                                | `L K E X R P`       | `GET /api/v1/users/{id}/media`                                |
| `PROF-06` | Videos tab                 | W M       | Grid with durations                                              | `L K E X R P`       | `GET /api/v1/users/{id}/posts?kind=VIDEO`                     |
| `PROF-07` | Tagged tab                 | W M       | Approved tags only                                               | `L K E X R P`       | `GET /api/v1/users/{id}/tagged`                               |
| `PROF-08` | Followers                  | W M       | Search within, follow inline                                     | `L K E X R P S`     | `GET /api/v1/users/{id}/followers`                            |
| `PROF-09` | Following                  | W M       | Same                                                             | `L K E X R P S`     | `GET /api/v1/users/{id}/following`                            |
| `PROF-10` | Friends                    | W M       | Mutual friends surfaced                                          | `L K E X R P S`     | `GET /api/v1/users/{id}/friends`                              |
| `PROF-11` | Saved                      | W M       | Bookmarks with collections (P2)                                  | `L K E X R P`       | `GET /api/v1/users/me/bookmarks`                              |
| `PROF-12` | Archive                    | W M       | Archived posts and expired stories                               | `L K E X R P`       | `GET /api/v1/stories/archive`                                 |
| `PROF-13` | Relationship actions sheet | W M       | Follow, friend, close friend, mute, restrict, block, report      | `L X R D C S`       | `POST /api/v1/users/{id}/*`                                   |

## 6. Stories

| ID        | Screen        | Platforms | Purpose                                          | States            | Primary endpoints                                           |
| --------- | ------------- | --------- | ------------------------------------------------ | ----------------- | ----------------------------------------------------------- |
| `STOR-01` | Story tray    | W M       | Horizontal, unseen-first, own-story entry        | `L K E X O R`     | `GET /api/v1/stories/tray`                                  |
| `STOR-02` | Story viewer  | W M       | Segment progress, tap/swipe, pause, reply, react | `L X O R`         | `GET /api/v1/stories/{id}`, `POST /{id}/view`               |
| `STOR-03` | Create story  | W M       | Camera/gallery, text, stickers, poll, audience   | `L X O R P D C S` | `POST /api/v1/media/upload-tickets`, `POST /api/v1/stories` |
| `STOR-04` | Story viewers | W M       | Who viewed, completion, reactions                | `L K E X R P`     | `GET /api/v1/stories/{id}/viewers`                          |

## 7. Short video

| ID        | Screen                    | Platforms | Purpose                                                       | States            | Primary endpoints                                              |
| --------- | ------------------------- | --------- | ------------------------------------------------------------- | ----------------- | -------------------------------------------------------------- |
| `SVID-01` | Immersive feed            | W M       | Full-screen vertical, autoplay (Wi-Fi default), preload limit | `L K E X O R P`   | `GET /api/v1/shortvideo/feed`, `POST /{id}/watch-events`       |
| `SVID-02` | Comments overlay          | W M       | Bottom sheet over the playing video                           | `L K E X R P S`   | `GET/POST /api/v1/posts/{id}/comments`                         |
| `SVID-03` | Upload                    | W M       | Pick, trim, cover frame, caption, hashtags, audience          | `L X O R P D C S` | `POST /api/v1/media/upload-tickets`, `POST /api/v1/shortvideo` |
| `SVID-04` | Creator profile (in-feed) | W M       | Follow without leaving the feed                               | `L X R D S`       | `GET /api/v1/users/{handle}`                                   |

## 8. Messaging

| ID       | Screen                     | Platforms | Purpose                                                                                          | States              | Primary endpoints                                                                                                              |
| -------- | -------------------------- | --------- | ------------------------------------------------------------------------------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `MSG-01` | Inbox                      | W M       | All/Unread/Requests, search, unread counts                                                       | `L K E X O R P`     | `GET /api/v1/messaging/conversations`                                                                                          |
| `MSG-02` | Conversation               | W M       | Bubbles, delivery states, typing, attachments, reply                                             | `L K E X O R P S`   | `GET /api/v1/messaging/conversations/{id}/messages`, WS `MSG_SEND`                                                             |
| `MSG-03` | Requests folder            | W M       | Preview hidden until accepted, bulk decline                                                      | `L K E X R P D C S` | `GET /api/v1/messaging/conversations?filter=requests`                                                                          |
| `MSG-04` | New message                | W M       | Recipient picker showing who may be messaged                                                     | `L K E X R D S`     | `GET /api/v1/search?type=people`, `POST /api/v1/messaging/conversations`                                                       |
| `MSG-05` | Group creation             | W M       | Members, name, avatar                                                                            | `L X R D C S`       | `POST /api/v1/messaging/conversations`                                                                                         |
| `MSG-06` | Group details              | W M       | Participants, roles, mute, leave, media                                                          | `L K E X R P D C S` | `GET/PATCH /api/v1/messaging/conversations/{id}`                                                                               |
| `MSG-07` | Group media gallery        | W M       | Web `/messages/[conversationId]/details/media`; native `/messages/:conversationId/details/media` | `L X R P`           | `GET /api/v1/conversations/{conversationId}/media/page?limit=&cursor=` — bounded `Page<MessageView>`; empty pages may continue |
| `MSG-08` | Conversation info + report | W M       | The plain "not end-to-end encrypted" statement lives here                                        | `L X R D C S`       | `POST /api/v1/messaging/conversations/{id}/report`                                                                             |
| `MSG-09` | Search conversations       | W M       | Across conversation names and participants                                                       | `L K E X R P`       | `GET /api/v1/messaging/conversations?q=`                                                                                       |

## 9. Notifications

| ID        | Screen   | Platforms | Purpose                                              | States              | Primary endpoints                                           |
| --------- | -------- | --------- | ---------------------------------------------------- | ------------------- | ----------------------------------------------------------- |
| `NOTF-01` | All      | W M       | Grouped, unread markers, mark-all-read               | `L K E X O R P S`   | `GET /api/v1/notifications`, `POST /notifications/read-all` |
| `NOTF-02` | Mentions | W M       | Mentions and tags only                               | `L K E X R P`       | `GET /api/v1/notifications?category=mentions`               |
| `NOTF-03` | Requests | W M       | Friend and follow requests, community invites        | `L K E X R P D C S` | `GET /api/v1/users/me/friend-requests`                      |
| `NOTF-04` | Security | W M       | New sign-ins, credential changes; never grouped away | `L K E X R P`       | `GET /api/v1/notifications?category=security`               |

## 10. Communities

| ID        | Screen               | Platforms | Purpose                                                          | States              | Primary endpoints                                                           |
| --------- | -------------------- | --------- | ---------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------- |
| `COMM-01` | Discover communities | W M       | Categories, search, recommendations                              | `L K E X R P S`     | `GET /api/v1/communities/discover`                                          |
| `COMM-02` | Community home       | W M       | Header, rules preview, join/leave, feed                          | `L K E X O R P D S` | `GET /api/v1/communities/{slug}`, `/posts`                                  |
| `COMM-03` | Community composer   | W M       | Rules reminder inline, flair (P2)                                | `L X R P D C S`     | `POST /api/v1/communities/{id}/posts`                                       |
| `COMM-04` | Members              | W M       | Roles, search, moderator actions                                 | `L K E X R P D C S` | `GET /api/v1/communities/{id}/members`                                      |
| `COMM-05` | Rules                | W M       | Full rules, edit for moderators                                  | `L E X R D C S`     | `GET/PUT /api/v1/communities/{id}/rules`                                    |
| `COMM-06` | Moderation console   | W M       | Approval queue, reports, bans, log, escalate                     | `L K E X R P D C S` | `GET /api/v1/communities/{id}/join-requests`, `/reports`, `/moderation-log` |
| `COMM-07` | Create community     | W M       | Name, slug, visibility, rules, approval setting                  | `L X R D C S`       | `POST /api/v1/communities`                                                  |
| `COMM-08` | Join request pending | W M       | Honest waiting state, cancel                                     | `L X R C S`         | `POST /api/v1/communities/{id}/join`                                        |
| `COMM-09` | Private / banned     | W M       | Not-found for private; the ban notice was delivered when applied | `—`                 | → 404                                                                       |

## 11. Pages

| ID        | Screen          | Platforms | Purpose                                          | States              | Primary endpoints                             |
| --------- | --------------- | --------- | ------------------------------------------------ | ------------------- | --------------------------------------------- |
| `PAGE-01` | Page view       | W M       | Header, CTA, posts, contact, events; SSR + SEO   | `L K E X O R P D S` | `GET /api/v1/pages/{slug}`                    |
| `PAGE-02` | Create page     | W M       | Category, name, slug, contact, CTA               | `L X R D C S`       | `POST /api/v1/pages`                          |
| `PAGE-03` | Page management | W         | Details, roles, posting-as context               | `L K E X R D C S`   | `PATCH /api/v1/pages/{id}`, `PUT /{id}/roles` |
| `PAGE-04` | Page insights   | W         | Reach, engagement, follower growth, demographics | `L K E X R`         | `GET /api/v1/pages/{id}/insights`             |

## 12. Events

| ID        | Screen          | Platforms | Purpose                                                             | States              | Primary endpoints                                                                |
| --------- | --------------- | --------- | ------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------- |
| `EVNT-01` | Discover events | W M       | Upcoming public events; inclusive UTC start-date range at `/events` | `L K E X R P`       | `GET /api/v1/events`, `GET /api/v1/events/by-date?from=&through=&limit=&cursor=` |
| `EVNT-02` | Event detail    | W M       | When, where, RSVP, attendees, discussion                            | `L K E X O R P D S` | `GET /api/v1/events/{id}`, `POST /{id}/rsvp`                                     |
| `EVNT-03` | Create event    | W M       | Title, time, timezone, location or online, visibility               | `L X R D C S`       | `POST /api/v1/events`                                                            |
| `EVNT-04` | Attendees       | W M       | Going / interested, invite more                                     | `L K E X R P S`     | `GET /api/v1/events/{id}/attendees`                                              |

## 13. Settings

| ID       | Screen               | Platforms | Purpose                                                           | States            | Primary endpoints                                    |
| -------- | -------------------- | --------- | ----------------------------------------------------------------- | ----------------- | ---------------------------------------------------- |
| `SET-01` | Settings root        | W M       | Grouped list, search within settings                              | `L X O R`         | —                                                    |
| `SET-02` | Account              | W M       | Email, phone, handle, birth date (read-only)                      | `L X R D C S`     | `GET /api/v1/users/me`, `POST /users/me/contacts/*`  |
| `SET-03` | **Privacy**          | W M       | All 30 controls, one screen, plain language, grouped              | `L X R D C S`     | `GET/PUT /api/v1/users/me/privacy`                   |
| `SET-04` | Security             | W M       | Password, MFA, passkeys, recovery codes                           | `L X R D C S`     | `GET /api/v1/auth/mfa`, `POST /auth/password/change` |
| `SET-05` | Sessions and devices | W M       | List, current marker, revoke one or all                           | `L K E X R P C S` | `GET /api/v1/auth/sessions`, `DELETE /{id}`          |
| `SET-06` | Notifications        | W M       | Per category, per channel                                         | `L X R D S`       | `GET/PUT /api/v1/users/me/notification-preferences`  |
| `SET-07` | Appearance           | W M       | Light/dark/system, text size, data saver                          | `— S`             | Local                                                |
| `SET-08` | Accessibility        | W M       | Reduced motion, high contrast, always-show-alt-text, captions     | `— S`             | Local                                                |
| `SET-09` | Language and region  | W M       | App language, content languages, timezone                         | `L X R S`         | `PATCH /api/v1/users/me`                             |
| `SET-10` | Blocked accounts     | W M       | List, unblock with confirmation                                   | `L K E X R P C S` | `GET /api/v1/users/me/blocks`                        |
| `SET-11` | Muted and restricted | W M       | Users and keywords                                                | `L K E X R P C S` | `GET /api/v1/users/me/mutes`                         |
| `SET-12` | Your data            | W M       | Export request, status, download, history                         | `L K E X R P C S` | `POST /api/v1/users/me/data/exports`                 |
| `SET-13` | Deactivate or delete | W M       | Deactivation offered first; deletion with the full honest summary | `L X R D C S`     | `POST /users/me/deactivate`, `DELETE /users/me`      |
| `SET-14` | Account status       | W M       | Active strikes, rules cited, expiry dates, appeal state           | `L K E X R`       | `GET /api/v1/users/me/account-status`                |
| `SET-15` | About and legal      | W M       | Version, terms, privacy, guidelines, transparency, status         | `— `              | Static                                               |

## 14. Admin

| ID       | Screen                  | Platforms | Purpose                                                                       | States              | Primary endpoints                                          |
| -------- | ----------------------- | --------- | ----------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------- |
| `ADM-01` | Sign in                 | A         | Staff login with mandatory MFA                                                | `L X R D S`         | `POST /api/v1/auth/login`, `/login/mfa`                    |
| `ADM-02` | Overview                | A         | DAU/WAU/MAU, new users, retention, content volume, open cases, SLA, incidents | `L K E X R`         | `GET /api/v1/admin/dashboard`                              |
| `ADM-03` | Moderation queues       | A         | 12 queues, depth, oldest-case age, SLA status, claim next                     | `L K E X R P D S`   | `GET /api/v1/moderation/queues`, `POST /{name}/claim-next` |
| `ADM-04` | Case detail             | A         | Itemised triage score, blurred evidence, subject history, decision form       | `L K E X R D C S`   | `GET /api/v1/moderation/cases/{id}`, `POST /{id}/decision` |
| `ADM-05` | Case evidence viewer    | A         | Blur-by-default, per-item reveal (separately audited)                         | `L X R C`           | `GET /api/v1/moderation/cases/{id}/evidence`               |
| `ADM-06` | Conversation evidence   | A         | The bounded reported window, with the access banner                           | `L X R C`           | `GET /api/v1/moderation/cases/{id}/messages`               |
| `ADM-07` | Appeals                 | A         | Queue, `NotOriginalDecider` enforced, collapsed original rationale            | `L K E X R P D C S` | `GET /api/v1/moderation/appeals`                           |
| `ADM-08` | Policy management       | A         | Taxonomy, severities, SLAs, triage weights, diff preview                      | `L X R D C S`       | `GET/PUT /api/v1/moderation/policy`                        |
| `ADM-09` | My wellbeing            | A         | Category opt-outs, exposure ledger, own audit trail                           | `L K E X R S`       | `POST /api/v1/moderation/wellbeing/opt-outs`               |
| `ADM-10` | User search             | A         | Handle / id / contact hash; no bulk export                                    | `L K E X R P`       | `GET /api/v1/admin/users`                                  |
| `ADM-11` | Account detail          | A         | State, dates, strikes, risk signals, sessions, case history                   | `L K E X R P D C S` | `GET /api/v1/admin/users/{id}`                             |
| `ADM-12` | Content management      | A         | Posts, comments, stories, videos, communities, pages                          | `L K E X R P D C S` | `GET /api/v1/admin/content`                                |
| `ADM-13` | Security alerts         | A         | Suspicious logins, ATO, rate-limit violations, scraping                       | `L K E X R P D S`   | `GET /api/v1/admin/security/alerts`                        |
| `ADM-14` | Sessions and blocklists | A         | Revoke sessions, manage time-boxed blocklists                                 | `L K E X R P C S`   | `GET /api/v1/admin/users/{id}/sessions`                    |
| `ADM-15` | Feature flags           | A         | Definitions, targeting, rollout %, kill switches                              | `L K E X R D C S`   | `GET/PATCH /api/v1/admin/flags`                            |
| `ADM-16` | Configuration           | A         | Limits, rate limits, branding, locales                                        | `L X R D C S`       | `GET/PUT /api/v1/admin/config`                             |
| `ADM-17` | Announcements           | A         | Compose, target, schedule                                                     | `L X R D C S`       | `POST /api/v1/admin/announcements`                         |
| `ADM-18` | Staff and roles         | A         | Accounts, roles, MFA posture, grant/revoke with two-person approval           | `L K E X R P D C S` | `GET /api/v1/admin/staff`, `POST /admin/roles/grant`       |
| `ADM-19` | Audit log               | A         | Search by actor/target/action/time; export needs two approvers                | `L K E X R P D C S` | `GET /api/v1/admin/audit`                                  |
| `ADM-20` | Data requests           | A         | Export/deletion intake, verification, execution                               | `L K E X R P D C S` | `GET/POST /api/v1/admin/data-requests`                     |
| `ADM-21` | Approvals               | A         | Pending two-person approvals awaiting the actor                               | `L K E X R D C S`   | `POST /api/v1/admin/approvals/{id}`                        |

---

## Cross-cutting requirements

Applied to every screen above, verified as a release gate rather than per-screen:

| Requirement         | Detail                                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Screen reader       | Every interactive element labelled; heading order correct; live regions for async updates; focus moves sensibly on navigation and modal open/close |
| Keyboard            | Full operation without a pointer on W and A. Visible focus rings. No keyboard trap. `Esc` closes every overlay                                     |
| Dynamic text        | Layouts survive 200 % text scale without clipping or horizontal scroll                                                                             |
| Contrast            | WCAG AA minimum (4.5:1 body, 3:1 large text and UI boundaries) in both themes                                                                      |
| Touch targets       | 48 × 48 dp minimum on M                                                                                                                            |
| Reduced motion      | `prefers-reduced-motion` removes non-essential animation; progress and loading remain legible                                                      |
| Error copy          | Names what happened and what to do next. No error code shown to a user without a human sentence beside it                                          |
| Destructive actions | Confirmation with the consequence stated, and an undo path where one is technically possible                                                       |
| Offline             | Cached content served with an explicit offline indicator; mutations queued durably; nothing a user typed is lost                                   |
| No fake affordances | A control that cannot work is absent, not decorative (`PRD.md` P7)                                                                                 |
