# Nexora — User Flows

> Every flow lists its failure branches and the exact `error.code` the user's client receives.
> Codes are from `docs/api/API_SPEC.md` §4. Screen IDs from `SCREEN_INVENTORY.md`.

---

## 1. Registration and verification

```mermaid
flowchart TD
  A["AUTH-02 Welcome"] --> B{"Method"}
  B -->|Email| C["AUTH-03 Sign up<br/>email + password + birth date"]
  B -->|Phone| D["AUTH-03 Sign up<br/>phone + password + birth date"]
  B -->|Google / Apple| G["Provider sheet"]

  C --> AGE{"age >= 13?"}
  D --> AGE
  AGE -->|"under 13"| BLOCK["Refused.<br/>Date remembered for the device 24h<br/>so a retry loop is not free"]
  AGE -->|"13-17"| MINOR["Create with forced protective defaults"]
  AGE -->|"18+"| ADULT["Create with standard defaults"]

  MINOR --> POST["POST /auth/signup -> 202 always"]
  ADULT --> POST
  POST --> E["AUTH-05 Verify<br/>6-digit code, 10 min"]
  E --> F{"Code valid?"}
  F -->|yes| OK["state = ACTIVE<br/>UserVerified<br/>-> ONB-01"]
  F -->|"invalid"| E2["OTP_INVALID<br/>attempts left shown"]
  F -->|"5 failures"| LOCK["challenge invalidated<br/>RATE_LIMITED, new code required"]
  F -->|"expired"| EXP["OTP_EXPIRED -> resend"]

  G --> GX{"POST /auth/oauth/{p}/exchange"}
  GX -->|"provider unconfigured"| NI["501 NOT_IMPLEMENTED<br/>Provider button is hidden when unconfigured,<br/>so this is defence in depth"]
  GX -->|"new user"| ADULT
  GX -->|"existing"| SESS["Session issued"]
```

**Anti-enumeration.** `POST /auth/signup` returns `202` with an identical body whether or not the
contact already exists. If it exists, the **existing owner** receives an "someone tried to sign up
with your address" email. The caller learns nothing (`THREAT_MODEL.md` T-16).

| Failure                        | Code                                                       | What the user sees                                                                                 |
| ------------------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Password too weak / breached   | `VALIDATION_FAILED` + `details[].code = PASSWORD_BREACHED` | "This password has appeared in a known data breach. Choose another." Inline, with a strength meter |
| Handle taken                   | `HANDLE_TAKEN`                                             | Inline on the field, with three suggestions                                                        |
| Disposable email / VoIP number | `VALIDATION_FAILED` + `CONTACT_NOT_ACCEPTED`               | "We can't use this address. Try another, or [contact support]." Appealable                         |
| Signup burst from the IP       | `RATE_LIMITED`                                             | Proof-of-work challenge, then CAPTCHA, then "try again later" with `Retry-After`                   |
| Under 13                       | `VALIDATION_FAILED` + `AGE_REQUIREMENT_NOT_MET`            | "You need to be 13 or older to use Nexora." No retry field in the same session                     |
| Email/SMS provider down        | `DEPENDENCY_UNAVAILABLE`                                   | "We're having trouble sending your code. Try again in a moment." **Never** a false success         |
| Offline                        | client-side                                                | Form retained, "You're offline — we'll submit when you reconnect"                                  |

---

## 2. Onboarding — 15 steps, most skippable

State machine in `users_onboarding_state`. Resumable across devices and process death.

