# Nexora — Personas

> Eight personas. Seven users, one staff. Each exists to answer a concrete design question:
> _"what does this change do for P3?"_ Names are fictional; the device and bandwidth realities are
> drawn from the target-market device mix in `PRD.md` §4.

---

## P1 — Priya Nandkumar · everyday social user

|                |                                                                                      |
| -------------- | ------------------------------------------------------------------------------------ |
| Age / location | 31 · Nashik, Maharashtra (tier-2)                                                    |
| Device         | Redmi Note 12, Android 14, 6 GiB RAM, 128 GiB (roughly 9 GiB free)                   |
| Network        | Jio 4G, 1.5 GB/day, drops to 2G-equivalent on her commute. Home Wi-Fi in the evening |
| Languages      | Marathi (first), Hindi, English. Types in Roman script mixing all three              |

**Goals.** Keep up with school friends who moved away. Share photos of her daughter with family
without the whole internet seeing them. Follow two cooking creators. Stay in a neighbourhood group.

**Frustrations.** "I open the app and the first six posts are people I don't know." Her cousin's
wedding album took four minutes to load and burned data. She once posted a family photo publicly by
accident and could not work out how to fix it for a week.

**Success looks like.** Opening the app on the bus, seeing her actual friends, and a photo upload
that survives losing signal in a tunnel.

**Nexora features she touches.** Home feed, Following feed, composer with `FRIENDS` audience,
image galleries, comments, reactions, DMs, one community, privacy screen, data-saver mode.

**Key metric she moves.** D7 retention and feed-composition share.

**Accessibility.** Reads at 1.15× system text scale. Screen glare outdoors means contrast matters.
No screen reader.

**Design consequence.** She is the reason the feed-composition floor is enforced in the ranker, the
reason uploads are queued and resumable, and the reason the privacy screen is one screen with a
"who can see this" control in the composer itself.

---

## P2 — Rehan Qureshi · young short-video creator

|                |                                                                  |
| -------------- | ---------------------------------------------------------------- |
| Age / location | 22 · Lucknow                                                     |
| Device         | iPhone 13 (bought secondhand) + a Realme as a backup for testing |
| Network        | 5G in the city, unlimited plan. Uploads from home Wi-Fi          |
| Languages      | Hindi, English                                                   |

**Goals.** Build an audience for 30-second comedy clips. Understand which clip worked and why.
Reply to comments quickly. Not lose reach because a platform decided to sell it back to him.

**Frustrations.** "Insights tell me impressions but not where people dropped off." Cross-posting to
four platforms manually. Being reach-limited with no notification and no way to know.

**Success looks like.** Publishing in under two minutes, seeing retention-per-second within an hour,
and knowing his follower count is a real audience he can actually reach.

**Nexora features he touches.** Short video upload and editing, creator profile, insights (retention
curve, completion, follow-after-view), comment management, hashtags, scheduled posts (P2), creator
studio.

**Key metric he moves.** Content supply — short videos published per week — and follow-after-view.

**Accessibility.** None personally, but he adds captions because his audience watches muted. Caption
tooling is therefore a creator feature, not only an accessibility feature.

**Design consequence.** He is why reach limits are **disclosed** (`MODERATION_SYSTEM.md` §7 rung 4),
why insights include a retention curve rather than a vanity count, and why short video is a separate
opt-in surface rather than the home feed.

---

## P3 — Meenakshi Iyer · volunteer community moderator

|                |                                                                                    |
| -------------- | ---------------------------------------------------------------------------------- |
| Age / location | 44 · Coimbatore                                                                    |
| Device         | Samsung Galaxy A54 + a Windows laptop for moderation work                          |
| Network        | Fibre at home                                                                      |
| Languages      | Tamil, English                                                                     |
| Role           | Owner of a 12 000-member community for amateur birdwatchers. Not a Nexora employee |

**Goals.** Keep the community on-topic without spending her evening on it. Stop bot link-spam. Handle
a member dispute without escalating to strangers. Know that when something is genuinely serious,
someone at Nexora will take it.

**Frustrations.** Moderation tools built for a phone when the work needs a desktop. No approval queue,
so spam is visible before she removes it. No log, so co-moderators duplicate work and members accuse
her of acting arbitrarily. No escalation path — "when someone posted a threat, all I could do was
remove it and hope".

**Success looks like.** A morning queue she clears in ten minutes, a log that shows who did what, and
a one-click escalation that reaches platform staff with the context attached.

**Nexora features she touches.** Community management, post approval queue, member requests, rules,
bans, community moderation log, escalation to the platform queue, community insights (P1),
desktop web.

**Key metric she moves.** Community health — retention of community members and the share of
severity-1 cases resolved locally without platform involvement.

**Accessibility.** Keyboard-first on desktop; she moderates faster with shortcuts than with a mouse.
Full keyboard navigation in the community tools is a requirement, not a nicety.

**Design consequence.** She is why community moderation is desktop-quality with keyboard shortcuts,
why the approval queue exists in v1's community basics, why the moderation log is visible to all
community moderators, and why a moderator in a block with the subject hands the decision to
another moderator (`CommunityModerationRouter` flags a held post none of them can review).