| #   | Step                                   | Screen    | Skippable | Why / why not                                                                                                                       |
| --- | -------------------------------------- | --------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Welcome                                | `ONB-01`  | —         |                                                                                                                                     |
| 2   | Signup                                 | `AUTH-03` | No        |                                                                                                                                     |
| 3   | Verification                           | `AUTH-05` | **No**    | Gates every reach-granting action (`ReachGateService`)                                                                              |
| 4   | Handle                                 | `ONB-02`  | **No**    | Identity requires it. Three suggestions offered from the display name                                                               |
| 5   | Display name                           | `ONB-02`  | **No**    |                                                                                                                                     |
| 6   | Avatar                                 | `ONB-03`  | Yes       | Skipping yields a generated monogram avatar, never a broken image                                                                   |
| 7   | Bio                                    | `ONB-04`  | Yes       |                                                                                                                                     |
| 8   | Interests (min 3 to continue, or skip) | `ONB-05`  | Yes       | Skipping means the first Discover feed is trending-only, and we say so                                                              |
| 9   | Languages                              | `ONB-05`  | Yes       | Defaults from the device locale                                                                                                     |
| 10  | Location (city, coarse)                | `ONB-05`  | Yes       | Never precise coordinates. Off by default                                                                                           |
| 11  | Contact discovery                      | `ONB-06`  | Yes       | Hashed contacts only, explicit consent screen, never uploaded in plaintext                                                          |
| 12  | Suggested people                       | `ONB-07`  | Yes       |                                                                                                                                     |
| 13  | Suggested communities                  | `ONB-08`  | Yes       | Nudged hardest — a community gives value at N=1 where a friend feed cannot (`PRD.md` §9 cold start)                                 |
| 14  | Privacy review                         | `ONB-09`  | Yes       | Shows the protective defaults already applied. This is a **review**, not a setup — the defaults are correct before the user arrives |
| 15  | Notifications                          | `ONB-09`  | Yes       | OS permission requested here with a rationale, not on first launch                                                                  |

```mermaid
flowchart LR
  V["3 Verify"] --> H["4-5 Handle + name"] --> A["6 Avatar"] --> B["7 Bio"]
  B --> I["8-10 Interests, languages, location"] --> C["11 Contacts"]
  C --> P["12 People"] --> G["13 Communities"] --> PR["14 Privacy review"]
  PR --> N["15 Notifications"] --> D["HOME-01 Feed"]
  A -.skip.-> B
  B -.skip.-> I
  I -.skip.-> C
  C -.skip.-> P
  P -.skip.-> G
  G -.skip.-> PR
  PR -.skip.-> N
  N -.skip.-> D
```

Every step transition emits `onboarding_step_completed` / `onboarding_step_skipped` with the step key,
so the drop-off point is measurable per step. `onboarding_completed` fires once.

**Failure branches.** Any step failing to save leaves the user on the step with a retry and the input
preserved — never advancing on a failed write. Abandoning mid-flow and returning resumes at the last
incomplete step. A user who abandons entirely still has a usable account (verified, handled, named);
onboarding is never a prerequisite for reading.

---

## 3. Login, MFA, new-device verification

```mermaid
flowchart TD
  L["AUTH-04 Login"] --> R{"POST /auth/login"}
  R -->|"401 INVALID_CREDENTIALS"| F1["'Email or password is incorrect.'<br/>Identical for unknown user.<br/>Argon2 still runs against a dummy hash<br/>so timing matches"]
  R -->|"429 RATE_LIMITED"| F2["'Too many attempts. Try again in Nm.'<br/>5 fails/15min per account, 20/10min per IP"]
  R -->|"403 ACCOUNT_RESTRICTED"| F3["Suspended: login SUCCEEDS.<br/>Read-only + notice + appeal + export.<br/>Never blocked - the appeal right must be usable"]
  R -->|"403 MFA_REQUIRED"| M["AUTH-08 MFA challenge"]
  R -->|"426 APP_VERSION_UNSUPPORTED"| F4["Forced-update screen with a store link"]
  R -->|"200 + newDevice"| DV["AUTH-09 Device verification"]
  R -->|"200"| S["Session issued"]

  M --> M2{"TOTP or recovery code"}
  M2 -->|valid| DV
  M2 -->|"invalid"| M3["OTP_INVALID, attempts remaining"]
  M2 -->|"5 failures"| M4["Session invalidated, restart login"]

  DV --> DV2{"Email/push code"}
  DV2 -->|valid| S
  DV2 -->|"can't access"| DV3["-> account recovery"]
  S --> N["Notify the verified contact:<br/>new sign-in, device, approximate city, time,<br/>with a one-tap 'this wasn't me' -> revoke all + reset"]
```

**Deliberate choice: a suspended account can still log in.** Blocking login would make the appeal
right theoretical. The account is read-only, shows the notice, and can appeal and export
(`MODERATION_SYSTEM.md` §7 rung 8).

---

## 4. Password reset

```
AUTH-06 request -> POST /auth/password/reset/request -> 202 ALWAYS, identical body
   (email sent only if the address exists; 3/hour per account and per IP)
        v
Email with a single-use token (256-bit, SHA-256 at rest, 30 min TTL)
   Reset page sets Referrer-Policy: no-referrer so the token cannot leak to a third party
        v
AUTH-07 new password -> POST /auth/password/reset/complete
        v
Success: token consumed, ALL sessions revoked, all refresh families revoked,
         PasswordChanged event, confirmation to the verified contact
```

| Failure                      | Code                                      | User sees                                                             |
| ---------------------------- | ----------------------------------------- | --------------------------------------------------------------------- |
| Token invalid / already used | `TOKEN_INVALID`                           | "This link has already been used or is not valid. Request a new one." |
| Token expired                | `TOKEN_EXPIRED`                           | "This link expired. Request a new one."                               |
| New password breached        | `VALIDATION_FAILED` + `PASSWORD_BREACHED` | Inline                                                                |
| Same as current              | `VALIDATION_FAILED` + `PASSWORD_REUSED`   | Inline                                                                |
| Account has MFA              | —                                         | MFA is still required at the next login. A reset is not an MFA bypass |

---

## 5. Create a post with media

```mermaid
sequenceDiagram
  participant U as User
  participant C as Client
  participant A as API
  participant S as S3
  participant W as Media worker

  U->>C: Tap Create, pick 2 images
  C->>C: Autosave draft locally (survives process death)
  C->>A: POST /media/upload-tickets  (x2, declared type + exact size)
  A->>A: authorize, UploadRateWithinBudget, DeclaredTypeAllowed
  A-->>C: 201 {mediaId, uploadUrl, headers, expiresAt}  (x2)
  C->>S: PUT bytes directly (progress bar, cancellable, resumable)
  C->>A: POST /media/{id}/complete
  A->>W: MediaUploaded (via outbox)
  W->>W: magic bytes, ImageBombGuard, malware scan,<br/>strip EXIF, variants, blurhash
  W-->>A: MediaReady
  A-->>C: status via poll or WS
  U->>C: Write body, @mention, audience = FRIENDS, add alt text
  C->>A: POST /posts {body, mediaIds, audience, replySettings, Idempotency-Key}
  A->>A: one transaction: post + entities + audience + outbox PostCreated
  A-->>C: 201 PostResponse
  C->>C: Insert optimistically at the top of the feed, clear the draft
```

| Failure                                | Code                                           | User sees                                                                                                                                                  |
| -------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File too large                         | `PAYLOAD_TOO_LARGE`                            | Pre-flight client check with the limit from `GET /meta/config`; the server check is the backstop                                                           |
| Unsupported type (incl. SVG, archives) | `UNSUPPORTED_MEDIA_TYPE`                       | "We support JPEG, PNG, WebP and HEIC images."                                                                                                              |
| Upload interrupted                     | client-side                                    | Progress bar retains position, "Retry" and "Remove" per item. Queued for retry when connectivity returns                                                   |
| Validation / bomb guard / malware      | `MEDIA_REJECTED`                               | "We couldn't process this image." Reason in `details`, with an appeal link where applicable                                                                |
| Transcode failed after retries         | `MEDIA_PROCESSING_FAILED`                      | Item marked failed; the post can publish without it, or the author can retry                                                                               |
| Still processing at publish            | —                                              | Post created in `AWAITING_MEDIA`, publishes automatically on the last `MediaReady`, or after 30 min publishes without the failed item and tells the author |
| Rate limited                           | `RATE_LIMITED`                                 | "You've posted a lot recently. Try again in Nm." Draft preserved                                                                                           |
| Restricted account                     | `ACCOUNT_RESTRICTED`                           | "You can't post until 14 Sep, 6:30 pm." Exact timestamp, appeal link                                                                                       |
| `T0` account posting a link            | `VALIDATION_FAILED` + `LINK_NOT_PERMITTED_YET` | "Verify your email or phone to include links." Actionable, not punitive                                                                                    |
| Offline                                | client-side                                    | Post queued in the durable mutation queue with a visible "Will post when you're back online". **Never silently dropped**                                   |