---

## P4 — Sanjay Bhatt · small business owner

|                |                                   |
| -------------- | --------------------------------- |
| Age / location | 38 · Ahmedabad                    |
| Device         | OnePlus Nord, Android 13          |
| Network        | 4G, business Wi-Fi at the shop    |
| Languages      | Gujarati, Hindi, English          |
| Business       | A furniture workshop, 6 employees |

**Goals.** A findable presence for the workshop. Post finished pieces. Answer enquiries in DMs. Know
which post brought people in. Keep his personal account separate from the business without two logins.

**Frustrations.** Managing a business page from a personal account that keeps switching context.
Paying for reach to people who already followed him. Enquiries buried in a message request folder he
did not know existed.

**Success looks like.** One login, a clear "posting as the workshop" state, enquiries that reach him,
and insights that show which post drove profile visits.

**Nexora features he touches.** Business account variant, pages with roles (his nephew helps post),
page posts, page insights, DMs with a business context, events for a workshop sale, local discovery,
public page indexable for SEO.

**Key metric he moves.** Business-account activation and page-follower growth.

**Accessibility.** Prefers larger text; uses the phone at arm's length in bright light.

**Design consequence.** He is why business identity is a **variant of one account** rather than a
separate product (`PRD.md` §7, LinkedIn row), why pages have a role model (`IsPageAdmin`,
`IsPageEditor`, `IsPageAnalystOrAbove`), why the composer shows an unmissable "posting as" state, and
why public pages are server-rendered and indexable.

---

## P5 — Ananya Rao · professional networker

|                |                                        |
| -------------- | -------------------------------------- |
| Age / location | 29 · Bengaluru                         |
| Device         | Pixel 8, MacBook for work              |
| Network        | Fast everywhere                        |
| Languages      | Kannada, Hindi, English                |
| Work           | Product designer at a mid-size company |

**Goals.** Follow people in her field without befriending them. Share work publicly while keeping
personal life to friends. Join two design communities. Be findable by recruiters, but not by
strangers with her phone number.

**Frustrations.** Platforms that collapse "colleague" and "friend" into one relationship. Having to
maintain a professional persona on one app and a personal one on another. Her phone number surfacing
her account to anyone who has it.

**Success looks like.** One account where a public post about work and a `FRIENDS` post about a
weekend are both natural, and where phone-number discovery is off by default.

**Nexora features she touches.** Following (asymmetric), per-post audience selection, close friends,
communities, profile links, `privacy.phone_discoverability = NO_ONE`, search, saved posts,
desktop web.

**Key metric she moves.** Per-post audience diversity — the share of users who use more than one
audience value, which is the clearest signal that the audience model is understood and useful.

**Accessibility.** Uses macOS increased contrast and reduced motion. Reduced motion must be honoured,
not approximated.

**Design consequence.** She is why following and friendship coexist as genuinely separate primitives,
why the audience selector is in the composer rather than buried in settings, and why
`prefers-reduced-motion` gates every animation.

---

## P6 — Vikram Desai · privacy-cautious returning user

|                |                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Age / location | 52 · Pune                                                                                                                      |
| Device         | iPhone SE (2022), small screen                                                                                                 |
| Network        | Home broadband, cellular data used sparingly                                                                                   |
| Languages      | Marathi, English                                                                                                               |
| History        | Left Facebook in 2021 after a data-sharing story. Rejoining social media reluctantly because his college group moved to Nexora |

**Goals.** Stay in one group. Share nothing publicly. Understand exactly who can see what before
posting anything. Be able to leave and take his data with him.

**Frustrations.** Privacy settings spread across twelve screens with inconsistent wording. Not knowing
whether "friends of friends" includes people he blocked. Deletion flows that offer deactivation
instead. Being told data was deleted while it clearly was not.

**Success looks like.** Reading one privacy screen and believing it. An export that arrives and is
readable. A deletion that is explained honestly, including what is retained and why.

**Nexora features he touches.** Privacy screen, per-post audience, blocking, `NO_ONE` discoverability,
search-engine indexing off, data export, account deletion with the 30-day grace period, session list,
audit of his own actions.

**Key metric he moves.** Trust — measured by privacy-screen engagement without abandonment, export
completion rate, and the deactivation-instead-of-deletion rate (people choosing the lighter option
because it was offered honestly is a _good_ outcome).

**Accessibility.** Text at 1.3× on a small screen. Layouts must survive large text without clipping
or horizontal scroll.

**Design consequence.** He is why the privacy screen is one screen in plain language, why the data
inventory and retention exceptions are stated in the deletion flow, why deactivation is offered
prominently as the lighter alternative, and why the export README lists what is deliberately absent.

---

## P7 — Aditya Kulkarni · new adult account, just turned 18