---

## 6. React and comment

```
React:   PUT /posts/{id}/reactions {type}   -- idempotent, so a double-tap is safe
         Optimistic: icon animates, count +1 immediately
         On failure: rollback with a toast. Codes: POST_NOT_FOUND (404, deleted / blocked /
         audience no longer permits) | ACCOUNT_RESTRICTED | RATE_LIMITED

Comment: POST /posts/{id}/comments {body, parentCommentId?}
         Optimistic: appears greyed with a spinner and the author's avatar
         On success: replaced with the server record
         On failure: stays visible marked "Failed - tap to retry", body never lost
         Codes: COMMENT_NOT_PERMITTED (403, the author's who_can_comment denies)
              | POST_NOT_FOUND | ACCOUNT_RESTRICTED | RATE_LIMITED | VALIDATION_FAILED
         Held for review: 201 with state = HELD, "Your comment is awaiting approval" -
              visible to the commenter, nobody else. Honest, not silent.
```

Sort options `relevant | newest | oldest | most_liked` are cursor-paginated independently; changing
sort resets the cursor.

---

## 7. Friend request lifecycle

```mermaid
stateDiagram-v2
  [*] --> NONE
  NONE --> PENDING: A sends<br/>POST /users/{B}/friend-requests
  PENDING --> FRIENDS: B accepts
  PENDING --> DECLINED: B declines (A is NOT told - declining is private)
  PENDING --> NONE: A cancels
  FRIENDS --> NONE: either removes
  FRIENDS --> BLOCKED: either blocks (friendship destroyed)
  DECLINED --> PENDING: A may retry after 30 days
  NONE --> BLOCKED: either blocks
  BLOCKED --> NONE: unblock (edges NOT restored)
```

| Failure                                             | Code                           | User sees                                                                   |
| --------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------- |
| Setting denies (`FRIENDS_OF_FRIENDS` and no mutual) | `FRIEND_REQUEST_NOT_PERMITTED` | The button is absent on the profile; the API is the backstop                |
| Blocked, or profile not visible                     | `USER_NOT_FOUND`               | Profile is unreachable — indistinguishable from a handle that never existed |
| Already pending                                     | `409 REQUEST_ALREADY_PENDING`  | Button shows "Requested"                                                    |
| Rate limited                                        | `RATE_LIMITED`                 | "You've sent a lot of requests recently."                                   |
| Declined within 30 days                             | `FRIEND_REQUEST_NOT_PERMITTED` | Generic — never reveals that a decline happened                             |

## 8. Follow lifecycle

`POST /users/{id}/follow` → `200` (active) or `202` with `state: PENDING` when the target requires
approval. Optimistic button state, rollback on failure.
Codes: `FOLLOW_NOT_PERMITTED` (403), `USER_NOT_FOUND` (404, private or blocked),
`ALREADY_FOLLOWING` (409), `FOLLOW_CHURN_BLOCKED` (429, same target followed/unfollowed more than
twice in 7 days), `RATE_LIMITED`.

`FollowCreated` triggers a bounded backfill (50 recent posts) so a new follow is not an empty feed.

## 9. Block

```
POST /users/{id}/block  -- one transaction, then a wide fan-out
   destroys: follows both ways, friendship, close-friend entries
   archives: the 1:1 conversation to read-only for both
   purges:   both timelines of each other's content, incl. third-party reshares
   excludes: search, recommendations, mentions, tags, presence, notifications - both ways
   retains:  the ability for either to report the other
```

The blocked party is **never told**. Every surface returns `USER_NOT_FOUND`, identical to a deleted
account. Confirmation dialog before, undo path in Settings → Blocked accounts. Full matrix:
`PRIVACY_MODEL.md` §4.1.

## 10. Report → moderation → enforcement → appeal

```mermaid
flowchart TD
  R["User taps Report<br/>reason picker, 32 reasons"] --> R2["POST /reports<br/>+ optional detail<br/>+ 'also block' checkbox"]
  R2 --> C["Case created or joined<br/>evidence snapshot taken NOW<br/>(content can be edited later)"]
  C --> IM{"CHILD_SAFETY or<br/>TERRORISM?"}
  IM -->|yes| BP["Queue BYPASSED, priority MAX<br/>PENDING_REVIEW label applied<br/>T&S on-call paged in 60s<br/>Legal notified"]
  IM -->|no| T["Deterministic triage: 10 signals<br/>-> priorityScore 0-100"]
  T --> Q["Routed to a queue with an SLA<br/>and a reviewer floor"]
  BP --> RV
  Q --> RV["Reviewer claims<br/>(FOR UPDATE SKIP LOCKED - two<br/>reviewers can never hold one case)"]
  RV --> D["Decision: cites the specific rule<br/>+ policyVersion + action"]
  D --> E["Enforcement: lightest effective rung"]
  E --> N["Notice to the subject:<br/>which rule, what content, exact expiry,<br/>how to appeal, appeal deadline"]
  N --> AP{"Appeal within 30 days?<br/>(or any time while active)"}
  AP -->|no| CL["Closed"]
  AP -->|yes| AR["Reviewed by someone who is NOT<br/>the original decider or their chain"]
  AR -->|UPHELD| CL
  AR -->|OVERTURNED| RE["Action lifted, content restored with<br/>original timestamp and engagement,<br/>strike EXPUNGED, correction notice sent,<br/>counted in our published reversal rate"]
  AR -->|MODIFIED| MO["Reduced. An appeal can NEVER<br/>increase a penalty"]
```

Reporter sees: immediate "Thanks — we'll review this", then a resolution notification that is
outcome-agnostic ("we reviewed this") to prevent retaliation. Reporter-side codes:
`RATE_LIMITED` (30 reports/day), `VALIDATION_FAILED` (self-report, blocked by `IsNotSelf`, except
`SELF_HARM_OR_SUICIDE` which routes to support resources), `409 ALREADY_REPORTED`.

## 11. Send a message

```
POST /messaging/conversations {participantIds}  -- idempotent for DIRECT via direct_key
   403 MESSAGE_NOT_PERMITTED  who_can_message denies (profile visible)
   404 USER_NOT_FOUND         profile not visible, or blocked
   202 state = REQUESTED      non-friend -> the recipient's Requests folder:
                              no push, no badge, preview hidden until accepted
        v
WS MSG_SEND {clientId, body}  (REST POST is the fallback)
   Optimistic bubble: sending -> sent -> delivered -> read -> failed
   clientId is echoed on MSG so the placeholder reconciles with the server id
   Offline: queued durably, "Will send when you're online", never lost
   403 MESSAGE_BLOCKED_LINK_POLICY  first-contact link to a low-reputation domain
   429 RATE_LIMITED                 per-sender and per-pair caps
```

Read receipts are reciprocal: turning yours off hides others' from you. In a group, a receipt shows
only when both the reader and the viewer have receipts enabled.

## 12. Create and join a community