|                |                                                          |
| -------------- | -------------------------------------------------------- |
| Age / location | 18 · Nagpur, first-year student                          |
| Device         | Redmi 12C, 4 GiB RAM — the low end of our support matrix |
| Network        | Campus Wi-Fi (congested), 1 GB/day mobile                |
| Languages      | Marathi, Hindi, English                                  |

**Goals.** Find his classmates. Join college and gaming communities. Post freely without a parent
seeing it. Not get scammed.

**Frustrations.** Just aged out of the protective defaults and does not know his settings changed
status. Receives DMs from strangers with investment links. Wants public reach for gaming clips but
private space for everything else.

**Success looks like.** Finding his batch quickly, understanding what changed when he turned 18, and
never being pushed into more exposure than he chose.

**Nexora features he touches.** Onboarding with interests, suggested communities, contact discovery
(hashed), DM request folder, per-post audience, short video, reporting, "limit interactions".

**Key metric he moves.** Activation and connection velocity in the 18–24 cohort.

**Accessibility.** Default settings. The 4 GiB device is the accessibility constraint — the app must
not be the reason his phone stutters.

**Design consequence.** He is why age-band transitions **never automatically loosen** settings
(`PRIVACY_MODEL.md` §10.2 point 5) and instead prompt a one-time review, why the DM request folder is
on by default, why "limit interactions" is reachable from any report screen, and why 4 GiB is in the
performance test matrix.

---

## P8 — Nikhil Sharma · Trust & Safety moderator (staff)

|                |                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------- |
| Age / location | 27 · Hyderabad, Nexora T&S team                                                                    |
| Device         | Company laptop, 27" monitor, two windows side by side                                              |
| Role           | `MODERATOR`, working toward `SENIOR_MODERATOR`. Opted out of `GRAPHIC_VIOLENCE` and `CHILD_SAFETY` |
| Languages      | Hindi, English, reads Marathi                                                                      |
| Shift          | 8 hours, roughly 140 cases/day across `SEV_HIGH` and `SEV_STANDARD`                                |

**Goals.** Make correct, consistent decisions. Not see graphic content he opted out of. Understand
_why_ a case is at the top of his queue. Have the context he needs and nothing he does not.

**Frustrations.** Tools that show a decontextualised sentence and demand a judgement. Opaque priority
scores. Media that autoplays before he can brace. Throughput targets that punish careful review.
Being handed a case involving a colleague or someone he knows.

**Success looks like.** A queue with visible reasoning, evidence blurred until he chooses, a decision
form that requires him to cite a rule, and the ability to release a case with one click and no
explanation.

**Nexora features he touches.** Moderation queues, case view with the triage-score breakdown, evidence
snapshot, blur-by-default media, decision form with policy citation, escalation, appeals, wellbeing
opt-outs, exposure ledger, one-click recusal, his own audit trail.

**Key metric he moves.** Time-to-first-decision p95, reviewer agreement (Cohen's κ), and appeal
reversal rate.

**Accessibility.** Keyboard-only workflow — he claims, reads, decides and moves on without touching
the mouse. Full keyboard operation of the moderation console is a hard requirement.

**Design consequence.** He is why the triage score is fully itemised in the case header, why
`BlurByDefault` is server-side rather than a client courtesy, why wellbeing opt-outs are honoured in
the SQL claim predicate so he never even sees an opted-out case, why review-rate ceilings exist and
say "take a break" rather than reporting underperformance, why recusal needs no justification, and
why he can read his own audit trail.

---

## Coverage check

| Dimension                   | Covered by                                                                                                                                                                                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Low-end Android (4 GiB)     | P7                                                                                                                                                                                                                                                                                  |
| Mid-range Android (6 GiB)   | P1, P4                                                                                                                                                                                                                                                                              |
| iOS                         | P2, P6                                                                                                                                                                                                                                                                              |
| Desktop-primary             | P3, P5, P8                                                                                                                                                                                                                                                                          |
| Metered / intermittent data | P1, P4, P7                                                                                                                                                                                                                                                                          |
| Multilingual, mixed script  | P1, P3, P4, P7                                                                                                                                                                                                                                                                      |
| Friendship-first            | P1, P6, P7                                                                                                                                                                                                                                                                          |
| Following-first             | P2, P5                                                                                                                                                                                                                                                                              |
| Community-first             | P3, P7                                                                                                                                                                                                                                                                              |
| Business identity           | P4                                                                                                                                                                                                                                                                                  |
| Privacy-maximalist          | P6                                                                                                                                                                                                                                                                                  |
| Creator supply              | P2                                                                                                                                                                                                                                                                                  |
| Staff                       | P8                                                                                                                                                                                                                                                                                  |
| Large text / low vision     | P1, P4, P6                                                                                                                                                                                                                                                                          |
| Reduced motion              | P5                                                                                                                                                                                                                                                                                  |
| Keyboard-only               | P3, P8                                                                                                                                                                                                                                                                              |
| Screen reader               | **Not represented by a primary persona.** Treated as a hard requirement across every screen rather than a persona's preference, because designing for a persona risks scoping it to their surfaces. See `SCREEN_INVENTORY.md` state requirements and the release accessibility gate |