```
POST /communities {name, slug, description, visibility}
   Requires TrustLevelAtLeast(T1) - a verified contact and 24h account age.
   Creator becomes OWNER. Rules and an approval-queue setting are part of creation,
   not an afterthought.
   409 SLUG_TAKEN | 403 ACCOUNT_RESTRICTED | 429 RATE_LIMITED | 403 TRUST_LEVEL_TOO_LOW

Join a PUBLIC community      -> 200, member immediately
Join a RESTRICTED community  -> 202 join request, moderators notified
Join a PRIVATE community     -> not discoverable at all; invite only.
                                Guessing the slug returns 404 COMMUNITY_NOT_FOUND
Banned from the community    -> 404 (never "you are banned" on the join path;
                                the ban notice was delivered when it was applied)
```

## 13. Create an event

`POST /events {title, startsAt, endsAt, visibility, location|onlineUrl, communityId?}`.
Visibility: `PUBLIC` | `FOLLOWERS` | `FRIENDS` | `CLOSE_FRIENDS` | `COMMUNITY` | `PRIVATE`.
Invites are rate limited. RSVP is `GOING` | `INTERESTED` | `NOT_GOING`. Reminders at 24 h and 1 h
respect notification preferences. Cancellation notifies every attendee with a reason.
Codes: `VALIDATION_FAILED` (end before start, start in the past), `403 TRUST_LEVEL_TOO_LOW`,
`404 COMMUNITY_NOT_FOUND`.

## 14. Account deletion

```mermaid
flowchart TD
  A["SET-13 Delete account"] --> B["Step-up re-auth + type your handle"]
  B --> C["Plain-language summary:<br/>what is deleted, what is RETAINED and why<br/>(audit log, consent records, moderation<br/>records, ban signals), and that backups<br/>hold data until the horizon date"]
  C --> X["Offered first: Export your data<br/>Offered prominently: Deactivate instead<br/>(reversible, deletes nothing)"]
  X --> D["Confirm -> DELETE /users/me"]
  D --> E["IMMEDIATE, one transaction:<br/>state = DELETION_PENDING, all sessions revoked,<br/>push tokens deleted, password + TOTP + passkeys<br/>+ recovery codes HARD-DELETED,<br/>invisible everywhere, scheduled posts cancelled"]
  E --> F["30-day grace. Emails at day 0, 23, 29.<br/>Handle reserved but unusable."]
  F -->|"cancel with the token"| G["Restored to ACTIVE.<br/>Must set a new password or passkey -<br/>credentials were destroyed in step 2"]
  F -->|"grace expires"| H["Point of no return:<br/>legal-hold re-check, tombstone written"]
  H --> I["Hard-delete content, profile, settings,<br/>contacts, search index"]
  I --> J["Purge graph, engagement, sessions,<br/>notifications, analytics rows, caches"]
  J --> K["Purge S3 + CDN invalidation, verified<br/>by listing the prefixes"]
  K --> L["Pseudonymise what must survive:<br/>moderation, appeals, consent, audit,<br/>ban signals - via an HMAC tombstone id"]
  L --> M["Verify, record the backup horizon<br/>(request + 35 days), register deletion replay<br/>so any restore re-applies it, email confirmation"]
```

Two honest statements the flow makes explicitly: _"Messages you sent to other people stay in their
inbox"_, and the backup horizon date. Full nine-step detail: `PRIVACY_MODEL.md` §6.2.

## 15. Data export

```
POST /users/me/data/exports   (step-up required, 1 per 30 days)
   429 RATE_LIMITED with the next-eligible timestamp
        v
DataExportWorker reads through the same module APIs the product uses -
   so an export can never contain something the product would not show you
        v
ZIP: NDJSON per category + an HTML index + manifest.json (SHA-256 per file)
     + README.txt listing what is deliberately absent and why
        v
In-product download + email. Signed URL, 15 min, re-issuable for 7 days
   with an authenticated stepped-up session. Object deleted after 7 days.
        v
A failed category -> PARTIALLY_FULFILLED with the failure named in the manifest,
   never silently omitted.
```
