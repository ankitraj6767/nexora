# Nexora — RBAC / ABAC Matrix

> Authoritative authorization catalogue for Nexora.
> Conforms to `docs/architecture/CANONICAL_DECISIONS.md` §5 (role hierarchy, permission string
> format) and §7 (error envelope). If this file and the canonical decisions disagree, the canonical
> decisions win and this file is a bug.

| Field               | Value                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------- |
| Document owner      | Cybersecurity Architect                                                                |
| Reviewers           | Backend Lead, Trust & Safety Lead, Privacy Engineer, Engineering Manager (Staff Tools) |
| Status              | Active — baseline for Phase 1–6                                                        |
| Last reviewed       | 2026-08-27                                                                             |
| Review cadence      | Quarterly with the access review (§9), and on every new permission                     |
| Implementation root | `backend/platform/src/main/java/com/nexora/platform/security/`                         |

Related: `docs/security/THREAT_MODEL.md`, `docs/security/PRIVACY_MODEL.md`,
`docs/moderation/MODERATION_SYSTEM.md`.

---

## 1. Model

Authorization in Nexora is **two-layer and both layers are mandatory**:

```
   Request
     │
     ▼
 [1] AuthN            JWT (RS256) → principal { userId, sessionId, amr }
     │                No role or permission claim exists in the token.
     ▼
 [2] RBAC             PrincipalLoader loads roles from identity_user_role,
     │                expands them to a permission set (30 s Redis cache,
     │                invalidated on grant/revoke).
     │                @RequiresPermission("posts:post:create")
     ▼
 [3] ABAC guards      @RequiresGuard({ IsPostAuthor.class })
     │                Predicates over the *target object*: ownership,
     │                membership, audience, block state, community role,
     │                case binding, step-up recency.
     ▼
 [4] Domain rules     Rate limits, trust level, enforcement state.
     ▼
   Handler
```

Rules that hold everywhere:

1. **Deny by default.** A controller method with neither `@PermitAnonymous` nor a
   `@RequiresPermission`/`@RequiresGuard` declaration fails application startup, checked by
   `backend/api/src/test/java/com/nexora/platform/security/EndpointAuthorizationCoverageTest.java`.
2. **RBAC alone is never sufficient** for anything that touches a specific object. Holding
   `posts:post:update:own` does not let you edit _a_ post; `IsPostAuthor` decides _which_ post.
3. **Roles come from the database, never from the client** (canonical §5). Payload fields named
   `role`, `roles`, `permissions`, `isStaff`, `verified`, `strikeCount` are rejected outright.
4. **Privacy is not RBAC.** No staff role grants the ability to read a user's private content by
   virtue of the role alone; case binding is required (§6.4, §7).
5. **Denials are shaped by privacy.** Where existence itself is sensitive, the response is `404`
   with the resource's not-found code rather than `403` (canonical §7).

### 1.1 Permission string grammar

```
<domain> ":" <action> [ ":" <scope> ]

domain  = auth | users | posts | comments | media | messaging | communities | pages
        | events | moderation | reports | appeals | admin | flags | config
        | analytics | audit | security | billing
action  = lowercase noun/verb segments joined by "-", or "<object>:<verb>" where an
          object qualifier improves readability (e.g. moderation:case:assign)
scope   = own | any | self | case | assigned | member | owner | admin | host
        | moderator | community | page | aggregate | public | severe
```

- Domains are a **closed set**. Adding one requires a change to this document and to
  `com.nexora.platform.security.PermissionDomain`.
- `posts` covers posts, stories, and short video (the `stories` and `shortvideo` modules are
  content types inside the posts permission domain — one authorization surface, three aggregates).
- `users` covers `identity`, `profiles`, and `socialgraph`.
- Absent scope means "unscoped, the action is inherently global or self-evident"
  (e.g. `flags:read`).
- `:own` means the actor is the resource owner. `:any` means across all users and **always**
  implies an audit event (§8).
- `:case` means access is bound to an open moderation case that the actor is assigned to, and is
  narrowed to the evidence window of that case.
- `:aggregate` means the result must contain no individual-level rows; minimum bucket size 25.
- `:severe` marks the higher tier of an otherwise-similar action (e.g. suspension vs warning).

### 1.2 Scope vocabulary → guard mapping

| Scope       | Meaning                                           | Guard automatically applied                                                                 |
| ----------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `own`       | Actor owns the target                             | `IsResourceOwner` (specialised per type: `IsPostAuthor`, `IsCommentAuthor`, `IsMediaOwner`) |
| `self`      | Target is the actor's own account                 | `IsSelf`                                                                                    |
| `any`       | Cross-user                                        | `AuditRequired` + `StepUpRecent(15m)` for PII reads                                         |
| `case`      | Bound to an assigned open case                    | `CaseAssignedToActor` + `CaseEvidenceWindow`                                                |
| `assigned`  | Bound to an assigned queue item                   | `CaseAssignedToActor`                                                                       |
| `member`    | Actor is a member of the container                | `IsConversationMember` / `IsCommunityMember`                                                |
| `moderator` | Actor holds a moderator role inside the community | `IsCommunityModerator`                                                                      |
| `owner`     | Actor is the community owner                      | `IsCommunityOwner`                                                                          |
| `admin`     | Actor is an admin of the page                     | `IsPageAdmin`                                                                               |
| `host`      | Actor is the event host or co-host                | `IsEventHost`                                                                               |
| `aggregate` | Aggregate-only result                             | `AggregateOnly(minBucket=25)`                                                               |
| `public`    | Only publicly visible fields                      | `PublicProjectionOnly`                                                                      |
| `severe`    | High-impact enforcement                           | `NotOriginalDecider` where applicable + `AuditRequired`                                     |

### 1.3 Denial → error mapping

| Situation                                                                      | HTTP | `error.code`                                                                           |
| ------------------------------------------------------------------------------ | ---- | -------------------------------------------------------------------------------------- |
| No/invalid/expired token                                                       | 401  | `UNAUTHENTICATED`                                                                      |
| Valid token, missing permission, resource is not privacy-sensitive             | 403  | `FORBIDDEN`                                                                            |
| Valid token, missing permission or failed guard, resource is privacy-sensitive | 404  | `POST_NOT_FOUND`, `USER_NOT_FOUND`, `CONVERSATION_NOT_FOUND`, `COMMUNITY_NOT_FOUND`, … |
| Blocked relationship                                                           | 404  | resource-specific not-found code (never "you are blocked")                             |
| Staff action requires MFA and none enrolled                                    | 403  | `MFA_REQUIRED`                                                                         |
| Staff action requires recent re-auth                                           | 403  | `STEP_UP_REQUIRED`                                                                     |
| Privileged action without justification                                        | 400  | `JUSTIFICATION_REQUIRED`                                                               |
| Action requires a second approver                                              | 409  | `APPROVAL_REQUIRED`                                                                    |
| Case not assigned to the actor                                                 | 403  | `CASE_NOT_ASSIGNED`                                                                    |
| Case locked by another reviewer                                                | 409  | `CASE_LOCKED`                                                                          |
| Client app version below the floor                                             | 426  | `APP_VERSION_UNSUPPORTED`                                                              |
| Namespace reserved but unbuilt (billing)                                       | 501  | `NOT_IMPLEMENTED`                                                                      |
| Actor is under enforcement that removes the capability                         | 403  | `ACCOUNT_RESTRICTED`                                                                   |

---

## 2. Roles

Exactly as defined in `CANONICAL_DECISIONS.md` §5. No other role exists.

```
USER < CREATOR ≈ BUSINESS                                     (product roles, self-service)
SUPPORT < MODERATOR < SENIOR_MODERATOR < TRUST_SAFETY_ADMIN    (T&S ladder)
ANALYST                                                        (read-only aggregate data)
OPERATIONS_ADMIN                                               (flags, config, announcements)
ADMIN                                                          (staff/role management)
SUPER_ADMIN                                                    (break-glass, 2-person rule, audited)
SERVICE_ACCOUNT                                                (machine-to-machine, no interactive login)
```

| Role                 | Column | Kind        | Assigned by                                                           | Auth requirements                                                                  | Session policy                     | Population target      |
| -------------------- | ------ | ----------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------- | ---------------------- |
| `USER`               | USR    | Product     | Automatic on signup                                                   | Password or passkey or OAuth                                                       | 15 min access / 30 d refresh       | All accounts           |
| `CREATOR`            | CRE    | Product     | Self-service opt-in, requires verified contact and account age ≥ 30 d | Same as USER; MFA strongly prompted                                                | Same                               | Opt-in                 |
| `BUSINESS`           | BUS    | Product     | Self-service opt-in with business details                             | Same as USER; MFA required to add a payout destination once billing ships          | Same                               | Opt-in                 |
| `SUPPORT`            | SUP    | Staff       | `ADMIN`                                                               | MFA mandatory (TOTP or WebAuthn)                                                   | 30 min idle / 8 h absolute         | ≤ 60                   |
| `MODERATOR`          | MOD    | Staff       | `ADMIN` on request of `TRUST_SAFETY_ADMIN`                            | MFA mandatory                                                                      | 30 min idle / 8 h absolute         | ≤ 200                  |
| `SENIOR_MODERATOR`   | SMOD   | Staff       | `ADMIN` on request of `TRUST_SAFETY_ADMIN`                            | MFA mandatory; WebAuthn from Phase 5                                               | 30 min idle / 8 h absolute         | ≤ 40                   |
| `TRUST_SAFETY_ADMIN` | TSA    | Staff       | `ADMIN`                                                               | **WebAuthn required**                                                              | 20 min idle / 8 h absolute         | ≤ 8                    |
| `ANALYST`            | ANL    | Staff       | `ADMIN`                                                               | MFA mandatory                                                                      | 30 min idle / 8 h absolute         | ≤ 25                   |
| `OPERATIONS_ADMIN`   | OPS    | Staff       | `ADMIN`                                                               | MFA mandatory; WebAuthn required for kill-switch actions                           | 20 min idle / 8 h absolute         | ≤ 10                   |
| `ADMIN`              | ADM    | Staff       | `ADMIN` (never self), audited                                         | **WebAuthn required**                                                              | 20 min idle / 4 h absolute         | ≤ 6                    |
| `SUPER_ADMIN`        | SA     | Break-glass | `SUPER_ADMIN` + second approver, time-boxed                           | **WebAuthn + justification on every action**                                       | 60 min absolute, no idle extension | ≤ 3, normally disabled |
| `SERVICE_ACCOUNT`    | SVC    | Machine     | `ADMIN`, per-account permission allowlist                             | mTLS client cert or signed JWT from a registered key; **interactive login denied** | Token TTL 10 min, no refresh       | Per integration        |

Notes:

- A human may hold multiple roles; the effective permission set is the **union**, then reduced by
  explicit denies (§5). Holding `ANALYST` alongside `MODERATOR` does not grant analyst access to
  individual-level rows — `AggregateOnly` still applies to `analytics:*:aggregate`.
- `CREATOR` and `BUSINESS` are peers, not a hierarchy. An account may hold both.
- Staff roles are **not** granted to the same identity as a personal account. Staff accounts are
  separate, are created on the corporate identity domain, and cannot post public content.
- `SERVICE_ACCOUNT` has an **empty default permission set**. Each service account is granted an
  explicit allowlist from §4.15's allowlistable set, recorded in `identity_service_account_grant`,
  and reviewed quarterly.

---

## 3. Permission catalogue

Every permission Nexora recognises. `A` = audited (writes `security_audit_event`, see §8).
`SU` = requires step-up re-auth within 15 minutes. `J` = requires a justification string.
`2P` = requires a second approver.

### 3.1 `auth`

| Permission                               | Description                               | Guards                                                                        | Flags |
| ---------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------- | ----- |
| `auth:session:create`                    | Log in and receive an access/refresh pair | `AppVersionSupported`, `AccountNotBanned`                                     | A     |
| `auth:session:refresh`                   | Exchange a refresh token                  | `RefreshTokenValid`, `DeviceBindingMatches`                                   |       |
| `auth:session:list:own`                  | List the actor's own active sessions      | `IsSelf`                                                                      |       |
| `auth:session:revoke:own`                | Revoke one of the actor's own sessions    | `IsSelf`                                                                      | A     |
| `auth:password:change:own`               | Change own password                       | `IsSelf`, `StepUpRecent(15m)`                                                 | A, SU |
| `auth:password:reset:request`            | Start a password reset                    | `PermitAnonymous`                                                             | A     |
| `auth:password:reset:complete`           | Complete a reset with a valid token       | `ResetTokenValid`                                                             | A     |
| `auth:mfa:enroll:own`                    | Enrol TOTP or WebAuthn                    | `IsSelf`, `StepUpRecent(15m)`                                                 | A, SU |
| `auth:mfa:remove:own`                    | Remove a second factor                    | `IsSelf`, `StepUpRecent(15m)`, `RemainingFactorPresent`, `CoolingPeriod(48h)` | A, SU |
| `auth:mfa:recovery-codes:regenerate:own` | Regenerate recovery codes                 | `IsSelf`, `StepUpRecent(15m)`                                                 | A, SU |
| `auth:passkey:register:own`              | Register a WebAuthn credential            | `IsSelf`, `StepUpRecent(15m)`                                                 | A, SU |
| `auth:oauth:link:own`                    | Link/unlink Google or Apple               | `IsSelf`, `StepUpRecent(15m)`, `RemainingLoginMethodPresent`                  | A, SU |
| `auth:stepup:perform`                    | Perform a step-up challenge               | `IsSelf`                                                                      |       |
| `auth:token:introspect`                  | Introspect a token (machine-to-machine)   | `IsServiceAccount`                                                            | A     |

### 3.2 `users`

Covers `identity`, `profiles`, `socialgraph`, and the user's own privacy settings.

| Permission                           | Description                                                   | Guards                                                                                                | Flags    |
| ------------------------------------ | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------- |
| `users:profile:read:public`          | Read a profile's public projection                            | `NotBlockedBy`, `PrivacySettingPermits(profile.visibility)`, `AccountStateVisible`                    |          |
| `users:profile:read:any`             | Read any profile including non-public fields (staff)          | `AuditRequired`, `StepUpRecent(15m)`, `NotSensitiveAccountWithoutPage`                                | A, SU, J |
| `users:profile:write:own`            | Edit own profile (display name, bio, avatar, links)           | `IsSelf`                                                                                              |          |
| `users:account:read:own`             | Read own account record                                       | `IsSelf`                                                                                              |          |
| `users:account:deactivate:own`       | Deactivate (reversible)                                       | `IsSelf`, `StepUpRecent(15m)`                                                                         | A, SU    |
| `users:account:delete:own`           | Request account deletion                                      | `IsSelf`, `StepUpRecent(15m)`                                                                         | A, SU    |
| `users:account:export:own`           | Request a data export                                         | `IsSelf`, `StepUpRecent(15m)`, `ExportRateLimit(1/30d)`                                               | A, SU    |
| `users:contact:change:own`           | Change email or phone                                         | `IsSelf`, `StepUpRecent(15m)`, `DualChannelNotify`, `CoolingPeriod(24h)`                              | A, SU    |
| `users:handle:change:own`            | Change own handle (username); check a candidate handle for it | `IsSelf`, `CoolingPeriod(14d)`, `ReleaseHold(30d)`, security alert                                    | A        |
| `users:contact:verify:own`           | Verify email or phone                                         | `IsSelf`                                                                                              | A        |
| `users:privacy:read:own`             | Read own privacy settings                                     | `IsSelf`                                                                                              |          |
| `users:privacy:write:own`            | Change own privacy settings                                   | `IsSelf`                                                                                              | A        |
| `users:block:write:own`              | Block / unblock a user                                        | `IsSelf`, `NotSelfTarget`                                                                             | A        |
| `users:block:read:own`               | List own blocks                                               | `IsSelf`                                                                                              |          |
| `users:mute:write:own`               | Mute / unmute a user or keyword                               | `IsSelf`                                                                                              |          |
| `users:restrict:write:own`           | Restrict a user (quiet limitation)                            | `IsSelf`                                                                                              |          |
| `users:follow:write:own`             | Follow / unfollow                                             | `NotBlockedBy`, `PrivacySettingPermits(follow.who_can_follow)`, `FollowRateWithinBudget`              |          |
| `users:friend:request:write:own`     | Send / accept / decline a friend request                      | `NotBlockedBy`, `PrivacySettingPermits(friend.who_can_send_request)`, `FriendRequestRateWithinBudget` |          |
| `users:closefriends:write:own`       | Manage the close-friends list                                 | `IsSelf`                                                                                              |          |
| `users:friendlist:read`              | Read a user's friends list                                    | `NotBlockedBy`, `PrivacySettingPermits(friends_list.visibility)`                                      |          |
| `users:followinglist:read`           | Read a user's following list                                  | `NotBlockedBy`, `PrivacySettingPermits(following_list.visibility)`                                    |          |
| `users:discovery:contacts`           | Contact discovery by hashed contact                           | `IsSelf`, `HasVerifiedContactOfType`, `DiscoveryRateWithinBudget`                                     | A        |
| `users:invite:write:own`             | Create, list and revoke one's own invite links                | `IsSelf`, `InviteCreateWithinBudget` (20/day)                                                         | —        |
| `users:search-history:read:own`      | Read own recent searches                                      | `IsSelf`                                                                                              |          |
| `users:search-history:clear:own`     | Erase own recent searches                                     | `IsSelf`                                                                                              |          |
| `users:notification-prefs:write:own` | Change notification preferences                               | `IsSelf`                                                                                              |          |
| `users:pii:read:case`                | Read a user's email/phone/IP in the context of a case         | `CaseAssignedToActor`, `CaseEvidenceWindow`, `StepUpRecent(15m)`, `AuditRequired`                     | A, SU, J |
| `users:handle:read:history`          | See prior handles of an account (staff, impersonation cases)  | `CaseAssignedToActor`, `AuditRequired`                                                                | A, J     |

### 3.3 `posts`

Includes posts, stories, and short video.

| Permission                      | Description                                                         | Guards                                                                                  | Flags |
| ------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----- |
| `posts:post:create`             | Create a post                                                       | `AccountActive`, `NotRestricted(POST)`, `PostRateWithinBudget`, `TrustLevelAtLeast(T0)` |       |
| `posts:post:read`               | Read a post                                                         | `NotBlockedBy`, `AudiencePermits`, `SafetyLabelPermits`, `AuthorAccountStateVisible`    |       |
| `posts:post:update:own`         | Edit own post body/entities                                         | `IsPostAuthor`, `WithinEditWindow(24h)`                                                 |       |
| `posts:post:audience:write:own` | Change a post's audience                                            | `IsPostAuthor`                                                                          | A     |
| `posts:post:delete:own`         | Delete own post                                                     | `IsPostAuthor`                                                                          |       |
| `posts:post:pin:own`            | Pin a post to own profile                                           | `IsPostAuthor`                                                                          |       |
| `posts:draft:write:own`         | Create/edit drafts                                                  | `IsSelf`                                                                                |       |
| `posts:schedule:write:own`      | Schedule a post for later                                           | `IsSelf`, `RoleAtLeast(CREATOR)`                                                        |       |
| `posts:reaction:write`          | React / unreact                                                     | `NotBlockedBy`, `AudiencePermits`, `ReactionRateWithinBudget`                           |       |
| `posts:share:write`             | Reshare a post                                                      | `NotBlockedBy`, `AudiencePermits`, `AudienceAllowsReshare`                              |       |
| `posts:bookmark:write:own`      | Bookmark a post privately                                           | `NotBlockedBy`, `AudiencePermits`                                                       |       |
| `posts:insights:read:own`       | Read own post analytics                                             | `IsPostAuthor`                                                                          |       |
| `posts:story:create`            | Create a story                                                      | `AccountActive`, `NotRestricted(POST)`, `StoryRateWithinBudget`                         |       |
| `posts:story:read`              | View a story                                                        | `NotBlockedBy`, `AudiencePermits`, `StoryNotExpired`                                    |       |
| `posts:story:viewers:read:own`  | See who viewed own story                                            | `IsStoryAuthor`                                                                         |       |
| `posts:story:delete:own`        | Delete own story                                                    | `IsStoryAuthor`                                                                         |       |
| `posts:shortvideo:create`       | Publish a short video                                               | `AccountActive`, `NotRestricted(POST)`, `MediaReady`                                    |       |
| `posts:shortvideo:read`         | Watch a short video                                                 | `NotBlockedBy`, `AudiencePermits`, `SafetyLabelPermits`                                 |       |
| `posts:hashtag:follow:own`      | Follow a hashtag                                                    | `IsSelf`                                                                                |       |
| `posts:post:read:case`          | Read a post as case evidence, including deleted-but-retained copies | `CaseAssignedToActor`, `CaseEvidenceWindow`, `AuditRequired`                            | A, J  |

### 3.4 `comments`

| Permission                               | Description                                      | Guards                                                                                                                                    | Flags |
| ---------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `comments:comment:create`                | Comment on a post                                | `NotBlockedBy`, `AudiencePermits`, `PrivacySettingPermits(comments.who_can_comment)`, `NotRestricted(COMMENT)`, `CommentRateWithinBudget` |       |
| `comments:comment:read`                  | Read comments                                    | `NotBlockedBy`, `AudiencePermits`, `CommentNotHiddenFromViewer`                                                                           |       |
| `comments:comment:update:own`            | Edit own comment                                 | `IsCommentAuthor`, `WithinEditWindow(15m)`                                                                                                |       |
| `comments:comment:delete:own`            | Delete own comment                               | `IsCommentAuthor`                                                                                                                         |       |
| `comments:comment:delete:on-own-content` | Remove someone else's comment from your own post | `IsPostAuthor`                                                                                                                            | A     |
| `comments:comment:hide:on-own-content`   | Hide a comment (visible to its author only)      | `IsPostAuthor`                                                                                                                            |       |
| `comments:comment:pin:on-own-content`    | Pin a comment on your own post                   | `IsPostAuthor`                                                                                                                            |       |
| `comments:controls:write:own`            | Set who may comment on your content              | `IsSelf`                                                                                                                                  |       |
| `comments:approval:manage:own`           | Approve/reject comments held for review          | `IsPostAuthor`                                                                                                                            |       |
| `comments:reaction:write`                | React to a comment                               | `NotBlockedBy`, `AudiencePermits`                                                                                                         |       |

### 3.5 `media`

| Permission                     | Description                                            | Guards                                                                                         | Flags    |
| ------------------------------ | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | -------- |
| `media:upload:ticket:create`   | Get a presigned upload ticket                          | `AccountActive`, `UploadRateWithinBudget`, `DeclaredTypeAllowed`                               |          |
| `media:asset:read`             | Obtain a short-lived signed read URL                   | `MediaVisibilityPermits` (delegates to the owning content's `AudiencePermits`), `NotBlockedBy` |          |
| `media:alt-text:write:own`     | Add/edit alt text                                      | `IsMediaOwner`                                                                                 |          |
| `media:asset:delete:own`       | Delete own media                                       | `IsMediaOwner`                                                                                 |          |
| `media:limits:elevated`        | Higher size/duration limits                            | `RoleAtLeast(CREATOR)`                                                                         |          |
| `media:asset:read:case`        | View media as case evidence                            | `CaseAssignedToActor`, `CaseEvidenceWindow`, `AuditRequired`, `BlurByDefault`                  | A, J     |
| `media:variant:regenerate:any` | Re-run the media pipeline for an asset                 | `AuditRequired`                                                                                | A, J     |
| `media:asset:purge:any`        | Hard-delete an asset from storage and CDN (legal/CSAM) | `AuditRequired`, `TwoPersonApproval`                                                           | A, J, 2P |

### 3.6 `messaging`

| Permission                             | Description                                             | Guards                                                                                                                         | Flags |
| -------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----- |
| `messaging:conversation:create`        | Start a conversation                                    | `NotBlockedBy`, `PrivacySettingPermits(messages.who_can_message)`, `NewConversationRateWithinBudget`, `NotRestricted(MESSAGE)` |       |
| `messaging:conversation:read:member`   | Read conversation metadata                              | `IsConversationMember`                                                                                                         |       |
| `messaging:conversation:list:own`      | List own conversations                                  | `IsSelf`                                                                                                                       |       |
| `messaging:conversation:leave:member`  | Leave a conversation                                    | `IsConversationMember`                                                                                                         |       |
| `messaging:conversation:mute:member`   | Mute a conversation                                     | `IsConversationMember`                                                                                                         |       |
| `messaging:message:send:member`        | Send a message                                          | `IsConversationMember`, `NotBlockedByAnyParticipant`, `MessageRateWithinBudget`, `LinkPolicyPermits`                           |       |
| `messaging:message:read:member`        | Read messages                                           | `IsConversationMember`                                                                                                         |       |
| `messaging:message:delete:own`         | Delete own message (for everyone, within 1 h)           | `IsMessageSender`, `WithinDeleteWindow(1h)`                                                                                    |       |
| `messaging:message:delete:for-self`    | Remove a message from own view                          | `IsConversationMember`                                                                                                         |       |
| `messaging:receipt:write:own`          | Send read receipts                                      | `IsConversationMember`, `PrivacySettingPermits(read_receipts.enabled)`                                                         |       |
| `messaging:typing:write:own`           | Send typing indicators                                  | `IsConversationMember`                                                                                                         |       |
| `messaging:request:manage:own`         | Accept/decline/bulk-decline message requests            | `IsSelf`                                                                                                                       |       |
| `messaging:group:manage:admin`         | Add/remove participants, rename a group                 | `IsConversationAdmin`                                                                                                          |       |
| `messaging:conversation:report:member` | Report a conversation, exposing a bounded window to T&S | `IsConversationMember`                                                                                                         | A     |

There is deliberately **no** `messaging:message:read:any`. Staff message access exists only as
`moderation:message:read:case` (§3.10) and is bound to a participant report.

### 3.7 `communities`

| Permission                                 | Description                               | Guards                                                                      | Flags    |
| ------------------------------------------ | ----------------------------------------- | --------------------------------------------------------------------------- | -------- |
| `communities:community:create`             | Create a community                        | `AccountActive`, `TrustLevelAtLeast(T1)`, `CommunityCreateRateWithinBudget` |          |
| `communities:community:read`               | Read community metadata                   | `CommunityVisibilityPermits`, `NotBannedFromCommunity`                      |          |
| `communities:community:update:owner`       | Edit name, description, visibility        | `IsCommunityOwner`                                                          | A        |
| `communities:community:delete:owner`       | Delete a community                        | `IsCommunityOwner`, `StepUpRecent(15m)`                                     | A, SU    |
| `communities:community:transfer:owner`     | Transfer ownership                        | `IsCommunityOwner`, `StepUpRecent(15m)`, `TargetIsCommunityModerator`       | A, SU    |
| `communities:membership:join`              | Join or request to join                   | `CommunityVisibilityPermits`, `NotBannedFromCommunity`                      |          |
| `communities:membership:leave`             | Leave                                     | `IsCommunityMember`                                                         |          |
| `communities:membership:approve:moderator` | Approve/deny join requests                | `IsCommunityModerator`                                                      | A        |
| `communities:membership:remove:moderator`  | Remove a member                           | `IsCommunityModerator`, `TargetNotCommunityOwner`                           | A        |
| `communities:ban:write:moderator`          | Ban/unban from the community              | `IsCommunityModerator`, `TargetNotCommunityOwner`                           | A        |
| `communities:role:assign:owner`            | Assign community moderator role           | `IsCommunityOwner`                                                          | A        |
| `communities:post:moderate:moderator`      | Remove/approve/pin posts in the community | `IsCommunityModerator`                                                      | A        |
| `communities:rule:write:moderator`         | Edit community rules                      | `IsCommunityModerator`                                                      | A        |
| `communities:invite:write:member`          | Invite others                             | `IsCommunityMember`, `CommunityAllowsMemberInvite`                          |          |
| `communities:report:read:moderator`        | See reports raised inside the community   | `IsCommunityModerator`, `CommunityScopedReportsOnly`                        | A        |
| `communities:feature:any`                  | Feature a community on discovery surfaces | `AuditRequired`                                                             | A, J     |
| `communities:community:quarantine:any`     | Quarantine a community platform-side      | `AuditRequired`, `TwoPersonApproval`                                        | A, J, 2P |

Community moderator authority is **container-scoped ABAC**, not a platform role. A community
moderator can act only inside that community and can never see platform-level user data.

### 3.8 `pages`

| Permission                         | Description                              | Guards                                            | Flags |
| ---------------------------------- | ---------------------------------------- | ------------------------------------------------- | ----- |
| `pages:page:create`                | Create a page                            | `RoleAtLeast(BUSINESS)` or `RoleAtLeast(CREATOR)` |       |
| `pages:page:read`                  | Read a page                              | `PageVisibilityPermits`                           |       |
| `pages:page:update:admin`          | Edit page details                        | `IsPageAdmin`                                     | A     |
| `pages:page:delete:admin`          | Delete a page                            | `IsPageAdmin`, `StepUpRecent(15m)`                | A, SU |
| `pages:role:assign:admin`          | Manage page roles (admin/editor/analyst) | `IsPageAdmin`                                     | A     |
| `pages:post:publish:admin`         | Post as the page                         | `IsPageEditor`, `NotRestricted(POST)`             | A     |
| `pages:insights:read:admin`        | Read page insights                       | `IsPageAnalystOrAbove`                            |       |
| `pages:verification:request:admin` | Request page verification                | `IsPageAdmin`                                     | A     |
| `pages:verification:decide:any`    | Grant/revoke verification                | `AuditRequired`                                   | A, J  |

### 3.9 `events`

| Permission                  | Description           | Guards                                   | Flags |
| --------------------------- | --------------------- | ---------------------------------------- | ----- |
| `events:event:create`       | Create an event       | `AccountActive`, `TrustLevelAtLeast(T1)` |       |
| `events:event:read`         | Read an event         | `EventVisibilityPermits`, `NotBlockedBy` |       |
| `events:event:update:host`  | Edit an event         | `IsEventHost`                            | A     |
| `events:event:cancel:host`  | Cancel an event       | `IsEventHost`                            | A     |
| `events:cohost:assign:host` | Add/remove co-hosts   | `IsEventHost`                            | A     |
| `events:rsvp:write`         | RSVP                  | `EventVisibilityPermits`, `NotBlockedBy` |       |
| `events:invite:write:host`  | Invite users          | `IsEventHost`, `InviteRateWithinBudget`  |       |
| `events:attendee:read:host` | See the attendee list | `IsEventHost`                            |       |

### 3.9a `recommendations`

| Permission                           | Description                                         | Guards   | Flags |
| ------------------------------------ | --------------------------------------------------- | -------- | ----- |
| `recommendations:read:own`           | Read one's own suggestions                          | `IsSelf` |       |
| `recommendations:feedback:write:own` | Record accept / "not interested" on own suggestions | `IsSelf` |       |

Both are own-scoped and **neither has an `:any` counterpart**, deliberately. A suggestion set is derived from
somebody's entire social graph — who they know, who follows them, what they are in — so it is one of the most
revealing objects the platform can produce about a person. No staff role has a reason to read one, and the
endpoints take no parameter for whose recommendations to fetch, which is a stronger control than a permission
check.

They are separate for the same reason `feed:signal:write:own` is separate from `feed:read:own`: a dismissal is
something the person deliberately told the product, and it should be revocable independently of their ability to
see suggestions at all.

Aggregate recommender quality (`GET /recommendations/quality`) is gated on
`analytics:metric:read:aggregate` rather than on anything in this namespace — it reports accept and dismiss rates
per domain across all accounts and names nobody.

### 3.10 `moderation`

| Permission                          | Description                                                                               | Guards                                                                                                         | Flags    |
| ----------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------- |
| `moderation:queue:read`             | View a moderation queue                                                                   | `QueueAssignedToRole`                                                                                          |          |
| `moderation:case:read`              | Open a case                                                                               | `CaseVisibleToRole`, `CaseAssignedToActorOrUnassigned`                                                         | A        |
| `moderation:case:assign:self`       | Claim the next case (acquires the lock)                                                   | `CaseUnassigned`, `ReviewRateWithinBudget`                                                                     | A        |
| `moderation:case:assign:any`        | Assign a case to another reviewer                                                         | `CaseVisibleToRole`                                                                                            | A        |
| `moderation:case:reassign`          | Take a case from another reviewer                                                         | `AuditRequired`                                                                                                | A, J     |
| `moderation:case:release`           | Release the lock without deciding                                                         | `CaseAssignedToActor`                                                                                          | A        |
| `moderation:case:escalate`          | Escalate to a higher queue                                                                | `CaseAssignedToActor`                                                                                          | A        |
| `moderation:case:comment`           | Add an internal note                                                                      | `CaseAssignedToActor`                                                                                          | A        |
| `moderation:decision:create`        | Decide with a non-severe action (no-action, label, reach limit, content removal, warning) | `CaseAssignedToActor`, `ActionWithinRoleCeiling`                                                               | A        |
| `moderation:decision:create:severe` | Decide with feature restriction, suspension, or ban                                       | `CaseAssignedToActor`, `ActionWithinRoleCeiling`                                                               | A, J     |
| `moderation:content:remove`         | Remove a piece of content                                                                 | `CaseAssignedToActor`                                                                                          | A        |
| `moderation:content:label`          | Apply a safety label / interstitial                                                       | `CaseAssignedToActor`                                                                                          | A        |
| `moderation:content:restrict-reach` | Limit distribution without removal                                                        | `CaseAssignedToActor`                                                                                          | A        |
| `moderation:user:warn`              | Issue a warning                                                                           | `CaseAssignedToActor`                                                                                          | A        |
| `moderation:user:restrict-feature`  | Restrict posting/commenting/messaging                                                     | `CaseAssignedToActor`                                                                                          | A, J     |
| `moderation:user:suspend`           | Temporary suspension                                                                      | `CaseAssignedToActor`                                                                                          | A, J     |
| `moderation:user:ban`               | Permanent ban                                                                             | `CaseAssignedToActor`, `TwoPersonApproval` when the account has > 100 000 followers                            | A, J     |
| `moderation:user:unban`             | Reverse a ban                                                                             | `NotOriginalDecider`, `AuditRequired`                                                                          | A, J     |
| `moderation:strike:adjust`          | Add/remove/expire a strike manually                                                       | `AuditRequired`                                                                                                | A, J     |
| `moderation:bulk:execute`           | Apply an action to up to 50 targets                                                       | `AllTargetsInSameCluster`, `TwoPersonApproval` above 200 targets/24 h                                          | A, J     |
| `moderation:message:read:case`      | Read the reported window of a conversation                                                | `CaseFromParticipantReport`, `CaseAssignedToActor`, `CaseEvidenceWindow`, `StepUpRecent(15m)`, `AuditRequired` | A, SU, J |
| `moderation:policy:write`           | Edit the policy taxonomy, severities, SLAs                                                | `AuditRequired`                                                                                                | A, J     |
| `moderation:queue:configure`        | Create queues, edit routing rules and SLAs                                                | `AuditRequired`                                                                                                | A, J     |
| `moderation:hash-list:manage`       | Manage the known-bad hash lists                                                           | `AuditRequired`, `TwoPersonApproval`                                                                           | A, J, 2P |
| `moderation:law-enforcement:refer`  | Refer a case to law enforcement / child-safety authority                                  | `AuditRequired`, `LegalNotified`                                                                               | A, J     |
| `moderation:transparency:publish`   | Publish a transparency report                                                             | `AuditRequired`                                                                                                | A, J     |
| `moderation:wellbeing:optout:own`   | Opt out of specific graphic categories                                                    | `IsSelf`                                                                                                       | A        |

### 3.11 `reports`

| Permission                            | Description                                                | Guards                                                                  | Flags |
| ------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- | ----- |
| `reports:report:create`               | Report content, an account, a conversation, or a community | `ReportRateWithinBudget`                                                | A     |
| `reports:report:read:own`             | See own submitted reports and their status                 | `IsReporter`                                                            |       |
| `reports:report:withdraw:own`         | Withdraw a report                                          | `IsReporter`, `CaseNotDecided`                                          | A     |
| `reports:report:read:any`             | Read any report                                            | `AuditRequired`                                                         | A     |
| `reports:report:triage`               | Adjust category/severity before routing                    | `CaseAssignedToActor`                                                   | A     |
| `reports:report:merge`                | Merge duplicate reports into one case                      | `CaseAssignedToActor`                                                   | A     |
| `reports:reporter:identity:read:case` | See who reported (normally hidden from reviewers)          | `CaseAssignedToActor`, `RoleAtLeast(SENIOR_MODERATOR)`, `AuditRequired` | A, J  |
| `reports:report:abuse-flag:write`     | Mark a reporter as abusing the report system               | `AuditRequired`                                                         | A, J  |

### 3.12 `appeals`

| Permission                     | Description                              | Guards                                                                                      | Flags |
| ------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------- | ----- |
| `appeals:appeal:create:own`    | Appeal a decision against you            | `IsEnforcementSubject`, `AppealWindowOpen(30d)`, `NoExistingAppeal`, `DecisionIsAppealable` | A     |
| `appeals:appeal:read:own`      | Track own appeal                         | `IsAppellant`                                                                               |       |
| `appeals:appeal:read:any`      | Read any appeal                          | `AuditRequired`                                                                             | A     |
| `appeals:appeal:assign`        | Assign an appeal to a reviewer           | `NotOriginalDecider`                                                                        | A     |
| `appeals:appeal:decide`        | Uphold or overturn a non-severe decision | `AppealAssignedToActor`, `NotOriginalDecider`                                               | A, J  |
| `appeals:appeal:decide:severe` | Uphold or overturn a suspension or ban   | `AppealAssignedToActor`, `NotOriginalDecider`                                               | A, J  |
| `appeals:appeal:reopen`        | Reopen a closed appeal (new evidence)    | `AuditRequired`                                                                             | A, J  |

### 3.13 `admin`

Account and staff administration. Deliberately **disjoint from moderation enforcement** so that no
single role can both administer staff and enforce policy (§5.4).

| Permission                            | Description                                                                                                            | Guards                                                                                                                           | Flags        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `admin:user:search`                   | Search accounts by handle, id, or verified contact hash                                                                | `AuditRequired`, `NoBulkExport`                                                                                                  | A            |
| `admin:user:read`                     | Read an account record's administrative fields (state, dates, strike count) — **not** content, **not** contact details | `AuditRequired`                                                                                                                  | A            |
| `admin:user:contact:read:case`        | Read email/phone in a support case                                                                                     | `CaseAssignedToActor`, `StepUpRecent(15m)`, `AuditRequired`                                                                      | A, SU, J     |
| `admin:user:state:write`              | Reactivate, or place a hold on, an account for administrative reasons                                                  | `AuditRequired`, `NotEnforcementAction`                                                                                          | A, J         |
| `admin:user:dob:correct`              | Correct a birth date with evidence                                                                                     | `AuditRequired`, `EvidenceAttached`                                                                                              | A, J         |
| `admin:user:handle:release`           | Release a handle (impersonation or trademark resolution)                                                               | `AuditRequired`                                                                                                                  | A, J         |
| `admin:user:account-recovery:execute` | Complete a manual recovery after identity checks                                                                       | `StepUpRecent(15m)`, `TwoPersonApproval`, `AuditRequired`                                                                        | A, SU, J, 2P |
| `admin:data-request:execute`          | Run an export or deletion on a verified data-subject request                                                           | `RequestVerified`, `AuditRequired`                                                                                               | A, J         |
| `admin:legal-hold:write`              | Place or lift a legal hold that suspends deletion                                                                      | `LegalApprovalAttached`, `AuditRequired`                                                                                         | A, J         |
| `admin:staff:read`                    | List staff accounts and their roles                                                                                    | `AuditRequired`                                                                                                                  | A            |
| `admin:staff:create`                  | Create a staff account                                                                                                 | `AuditRequired`                                                                                                                  | A, J         |
| `admin:staff:disable`                 | Disable a staff account                                                                                                | `AuditRequired`                                                                                                                  | A, J         |
| `admin:role:grant`                    | Grant a role                                                                                                           | `IsNotSelf`, `TargetRoleWithinGrantCeiling`, `StepUpRecent(15m)`, `AuditRequired`; `TwoPersonApproval` for `ADMIN`/`SUPER_ADMIN` | A, SU, J, 2P |
| `admin:role:revoke`                   | Revoke a role                                                                                                          | `StepUpRecent(15m)`, `AuditRequired`                                                                                             | A, SU, J     |
| `admin:permission:read`               | Read the permission catalogue and effective sets                                                                       | —                                                                                                                                |              |
| `admin:announcement:write`            | Publish an in-product announcement                                                                                     | `AuditRequired`                                                                                                                  | A, J         |
| `admin:transparency-report:write`     | Generate, read and publish aggregate, suppressed transparency reports (no case, person or content)                     | `AuditRequired` (generate, publish)                                                                                              | A            |
| `admin:incident:read`                 | Read the system incident log (severity, status, times, staff summary, runbook) — the platform, not a person            | —                                                                                                                                |              |
| `admin:incident:write`                | Open, update, mitigate, resolve and re-open system incidents                                                           | `AuditRequired`                                                                                                                  | A            |
| `admin:approval:grant`                | Act as the second approver for a `2P` action                                                                           | `IsNotRequester`, `AuditRequired`                                                                                                | A, J         |
| `admin:break-glass:activate`          | Activate a `SUPER_ADMIN` session                                                                                       | `SecondApproverPresent`, `TimeBoxed(60m)`, `AuditRequired`                                                                       | A, J, 2P     |

There is **no impersonation permission**. Nexora has no "log in as user" capability, and none may be
added: support diagnoses issues from the account's own administrative record and from the user's
description, never by assuming their session. Any future proposal must come through a threat-model
review.

### 3.14 `flags`, `config`

| Permission               | Description                                    | Guards                                | Flags    |
| ------------------------ | ---------------------------------------------- | ------------------------------------- | -------- |
| `flags:read`             | Read flag definitions and current state        | —                                     |          |
| `flags:write`            | Create/edit a flag                             | `AuditRequired`                       | A        |
| `flags:targeting:write`  | Change rollout percentages and targeting rules | `AuditRequired`                       | A        |
| `flags:killswitch:write` | Flip a kill switch (disable a subsystem)       | `AuditRequired`, `StepUpRecent(15m)`  | A, SU, J |
| `config:read`            | Read runtime configuration                     | —                                     |          |
| `config:write`           | Change runtime configuration                   | `AuditRequired`, `StepUpRecent(15m)`  | A, SU, J |
| `config:ratelimit:write` | Change rate-limit parameters                   | `AuditRequired`, `WithinSafetyBounds` | A, SU, J |
| `config:branding:write`  | Change branding properties                     | `AuditRequired`                       | A        |
| `config:locale:write`    | Add/edit locales and copy overrides            | `AuditRequired`                       | A        |

`config:ratelimit:write` is bounded: a limiter may not be raised above 10× its documented baseline
(§9.3 of the threat model) or disabled entirely through configuration. Disabling requires
`flags:killswitch:write` plus an incident reference.

### 3.15 `analytics`, `audit`, `security`, `billing`

| Permission                            | Description                                                | Guards                                                                | Flags        |
| ------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------- | ------------ |
| `analytics:dashboard:read`            | View product dashboards                                    | `AggregateOnly(25)`                                                   |              |
| `analytics:metric:read:aggregate`     | Read metric series                                         | `AggregateOnly(25)`                                                   |              |
| `analytics:cohort:read:aggregate`     | Read cohort/retention aggregates                           | `AggregateOnly(25)`                                                   |              |
| `analytics:query:run:aggregate`       | Run an ad-hoc aggregate query                              | `AggregateOnly(25)`, `NoJoinToIdentity`, `QueryAudited`               | A            |
| `analytics:export:aggregate`          | Export aggregate results (≤ 1 000 rows)                    | `AggregateOnly(25)`, `RowCap(1000)`, `AuditRequired`                  | A            |
| `analytics:event-schema:write`        | Edit the analytics event schema                            | `AuditRequired`                                                       | A            |
| `analytics:creator-insights:read:own` | Creator/page insights about own content                    | `IsSelf` or `IsPageAnalystOrAbove`                                    |              |
| `audit:log:read:own-actions`          | Read own audit trail                                       | `IsSelf`                                                              |              |
| `audit:log:read`                      | Read the audit log                                         | `AuditRequired` (reading the audit log is itself audited)             | A            |
| `audit:log:search`                    | Search the audit log by actor/target/time                  | `AuditRequired`                                                       | A            |
| `audit:log:export`                    | Export an audit range for an investigation                 | `AuditRequired`, `TwoPersonApproval`                                  | A, J, 2P     |
| `audit:integrity:verify`              | Run the hash-chain verifier                                | —                                                                     | A            |
| `security:session:read:any`           | List another account's sessions                            | `CaseAssignedToActor` or `IncidentReferenceAttached`, `AuditRequired` | A, J         |
| `security:session:revoke:any`         | Revoke another account's sessions                          | `AuditRequired`                                                       | A, J         |
| `security:mfa:reset:any`              | Reset a user's MFA after identity verification             | `StepUpRecent(15m)`, `TwoPersonApproval`, `AuditRequired`             | A, SU, J, 2P |
| `security:trust-level:override`       | Pin an account's trust level                               | `AuditRequired`, `Expires(90d)`                                       | A, J         |
| `security:blocklist:write`            | Add/remove an IP, ASN, or device signal from the blocklist | `AuditRequired`, `Expires(30d)`                                       | A, J         |
| `security:sensitive-account:manage`   | Add/remove an account from the watchlist                   | `AuditRequired`                                                       | A, J         |
| `security:incident:declare`           | Declare a security incident                                | —                                                                     | A            |
| `security:alert:read`                 | Read security alerts                                       | —                                                                     |              |
| `security:alert:triage`               | Triage/close security alerts                               | `AuditRequired`                                                       | A            |
| `security:secret:rotate`              | Trigger a secret rotation                                  | `StepUpRecent(15m)`, `AuditRequired`                                  | A, SU, J     |
| `security:pentest-finding:write`      | Record/update pentest findings                             | `AuditRequired`                                                       | A            |
| `billing:subscription:read:own`       | Read own subscription                                      | `IsSelf`                                                              |              |
| `billing:payment-method:write:own`    | Manage own payment method                                  | `IsSelf`, `StepUpRecent(15m)`                                         | A, SU        |
| `billing:invoice:read:own`            | Read own invoices                                          | `IsSelf`                                                              |              |
| `billing:payout:read:own`             | Read own payouts                                           | `IsSelf`, `RoleAtLeast(CREATOR)`                                      |              |
| `billing:refund:execute`              | Issue a refund                                             | `AuditRequired`, `TwoPersonApproval`                                  | A, J, 2P     |
| `billing:plan:write`                  | Create/edit plans and prices                               | `AuditRequired`                                                       | A, J         |

**`billing` is a reserved namespace with no implementation.** No billing endpoint exists in
Phase 1–6. Any route in the namespace returns `501` with `error.code = NOT_IMPLEMENTED`, per
canonical decision §10.2 (no fake functionality). The permissions are catalogued now so that the
role matrix is complete and so that no T&S role accidentally inherits billing power later.

There is **no `audit:log:delete` or `audit:log:update` permission, and none may be created.** The
append-only property is enforced at the database grant level and by a trigger (see
`THREAT_MODEL.md` T-23). `SUPER_ADMIN` cannot delete audit records either.

---

## 4. Role × Permission matrix

### Legend

| Symbol | Meaning                                                                                                                                                                                                                                                          |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅     | **Granted.** The role holds this permission by default. ABAC guards listed in §3 still apply                                                                                                                                                                     |
| ➖     | **Conditional.** Granted only when an additional condition holds: a `2P` approval, an active break-glass session, a per-account allowlist entry (`SERVICE_ACCOUNT`), a case assignment, or an opt-in product role gate. The condition is named in the row's note |
| ❌     | **Denied.** Not in the role's permission set. A request is rejected with `FORBIDDEN` or, for privacy-sensitive resources, the resource's not-found code                                                                                                          |

Column keys: **USR** `USER`, **CRE** `CREATOR`, **BUS** `BUSINESS`, **SUP** `SUPPORT`,
**MOD** `MODERATOR`, **SMOD** `SENIOR_MODERATOR`, **TSA** `TRUST_SAFETY_ADMIN`,
**ANL** `ANALYST`, **OPS** `OPERATIONS_ADMIN`, **ADM** `ADMIN`, **SA** `SUPER_ADMIN`,
**SVC** `SERVICE_ACCOUNT`.

Staff roles (SUP…SA) hold **no product permissions at all** — a staff account cannot post, comment,
follow, or message. Product permissions in §4.1–§4.8 are therefore ❌ for every staff column, and
that is intentional: staff work is done from a staff account, personal activity from a personal
account, and the two are never the same identity.

`SA` (`SUPER_ADMIN`) is shown as ➖ wherever it can act, because every `SUPER_ADMIN` action requires
an activated break-glass session (`admin:break-glass:activate`, second approver, 60-minute box) and
a justification string. `SUPER_ADMIN` is never a convenience role.

### 4.1 `auth`

| Permission                               | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ---------------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `auth:session:create`                    | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ➖  | ❌  |
| `auth:session:refresh`                   | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ❌  | ❌  |
| `auth:session:list:own`                  | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ✅  | ❌  |
| `auth:session:revoke:own`                | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ✅  | ❌  |
| `auth:password:change:own`               | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ✅  | ❌  |
| `auth:password:reset:request`            | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ❌  | ❌  |
| `auth:password:reset:complete`           | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ❌  | ❌  |
| `auth:mfa:enroll:own`                    | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ✅  | ❌  |
| `auth:mfa:remove:own`                    | ✅  | ✅  | ✅  | ➖  | ➖  | ➖   | ➖  | ➖  | ➖  | ➖  | ❌  | ❌  |
| `auth:mfa:recovery-codes:regenerate:own` | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ✅  | ❌  |
| `auth:passkey:register:own`              | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ✅  | ❌  |
| `auth:oauth:link:own`                    | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `auth:stepup:perform`                    | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ✅  | ❌  |
| `auth:token:introspect`                  | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ➖  |

Notes: staff `auth:mfa:remove:own` is ➖ — a staff member may rotate factors but may never end up
with zero factors; the request is rejected unless a stronger factor is already enrolled.
`SUPER_ADMIN` cannot remove its own MFA at all. Staff accounts cannot use social sign-in.
`SVC` ➖ = only when the service account's allowlist includes it.

### 4.2 `users`

| Permission                           | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ------------------------------------ | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `users:profile:read:public`          | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ✅  | ➖  | ➖  |
| `users:profile:read:any`             | ❌  | ❌  | ❌  | ❌  | ➖  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `users:profile:write:own`            | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:account:read:own`             | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ✅  | ❌  |
| `users:account:deactivate:own`       | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:account:delete:own`           | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:account:export:own`           | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:contact:change:own`           | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ❌  | ❌  |
| `users:handle:change:own`            | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:contact:verify:own`           | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ❌  | ❌  |
| `users:privacy:read:own`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:privacy:write:own`            | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:block:write:own`              | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:block:read:own`               | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:mute:write:own`               | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:restrict:write:own`           | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:follow:write:own`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:friend:request:write:own`     | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:closefriends:write:own`       | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:friendlist:read`              | ✅  | ✅  | ✅  | ❌  | ➖  | ➖   | ➖  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `users:followinglist:read`           | ✅  | ✅  | ✅  | ❌  | ➖  | ➖   | ➖  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `users:discovery:contacts`           | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:invite:write:own`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:search-history:read:own`      | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:search-history:clear:own`     | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `users:notification-prefs:write:own` | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ❌  | ❌  |
| `users:pii:read:case`                | ❌  | ❌  | ❌  | ➖  | ➖  | ➖   | ✅  | ❌  | ❌  | ➖  | ➖  | ❌  |
| `users:handle:read:history`          | ❌  | ❌  | ❌  | ➖  | ➖  | ✅   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |

Notes: `MOD` ➖ on `users:profile:read:any` and on the graph lists means **case-bound only** — the
target must be a subject of a case assigned to the actor. `SUP`/`MOD`/`SMOD`/`ADM` ➖ on
`users:pii:read:case` means the case must be assigned to the actor, the read is limited to the
fields the case type declares, step-up is required, and the exact fields touched are recorded.
`ANL` and `OPS` never read individual profiles at all.

### 4.3 `posts`

| Permission                      | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `posts:post:create`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:post:read`               | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ➖  | ➖  |
| `posts:post:update:own`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:post:audience:write:own` | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:post:delete:own`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:post:pin:own`            | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:draft:write:own`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:schedule:write:own`      | ❌  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:reaction:write`          | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:share:write`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:bookmark:write:own`      | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:insights:read:own`       | ➖  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:story:create`            | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:story:read`              | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `posts:story:viewers:read:own`  | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:story:delete:own`        | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:shortvideo:create`       | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:shortvideo:read`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `posts:hashtag:follow:own`      | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `posts:post:read:case`          | ❌  | ❌  | ❌  | ➖  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |

Notes: `USR` ➖ on `posts:insights:read:own` = basic counts only (reactions, comments, shares);
retention curves and audience breakdowns require `CREATOR`/`BUSINESS`. `SUP` ➖ on
`posts:post:read:case` = only for cases in the support queue, and only public-audience content;
private-audience content requires `MODERATOR`+.

### 4.4 `comments`

| Permission                               | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ---------------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `comments:comment:create`                | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `comments:comment:read`                  | ✅  | ✅  | ✅  | ❌  | ➖  | ➖   | ➖  | ❌  | ❌  | ❌  | ➖  | ➖  |
| `comments:comment:update:own`            | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `comments:comment:delete:own`            | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `comments:comment:delete:on-own-content` | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `comments:comment:hide:on-own-content`   | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `comments:comment:pin:on-own-content`    | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `comments:controls:write:own`            | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `comments:approval:manage:own`           | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `comments:reaction:write`                | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |

Note: staff ➖ on `comments:comment:read` = case-bound evidence view only.

### 4.5 `media`

| Permission                     | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ------------------------------ | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `media:upload:ticket:create`   | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ➖  |
| `media:asset:read`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ➖  | ➖  |
| `media:alt-text:write:own`     | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `media:asset:delete:own`       | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `media:limits:elevated`        | ❌  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `media:asset:read:case`        | ❌  | ❌  | ❌  | ➖  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `media:variant:regenerate:any` | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ✅  | ❌  | ➖  | ➖  |
| `media:asset:purge:any`        | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |

Note: `media:asset:read:case` always renders behind `BlurByDefault`; a reviewer must explicitly
reveal, and the reveal is a separate audit event.

### 4.6 `messaging`

| Permission                             | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| -------------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `messaging:conversation:create`        | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:conversation:read:member`   | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:conversation:list:own`      | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:conversation:leave:member`  | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:conversation:mute:member`   | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:message:send:member`        | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:message:read:member`        | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:message:delete:own`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:message:delete:for-self`    | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:receipt:write:own`          | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:typing:write:own`           | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:request:manage:own`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:group:manage:admin`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `messaging:conversation:report:member` | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |

**No role — including `SUPER_ADMIN` — holds a general message-read permission.** Message content is
reachable only through `moderation:message:read:case` under the conditions in §6.4.

### 4.7 `communities`

| Permission                                 | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ------------------------------------------ | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `communities:community:create`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:community:read`               | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ✅  | ➖  | ➖  |
| `communities:community:update:owner`       | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:community:delete:owner`       | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:community:transfer:owner`     | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:membership:join`              | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:membership:leave`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:membership:approve:moderator` | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:membership:remove:moderator`  | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:ban:write:moderator`          | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:role:assign:owner`            | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:post:moderate:moderator`      | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:rule:write:moderator`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:invite:write:member`          | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:report:read:moderator`        | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `communities:feature:any`                  | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ✅  | ❌  | ➖  | ❌  |
| `communities:community:quarantine:any`     | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |

The `:owner` / `:moderator` / `:member` rows are ✅ for product roles because the **guard** decides:
any user _can_ hold community authority, and `IsCommunityOwner` / `IsCommunityModerator` /
`IsCommunityMember` determine whether they hold it for this particular community. Community
authority is not a platform role and grants nothing outside that community.

### 4.8 `pages`, `events`

| Permission                         | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ---------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `pages:page:create`                | ❌  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `pages:page:read`                  | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ✅  | ➖  | ➖  |
| `pages:page:update:admin`          | ❌  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `pages:page:delete:admin`          | ❌  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `pages:role:assign:admin`          | ❌  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `pages:post:publish:admin`         | ❌  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `pages:insights:read:admin`        | ❌  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `pages:verification:request:admin` | ❌  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `pages:verification:decide:any`    | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `events:event:create`              | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `events:event:read`                | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ✅  | ➖  | ➖  |
| `events:event:update:host`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `events:event:cancel:host`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `events:cohost:assign:host`        | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `events:rsvp:write`                | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `events:invite:write:host`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `events:attendee:read:host`        | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |

Notes on the `pages` rows: every `:admin` permission is granted to `CREATOR`/`BUSINESS` and decided **per page** by
`PageAuthority`, exactly as the community `:owner` rows are decided per community. Holding
`pages:page:update:admin` does not identify which page. `pages:page:read` is ✅ for `USER` because reading a
published page is an ordinary product read; creating and administering one is not.

The `events` `:host` rows are ✅ for product roles for the same reason: any user can host an event, and
`IsEventHost` decides whether they host _this_ one. Host authority is not a platform role and grants nothing
outside that event.

### 4.8a `recommendations`

| Permission                           | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ------------------------------------ | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `recommendations:read:own`           | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `recommendations:feedback:write:own` | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |

❌ for every staff role including `SUPER_ADMIN`, and there is no `:any` variant to grant. This is the same shape as
`notifications:read:own` and `users:search-history:read:own`: a per-account derived surface that reveals the shape
of somebody's whole social graph, with no support or investigative use that the account holder could not serve
themselves.

### 4.9 `moderation`

| Permission                          | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ----------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `moderation:queue:read`             | ❌  | ❌  | ❌  | ➖  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:case:read`              | ❌  | ❌  | ❌  | ➖  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:case:assign:self`       | ❌  | ❌  | ❌  | ➖  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:case:assign:any`        | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:case:reassign`          | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:case:release`           | ❌  | ❌  | ❌  | ➖  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:case:escalate`          | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:case:comment`           | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:decision:create`        | ❌  | ❌  | ❌  | ❌  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:decision:create:severe` | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:content:remove`         | ❌  | ❌  | ❌  | ❌  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:content:label`          | ❌  | ❌  | ❌  | ❌  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:content:restrict-reach` | ❌  | ❌  | ❌  | ❌  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:user:warn`              | ❌  | ❌  | ❌  | ❌  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:user:restrict-feature`  | ❌  | ❌  | ❌  | ❌  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:user:suspend`           | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:user:ban`               | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:user:unban`             | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:strike:adjust`          | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:bulk:execute`           | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:message:read:case`      | ❌  | ❌  | ❌  | ❌  | ➖  | ➖   | ➖  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `moderation:policy:write`           | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:queue:configure`        | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:hash-list:manage`       | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:law-enforcement:refer`  | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:transparency:publish`   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `moderation:wellbeing:optout:own`   | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ❌  | ❌  |

Notes: `SUP` ➖ = the support queue only (account-access, billing-adjacent, and "how do I" cases);
support can escalate and annotate but **cannot decide** any policy case. `MOD`/`SMOD`/`TSA` ➖ on
`moderation:message:read:case` = the conditions in §6.4 must all hold; the permission is never
usable without a participant report on that conversation. `SMOD` ➖ on `moderation:user:unban` =
only when they were not the original decider. `SMOD` ➖ on `moderation:law-enforcement:refer` = may
initiate for child-safety and credible-imminent-harm categories (which cannot wait), but Legal is
notified automatically and `TRUST_SAFETY_ADMIN` reviews within 24 h.
`SUPER_ADMIN` ❌ on `moderation:message:read:case` is deliberate: break-glass exists to restore
platform function, not to read private conversations.

### 4.10 `reports`, `appeals`

| Permission                            | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ------------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `reports:report:create`               | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `reports:report:read:own`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `reports:report:withdraw:own`         | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `reports:report:read:any`             | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `reports:report:triage`               | ❌  | ❌  | ❌  | ➖  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `reports:report:merge`                | ❌  | ❌  | ❌  | ❌  | ✅  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `reports:reporter:identity:read:case` | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `reports:report:abuse-flag:write`     | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `appeals:appeal:create:own`           | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `appeals:appeal:read:own`             | ✅  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `appeals:appeal:read:any`             | ❌  | ❌  | ❌  | ✅  | ➖  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `appeals:appeal:assign`               | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `appeals:appeal:decide`               | ❌  | ❌  | ❌  | ❌  | ➖  | ✅   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `appeals:appeal:decide:severe`        | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |
| `appeals:appeal:reopen`               | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ❌  | ➖  | ❌  |

Notes: `MOD` ➖ on `appeals:appeal:decide` = may decide appeals of _content-level_ decisions only,
and never their own (`NotOriginalDecider`). `SMOD` ➖ on `appeals:appeal:decide:severe` = permitted,
but never for a decision they or a reviewer they manage made; otherwise it routes to `TSA`.
Reporter identity is hidden from `MODERATOR` by default — cases show a reporter _token_, not a user.

### 4.11 `admin`

| Permission                            | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ------------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `admin:user:search`                   | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:user:read`                     | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:user:contact:read:case`        | ❌  | ❌  | ❌  | ➖  | ❌  | ➖   | ✅  | ❌  | ❌  | ➖  | ➖  | ❌  |
| `admin:user:state:write`              | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ➖  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:user:dob:correct`              | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:user:handle:release`           | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:user:account-recovery:execute` | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ➖  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:data-request:execute`          | ❌  | ❌  | ❌  | ➖  | ❌  | ❌   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:legal-hold:write`              | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:staff:read`                    | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ➖  | ✅  | ➖  | ❌  |
| `admin:staff:create`                  | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:staff:disable`                 | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ➖  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:role:grant`                    | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:role:revoke`                   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ➖  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:permission:read`               | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ➖  | ❌  |
| `admin:announcement:write`            | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ➖  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `admin:transparency-report:write`     | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:incident:read`                 | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ➖  | ❌  |
| `admin:incident:write`                | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `admin:approval:grant`                | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `admin:break-glass:activate`          | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ✅  | ➖  | ❌  |

Notes: `TSA` ➖ on `admin:user:state:write` = may lift an administrative hold that its own team
placed, not general account administration. `TSA` ➖ on `admin:staff:disable` and
`admin:role:revoke` = emergency revocation of a T&S role during a suspected insider incident,
which pages Security and `ADMIN` immediately. `TSA` ➖ on `admin:announcement:write` = safety
announcements only. `OPS` ➖ on `admin:staff:read` = names and roles for on-call routing, no
contact details. `SUP` ➖ on `admin:data-request:execute` = may _intake and verify_ a request;
execution requires `TSA`/`ADM`. `SUP`/`SMOD`/`ADM` ➖ on `admin:user:contact:read:case` = case-bound,
step-up, field-level audit.

### 4.12 `flags`, `config`

| Permission               | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ------------------------ | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `flags:read`             | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ➖  | ➖  |
| `flags:write`            | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ➖  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `flags:targeting:write`  | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `flags:killswitch:write` | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ➖  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `config:read`            | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ➖  | ➖  |
| `config:write`           | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `config:ratelimit:write` | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ➖  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `config:branding:write`  | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `config:locale:write`    | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ✅  | ✅  | ➖  | ❌  |

Notes: `TSA` ➖ on `flags:write` / `flags:killswitch:write` / `config:ratelimit:write` = **safety
flags only**, an explicitly enumerated allowlist (`safety.*`, `moderation.*`, `ratelimit.abuse.*`)
so that T&S can turn off an abused feature during an incident without holding general operations
power. Any flag outside the allowlist is `FORBIDDEN` for `TSA`.

### 4.13 `analytics`, `audit`

| Permission                            | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ------------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `analytics:dashboard:read`            | ❌  | ❌  | ❌  | ➖  | ➖  | ✅   | ✅  | ✅  | ✅  | ✅  | ➖  | ❌  |
| `analytics:metric:read:aggregate`     | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ✅  | ✅  | ✅  | ➖  | ➖  |
| `analytics:cohort:read:aggregate`     | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ✅  | ✅  | ✅  | ➖  | ❌  |
| `analytics:query:run:aggregate`       | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ✅  | ➖  | ➖  | ➖  | ❌  |
| `analytics:export:aggregate`          | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ✅  | ❌  | ➖  | ➖  | ❌  |
| `analytics:event-schema:write`        | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ➖  | ✅  | ✅  | ➖  | ❌  |
| `analytics:creator-insights:read:own` | ➖  | ✅  | ✅  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `audit:log:read:own-actions`          | ✅  | ✅  | ✅  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ✅  | ❌  |
| `audit:log:read`                      | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `audit:log:search`                    | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `audit:log:export`                    | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ➖  | ❌  | ❌  | ➖  | ➖  | ❌  |
| `audit:integrity:verify`              | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ✅  | ✅  | ➖  | ➖  |

Notes: `SUP`/`MOD` ➖ on `analytics:dashboard:read` = the moderation operations dashboard only
(queue depth, SLA attainment, own throughput). `SMOD` ➖ on `audit:log:read`/`search` = restricted
to moderation-domain events for the cases in their team's scope. `ANL` ➖ on
`analytics:event-schema:write` = may propose a schema change; merge requires `OPS`/`ADM`.
`audit:log:export` is ➖ everywhere because it always requires a second approver.
**No role can modify or delete audit records; the permissions do not exist.**

### 4.14 `security`

| Permission                          | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ----------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `security:session:read:any`         | ❌  | ❌  | ❌  | ➖  | ❌  | ➖   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `security:session:revoke:any`       | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `security:mfa:reset:any`            | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ➖  | ➖  | ❌  |
| `security:trust-level:override`     | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ✅  | ❌  | ➖  | ❌  |
| `security:blocklist:write`          | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `security:sensitive-account:manage` | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ❌  | ✅  | ➖  | ❌  |
| `security:incident:declare`         | ❌  | ❌  | ❌  | ✅  | ✅  | ✅   | ✅  | ✅  | ✅  | ✅  | ➖  | ❌  |
| `security:alert:read`               | ❌  | ❌  | ❌  | ❌  | ❌  | ✅   | ✅  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `security:alert:triage`             | ❌  | ❌  | ❌  | ❌  | ❌  | ➖   | ✅  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `security:secret:rotate`            | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ✅  | ✅  | ➖  | ❌  |
| `security:pentest-finding:write`    | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ✅  | ❌  | ✅  | ✅  | ➖  | ❌  |

Notes: `SUP` ➖ on `security:session:read:any` = device/geo summary for a user who reports "someone
else is in my account", never IP addresses in full, always case-bound. `SMOD` ➖ = for accounts that
are the subject of an assigned case. `ADM` ➖ on `security:mfa:reset:any` = permitted only as the
second approver alongside `TSA`, never alone. **Anyone may declare an incident** — that is
deliberate and `security:incident:declare` is granted broadly across staff.

### 4.15 `billing` (reserved, unimplemented)

| Permission                         | USR | CRE | BUS | SUP | MOD | SMOD | TSA | ANL | OPS | ADM | SA  | SVC |
| ---------------------------------- | --- | --- | --- | --- | --- | ---- | --- | --- | --- | --- | --- | --- |
| `billing:subscription:read:own`    | ➖  | ➖  | ➖  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `billing:payment-method:write:own` | ➖  | ➖  | ➖  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `billing:invoice:read:own`         | ➖  | ➖  | ➖  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `billing:payout:read:own`          | ❌  | ➖  | ➖  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ❌  | ❌  | ❌  |
| `billing:refund:execute`           | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ➖  | ➖  | ❌  |
| `billing:plan:write`               | ❌  | ❌  | ❌  | ❌  | ❌  | ❌   | ❌  | ❌  | ❌  | ➖  | ➖  | ❌  |

Every ➖ here means "when billing ships"; today all of these routes return `501 NOT_IMPLEMENTED`.
Note that the entire T&S ladder is ❌ across the whole billing domain, and that stays true when
billing ships (§5.1).

### 4.16 `SERVICE_ACCOUNT` allowlistable set

A service account starts with **zero** permissions. Only the following may ever be granted, and
only per-account with a named owner, an expiry, and a quarterly review:

```
auth:token:introspect
users:profile:read:public          (public projection only, for the sitemap/embed renderer)
posts:post:read                    (PUBLIC audience only, enforced by PublicProjectionOnly)
comments:comment:read              (PUBLIC audience only)
media:upload:ticket:create         (media pipeline re-encode service)
media:asset:read                   (CDN warmer, PUBLIC audience only)
media:variant:regenerate:any       (media pipeline)
communities:community:read         (public communities only)
pages:page:read / events:event:read (public projections only)
flags:read  |  config:read
analytics:metric:read:aggregate    (metrics exporter)
audit:integrity:verify             (nightly verifier job)
```

Anything not on this list is refused at grant time by `RoleGrantService`, which validates against
`ServiceAccountAllowlist`. A service account can never hold a `moderation:*`, `admin:*`,
`appeals:*`, `security:*` (except the verifier), `messaging:*`, or any `:case`-scoped permission.

---

<a id="explicit-deny"></a>

## 5. Explicit deny statements

These are not defaults. They are **invariants**, each backed by a test that fails the build.

### 5.1 `MODERATOR` (and the whole T&S ladder) must not reach billing, secrets, infrastructure, or employee data

| Denied to `SUPPORT`, `MODERATOR`, `SENIOR_MODERATOR`, `TRUST_SAFETY_ADMIN`                                           | Why                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every `billing:*` permission, including read                                                                         | Payment data is a separate blast radius with separate regulatory exposure. Content moderation never requires it. Refunds and payouts are handled by `ADMIN` with a second approver |
| `security:secret:rotate` and any access to Secrets Manager / SSM / KMS                                               | Content moderation never requires credential material. `TSA`'s incident role is to disable a _feature_, not to touch secrets                                                       |
| Any infrastructure capability: Terraform apply, Kubernetes access, database console, deploy pipelines, cloud console | These are not permissions in this catalogue at all; they are IAM/Kubernetes RBAC and are granted only to Platform/SRE engineers via `infrastructure/terraform/modules/iam`         |
| `admin:staff:create`, `admin:role:grant`                                                                             | Nobody in the enforcement path may expand the enforcement team. `TSA` may _request_ a grant; only `ADMIN` executes it                                                              |
| Employee data: HR records, compensation, performance, personal contact details of staff                              | Not in the product at all. `admin:staff:read` returns account id, display name, role, and MFA status — nothing else                                                                |
| `config:write`, `config:branding:write`, `config:locale:write`, `flags:targeting:write`                              | General product configuration is Operations' job. `TSA`'s allowlisted safety flags are the deliberate, bounded exception                                                           |
| `messaging:message:read:member` and any general message read                                                         | Message content is reachable only per §6.4                                                                                                                                         |
| Bulk export of user PII                                                                                              | No such endpoint exists for any role                                                                                                                                               |

Enforcement: `backend/api/src/test/java/com/nexora/platform/security/RoleDenyInvariantTest.java` asserts that
the effective permission set of `SUPPORT`, `MODERATOR`, `SENIOR_MODERATOR`, and
`TRUST_SAFETY_ADMIN` has an empty intersection with the `billing:*` namespace, with
`security:secret:rotate`, with `admin:staff:create`, and with `admin:role:grant`. Adding a
permission that breaks this fails CI.

### 5.2 `ANALYST` is aggregate-read-only

| Invariant                             | Detail                                                                                                                                                                                                                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No individual-level data, ever        | Every `analytics:*` permission held by `ANALYST` carries the `:aggregate` scope and the `AggregateOnly(minBucket=25)` guard. A query whose result set contains a bucket with fewer than 25 distinct users is rejected with `AGGREGATE_MINIMUM_NOT_MET`, not silently suppressed |
| No identity join                      | `NoJoinToIdentity` rejects any ad-hoc query that references `identity_*`, `auth_*`, `messaging_*`, or any column named `email`, `phone`, `ip_address`, `device_id`. The analytics schema exposes only pseudonymous `analytics_actor_key` values, salted per environment         |
| No writes of any kind                 | `ANALYST` holds no permission whose action is a write, other than the ➖ proposal path on `analytics:event-schema:write` which produces a pull request, not a live change                                                                                                       |
| No user-facing surface                | `ANALYST` cannot read a profile, a post, a comment, a message, a report, a case, or an appeal. If an analyst needs an example, they ask T&S, and that request goes through a case                                                                                               |
| No export beyond 1 000 aggregate rows | `RowCap(1000)` plus an audit event per export                                                                                                                                                                                                                                   |
| Query auditing                        | Every ad-hoc query text, its parameters, its row count, and its runtime are recorded                                                                                                                                                                                            |

Enforcement: `AnalystAggregateOnlyTest` asserts the permission set contains only
`analytics:*:aggregate`, `analytics:dashboard:read`, `flags:read`, `config:read`,
`admin:permission:read`, `audit:log:read:own-actions`, and `security:incident:declare`.

### 5.3 `SUPER_ADMIN` is break-glass with a two-person rule

| Rule                                        | Mechanism                                                                                                                                                                                           |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Normally disabled                           | `SUPER_ADMIN` accounts sit in state `DISABLED`. A login attempt against a disabled break-glass account is a security alert                                                                          |
| Activation requires two people              | `admin:break-glass:activate` requires a second approver holding `ADMIN` or `SUPER_ADMIN` who is **not** the requester (`IsNotRequester`), plus a written reason and an incident or change reference |
| Time-boxed                                  | 60 minutes absolute. No idle extension, no refresh token. Re-activation needs a fresh approval                                                                                                      |
| Justification on every action               | Canonical §5. Any request without a non-empty `X-Nexora-Justification` header (≥ 20 characters) is rejected with `JUSTIFICATION_REQUIRED`                                                           |
| Everything audited to a second destination  | Audit events from a break-glass session are additionally streamed in real time to a separate AWS account's log sink and page the Security on-call at session start                                  |
| Cannot read private messages                | `moderation:message:read:case` is ❌ for `SUPER_ADMIN`. Break-glass restores platform function; it is not an investigation tool                                                                     |
| Cannot delete or alter audit records        | The permissions do not exist, and the database grants forbid it                                                                                                                                     |
| Cannot silently grant itself product access | Role grants performed in a break-glass session require the same `TwoPersonApproval` and are reviewed within 24 hours by `ADMIN` and Security                                                        |
| Post-use review mandatory                   | Every break-glass session produces a review ticket, closed only after Security and the requesting lead sign off. An unreviewed session older than 5 business days blocks further activations        |
| Hardware-backed MFA                         | WebAuthn only. TOTP is not accepted for `SUPER_ADMIN`                                                                                                                                               |

Enforcement: `BreakGlassSessionTest` (activation requires distinct approver, session expires at
60 minutes, justification enforced, audit dual-write occurs) and `SuperAdminCannotReadMessagesTest`.

### 5.4 Separation of duties (additional invariants)

| Invariant                                                | Rationale                                                                                                                                                               | Test                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `ADMIN` holds no `moderation:decision:*` permission      | The role that manages staff and roles must not also be able to enforce policy against users, or a single compromised account can both create a moderator and act as one | `AdminHasNoEnforcementPowerTest`     |
| The appeal reviewer is never the original decider        | Appeals are meaningless otherwise                                                                                                                                       | `NotOriginalDeciderGuardTest`        |
| The second approver is never the requester               | Two-person rules are meaningless otherwise                                                                                                                              | `TwoPersonApprovalDistinctActorTest` |
| A staff account cannot hold a product role               | Prevents staff powers leaking into personal activity and vice versa                                                                                                     | `StaffAccountHasNoProductRoleTest`   |
| Role grants cannot escalate beyond the granter's ceiling | `ADMIN` can grant up to `ADMIN`; only `SUPER_ADMIN` (in an activated session, with a second approver) can grant `SUPER_ADMIN`                                           | `GrantCeilingTest`                   |
| Nobody can grant a role to themselves                    | `IsNotSelf` on `admin:role:grant`                                                                                                                                       | `SelfGrantDeniedTest`                |
| Community authority never becomes platform authority     | `IsCommunityModerator` grants nothing outside that community's aggregate                                                                                                | `CommunityModeratorScopeTest`        |

---

<a id="abac-guards"></a>

## 6. ABAC guard catalogue

Guards live in `backend/platform/src/main/java/com/nexora/platform/security/guard/` (cross-cutting) and
in each module's `domain` package (module-specific). A guard implements:

```java
public interface Guard<T> {
    /** @return ALLOW, DENY_FORBIDDEN, or DENY_NOT_FOUND (privacy-shaped denial). */
    GuardDecision evaluate(Principal actor, T target, GuardContext ctx);
}
```

Rules for guards:

1. A guard is a **pure predicate over loaded state**. It never mutates and never emits events.
2. A guard resolves everything it needs from the database or from `GuardContext`. It never reads a
   request body field.
3. A guard returns `DENY_NOT_FOUND` when the mere existence of the target is private. The
   `ProblemMapper` turns that into `404` with the resource's not-found code (canonical §7).
4. Guards compose with **AND**. `@RequiresGuard({A.class, B.class})` requires both.
5. Guard order matters for correctness of the _reason_, not of the outcome. Block guards run first
   (see `PRIVACY_MODEL.md#visibility-algorithm`).

### 6.1 Identity and ownership guards

| Guard                  | Exact predicate                                                                         | Required by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IsSelf`               | `actor.userId.equals(targetUserId)`                                                     | Every `:own` and `:self` endpoint: `GET/PATCH /users/me`, `GET/PUT /users/me/privacy`, `GET /users/me/sessions`, `POST /users/me/export`, `DELETE /users/me`, `PUT /users/me/notification-preferences`, `POST /users/me/close-friends`, `GET /messaging/requests`, `GET /audit/me`, `PATCH /users/me/handle`, `GET /users/handles/{handle}/availability`, `GET/PUT /users/me/interests`, `GET /users/me/hashtags`, `PUT/DELETE /hashtags/{tag}/follow`, `GET /posts/scheduled`, `PATCH/DELETE /posts/{id}/schedule` and `POST /posts/{id}/publish-now` (author only; a non-author gets `404`) |
| `IsNotSelf`            | `!actor.userId.equals(targetUserId)`                                                    | `POST /users/{id}/block`, `POST /admin/roles/grant`, `POST /admin/roles/revoke`, `POST /reports` (cannot report yourself)                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `IsPostAuthor`         | `post != null && post.authorId.equals(actor.userId) && post.deletedAt == null`          | `PATCH /posts/{id}`, `DELETE /posts/{id}`, `PUT /posts/{id}/audience`, `POST /posts/{id}/pin`, `GET /posts/{id}/insights`, `DELETE /posts/{postId}/comments/{commentId}` (removing another's comment from your post), `POST /posts/{postId}/comments/{commentId}/pin`, `POST /posts/{postId}/comments/{commentId}/hide`, `GET/POST /posts/{id}/comment-approvals`                                                                                                                                                                                                                             |
| `IsCommentAuthor`      | `comment != null && comment.authorId.equals(actor.userId) && comment.deletedAt == null` | `PATCH /comments/{id}`, `DELETE /comments/{id}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `IsStoryAuthor`        | `story != null && story.authorId.equals(actor.userId)`                                  | `DELETE /stories/{id}`, `GET /stories/{id}/viewers`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `IsMessageSender`      | `message != null && message.senderId.equals(actor.userId)`                              | `DELETE /messaging/conversations/{cid}/messages/{mid}` (delete for everyone)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `IsMediaOwner`         | `media != null && media.ownerId.equals(actor.userId)`                                   | `PATCH /media/{id}/alt-text`, `DELETE /media/{id}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `IsReporter`           | `report != null && report.reporterId.equals(actor.userId)`                              | `GET /reports/me`, `GET /reports/{id}`, `POST /reports/{id}/withdraw`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `IsAppellant`          | `appeal != null && appeal.appellantId.equals(actor.userId)`                             | `GET /appeals/{id}` (own view)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `IsEnforcementSubject` | `decision != null && decision.subjectUserId.equals(actor.userId)`                       | `POST /appeals` — you may appeal only a decision made against you                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### 6.2 Container membership guards

| Guard                  | Exact predicate                                                                                                                                                              | Required by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IsConversationMember` | `EXISTS (SELECT 1 FROM messaging_participant p WHERE p.conversation_id = :cid AND p.user_id = :actorId AND p.left_at IS NULL)` → else `DENY_NOT_FOUND`                       | `GET /messaging/conversations/{cid}`, `GET /messaging/conversations/{cid}/messages`, `POST /messaging/conversations/{cid}/messages`, `POST /messaging/conversations/{cid}/read`, `POST /messaging/conversations/{cid}/typing`, `POST /messaging/conversations/{cid}/leave`, `POST /messaging/conversations/{cid}/mute`, `POST /messaging/conversations/{cid}/report`, WS subscription to `conversation:{cid}`, `POST /conversations/{cid}/messages/{mid}/forward` (source conversation, and each target), `GET /messages/search` (current participation, messages after `joined_at` only) |
| `IsConversationAdmin`  | `IsConversationMember AND p.role = 'ADMIN' AND conversation.type = 'GROUP'`                                                                                                  | `POST /messaging/conversations/{cid}/participants`, `DELETE /messaging/conversations/{cid}/participants/{uid}`, `PATCH /messaging/conversations/{cid}`                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `IsCommunityMember`    | `EXISTS (SELECT 1 FROM communities_membership m WHERE m.community_id = :cid AND m.user_id = :actorId AND m.status = 'ACTIVE')`                                               | `POST /communities/{cid}/posts`, `POST /communities/{cid}/invites`, `POST /communities/{cid}/leave`, WS subscription to `community:{cid}`                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `IsCommunityModerator` | `EXISTS (SELECT 1 FROM communities_membership m WHERE m.community_id = :cid AND m.user_id = :actorId AND m.status = 'ACTIVE' AND m.community_role IN ('MODERATOR','OWNER'))` | `POST /communities/{cid}/members/{uid}/approve`, `DELETE /communities/{cid}/members/{uid}`, `POST /communities/{cid}/bans`, `DELETE /communities/{cid}/bans/{uid}`, `DELETE /communities/{cid}/posts/{pid}`, `POST /communities/{cid}/posts/{pid}/pin`, `PUT /communities/{cid}/rules`, `GET /communities/{cid}/reports`                                                                                                                                                                                                                                                                  |
| `IsCommunityOwner`     | `... AND m.community_role = 'OWNER'`                                                                                                                                         | `PATCH /communities/{cid}`, `DELETE /communities/{cid}`, `POST /communities/{cid}/transfer`, `PUT /communities/{cid}/members/{uid}/role`                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `IsPageAdmin`          | `EXISTS (SELECT 1 FROM pages_role r WHERE r.page_id = :pid AND r.user_id = :actorId AND r.role = 'ADMIN')`                                                                   | `PATCH /pages/{pid}`, `DELETE /pages/{pid}`, `PUT /pages/{pid}/roles`, `POST /pages/{pid}/verification-request`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `IsPageEditor`         | `... AND r.role IN ('ADMIN','EDITOR')`                                                                                                                                       | `POST /pages/{pid}/posts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `IsPageAnalystOrAbove` | `... AND r.role IN ('ADMIN','EDITOR','ANALYST')`                                                                                                                             | `GET /pages/{pid}/insights`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `IsEventHost`          | `event.hostId = :actorId OR EXISTS (SELECT 1 FROM events_cohost c WHERE c.event_id = :eid AND c.user_id = :actorId)`                                                         | `PATCH /events/{eid}`, `POST /events/{eid}/cancel`, `POST /events/{eid}/cohosts`, `POST /events/{eid}/invites`, `GET /events/{eid}/attendees`                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### 6.3 Relationship, audience, and privacy guards

| Guard                               | Exact predicate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Required by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NotBlockedBy`                      | `NOT EXISTS (SELECT 1 FROM socialgraph_block b WHERE (b.blocker_id = :targetOwnerId AND b.blocked_id = :actorId) OR (b.blocker_id = :actorId AND b.blocked_id = :targetOwnerId))` — **bidirectional** (canonical §6) → `DENY_NOT_FOUND`                                                                                                                                                                                                                                                           | Every cross-user read and write: `GET /users/{handle}`, `GET /users/{id}/followers`, `GET /users/{id}/following`, `GET /posts/{id}`, `GET /posts/{id}/comments`, `POST /posts/{id}/reactions`, `POST /posts/{id}/comments`, `POST /posts/{id}/share`, `POST /users/{id}/follow`, `POST /users/{id}/friend-requests`, `POST /messaging/conversations`, `GET /stories/{id}`, `GET /events/{id}`, `GET /media/{id}/url`, search result filtering, feed hydration, recommendation candidate filtering, `GET /posts/by/{id}/media`, `GET /posts/tagged/{id}` (also between the tagged account and each author), `GET /feed/discover`, `POST /conversations/{cid}/messages/{mid}/forward` (per target), `GET /messages/search` (blocked senders dropped)                                       |
| `NotBlockedByAnyParticipant`        | `∀ p ∈ participants(conversation) \ {actor} : NotBlockedBy(actor, p)`                                                                                                                                                                                                                                                                                                                                                                                                                             | `POST /messaging/conversations/{cid}/messages` — a block by any participant of a group conversation stops the sender's messages to that conversation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `AudiencePermits`                   | Delegates to `PrivacyDecisionService.canView(viewer, content)`. Evaluates `content.audience`: `PUBLIC` → true; `FOLLOWERS` → `isFollower(viewer, author)`; `FRIENDS` → `isFriend(viewer, author)`; `CLOSE_FRIENDS` → `isCloseFriend(viewer, author)`; `PRIVATE` → `viewer == author`; `CUSTOM` → `EXISTS (SELECT 1 FROM posts_custom_audience_member WHERE post_id = :pid AND user_id = :viewerId)`. Author always passes. Anonymous viewer passes only for `PUBLIC`. `DENY_NOT_FOUND` on failure | `GET /posts/{id}`, `GET /posts/{id}/comments`, `POST /posts/{id}/reactions`, `POST /posts/{id}/comments`, `POST /posts/{id}/share`, `POST /posts/{id}/bookmarks`, `GET /stories/{id}`, `GET /shortvideo/{id}`, `GET /media/{id}/url`, feed hydration, search result filtering, notification rendering, `GET /posts/by/{id}/media`, `GET /posts/tagged/{id}`, `GET /feed/communities`, `GET /feed/discover` (PUBLIC only, labelled and reach-limited excluded)                                                                                                                                                                                                                                                                                                                            |
| `PrivacySettingPermits(settingKey)` | Loads `privacy_settings[settingKey]` for the target user and evaluates the enum: `EVERYONE` → true; `FOLLOWERS` → `isFollower(actor, target)`; `FRIENDS` → `isFriend(actor, target)`; `FRIENDS_OF_FRIENDS` → `isFriend(actor,target) OR ∃ m : isFriend(actor,m) AND isFriend(m,target)`; `CLOSE_FRIENDS` → `isCloseFriend(actor, target)`; `NO_ONE` → false. Target always passes for their own data                                                                                              | Per setting: `profile.visibility` on `GET /users/{handle}`; `posts.default_audience` at post creation; `friends_list.visibility` on `GET /users/{id}/friends`; `following_list.visibility` on `GET /users/{id}/following`; `follow.who_can_follow` on `POST /users/{id}/follow`; `friend.who_can_send_request` on `POST /users/{id}/friend-requests`; `messages.who_can_message` on `POST /messaging/conversations`; `tags.who_can_tag` on tag creation; `mentions.who_can_mention` on post/comment create; `comments.who_can_comment` on `POST /posts/{id}/comments`; `email_discoverability` / `phone_discoverability` on `POST /identity/contacts/discover`; `online_status.visibility` on WS `presence:{uid}`; `read_receipts.enabled` on `POST /messaging/conversations/{cid}/read` |
| `SafetyLabelPermits`                | `label == null` → true; `label.type == 'SENSITIVE'` → true but the client must render the interstitial; `label.type == 'AGE_RESTRICTED'` → `viewer.ageBand != MINOR`; `label.type == 'REMOVED'` → only author and case-bound staff; `label.type == 'GEO_BLOCKED'` → `viewer.region ∉ label.blockedRegions`                                                                                                                                                                                        | `GET /posts/{id}`, `GET /shortvideo/{id}`, feed hydration, search                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `AccountStateVisible`               | `target.state == 'ACTIVE'` → true; `'DEACTIVATED'`, `'SUSPENDED'`, `'BANNED'`, `'DELETION_PENDING'`, `'DELETED'` → `DENY_NOT_FOUND` for everyone except the account itself and case-bound staff                                                                                                                                                                                                                                                                                                   | `GET /users/{handle}`, search, recommendations, mention resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `AuthorAccountStateVisible`         | `AccountStateVisible(post.authorId)`                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `GET /posts/{id}`, feed hydration, comment lists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `CommunityVisibilityPermits`        | `PUBLIC` → true; `RESTRICTED` → metadata visible, content requires `IsCommunityMember`; `PRIVATE` → `IsCommunityMember` else `DENY_NOT_FOUND`                                                                                                                                                                                                                                                                                                                                                     | `GET /communities/{cid}`, `GET /communities/{cid}/posts`, community search                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `NotBannedFromCommunity`            | `NOT EXISTS (SELECT 1 FROM communities_ban b WHERE b.community_id = :cid AND b.user_id = :actorId AND (b.expires_at IS NULL OR b.expires_at > now()))`                                                                                                                                                                                                                                                                                                                                            | `POST /communities/{cid}/join`, `POST /communities/{cid}/posts`, `GET /communities/{cid}` for `PRIVATE` communities                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `MediaVisibilityPermits`            | Resolves the media's _owning content_ (post, story, message, profile asset) and delegates: post/story → `AudiencePermits`; message attachment → `IsConversationMember`; avatar/banner → `PrivacySettingPermits(profile.visibility)`; unattached upload → `IsMediaOwner`                                                                                                                                                                                                                           | `GET /media/{id}/url`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `EventVisibilityPermits`            | `PUBLIC` → true; `FOLLOWERS`/`FRIENDS`/`CLOSE_FRIENDS` → same relationship test as `AudiencePermits`; `COMMUNITY` → `IsCommunityMember(event.communityId)`; `PRIVATE` → invited or host                                                                                                                                                                                                                                                                                                           | `GET /events/{eid}`, `POST /events/{eid}/rsvp`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `PageVisibilityPermits`             | `page.state == 'PUBLISHED'` → true; `'DRAFT'`/`'UNPUBLISHED'` → `IsPageAdmin`                                                                                                                                                                                                                                                                                                                                                                                                                     | `GET /pages/{pid}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `CommentNotHiddenFromViewer`        | `comment.hiddenAt == null OR viewer == comment.authorId OR viewer == post.authorId`                                                                                                                                                                                                                                                                                                                                                                                                               | `GET /posts/{id}/comments`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `AudienceAllowsReshare`             | `post.audience == 'PUBLIC' AND post.allowReshare == true`                                                                                                                                                                                                                                                                                                                                                                                                                                         | `POST /posts/{id}/share`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `CommunityAllowsMemberInvite`       | `community.memberInviteEnabled == true OR IsCommunityModerator`                                                                                                                                                                                                                                                                                                                                                                                                                                   | `POST /communities/{cid}/invites`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

### 6.4 Staff, case-binding, and approval guards

This is the set that keeps staff power honest. `moderation:message:read:case` is the strictest path
in the system and requires **all** of these to pass.

**As implemented** (`CaseMessageService`, `MODERATION_SYSTEM.md` §11.6): `GET /moderation/cases/{id}/messages`
carries `moderation:message:read:case`, `requiresJustification` and `stepUpMinutes = 15`, and the service enforces
`CaseVisibleToRole` (`CaseService.readable`), `CaseFromParticipantReport` (target `MESSAGE`/`CONVERSATION`,
`source_type = USER_REPORT`, a report on the case — the reporter's membership was checked when the report was
filed), `CaseAssignedToActor` (assignee and unexpired lock; status is not re-checked) and a narrower
`CaseEvidenceWindow`: the reported message plus a configured 0–10 neighbours (default 5), within 24 h before / 1 h
after it and never after the latest report. `AuditRequired` records the conversation, message id range, count and
window. `BlurByDefault` does not arise: attachments are not returned. The related case-work routes use existing
permissions: `GET /moderation/cases/{id}/notes` `moderation:case:read`, `POST …/notes` `moderation:case:comment`
(readable case, not `CaseAssignedToActor` — any case reader may annotate), and the queue peek's `country` filter
additionally needs `users:pii:read:case`.

| Guard                            | Exact predicate                                                                                                                                                                                                                                                                                          | Required by                                                                                                                                                                                                                                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `QueueAssignedToRole`            | `queue.allowedRoles ∋ any(actor.roles)` — queue routing config from `moderation_queue`                                                                                                                                                                                                                   | `GET /moderation/queues/{name}/next`, `GET /moderation/queues/{name}`                                                                                                                                                                                                                                                    |
| `CaseVisibleToRole`              | `case.minimumRole ≤ highestRole(actor)` and `case.category ∉ actor.wellbeingOptOuts`                                                                                                                                                                                                                     | `GET /moderation/cases/{id}`                                                                                                                                                                                                                                                                                             |
| `CaseUnassigned`                 | `case.assigneeId IS NULL OR case.lockExpiresAt < now()` — the claim is a conditional `UPDATE ... WHERE assignee_id IS NULL OR lock_expires_at < now()`; zero rows updated ⇒ `409 CASE_LOCKED`                                                                                                            | `POST /moderation/cases/{id}/claim`, `GET /moderation/queues/{name}/next`                                                                                                                                                                                                                                                |
| `CaseAssignedToActor`            | `case.assigneeId = actor.userId AND case.lockExpiresAt > now() AND case.status IN ('OPEN','IN_REVIEW')` else `403 CASE_NOT_ASSIGNED`                                                                                                                                                                     | Every case action: `POST /moderation/cases/{id}/notes`, `/escalate`, `/release`, `/decision`, and every `:case`-scoped read (`GET /moderation/cases/{id}/evidence`, `/messages`, `/media/{mid}`, `/subject/contact`)                                                                                                     |
| `CaseEvidenceWindow`             | For each evidence item `e`: `e.caseId = case.id AND e.capturedAt BETWEEN case.evidenceFrom AND case.evidenceTo`. Anything outside the window is not returned, and requesting it is a security event, not a 403                                                                                           | `GET /moderation/cases/{id}/messages`, `/evidence`, `/media/{mid}`, `users:pii:read:case`, `posts:post:read:case`                                                                                                                                                                                                        |
| `CaseFromParticipantReport`      | `case.sourceType = 'USER_REPORT' AND case.reportTargetType = 'CONVERSATION' AND case.reportedConversationId = :cid AND EXISTS (SELECT 1 FROM messaging_participant p WHERE p.conversation_id = :cid AND p.user_id = case.reporterId)` — the reporter must have been a participant of _that_ conversation | `GET /moderation/cases/{id}/messages` only. No other endpoint can satisfy it                                                                                                                                                                                                                                             |
| `NotOriginalDecider`             | `appeal.originalDecision.decidedByUserId != actor.userId AND actor.userId ∉ managersOf(appeal.originalDecision.decidedByUserId)`                                                                                                                                                                         | `POST /appeals/{id}/assign`, `POST /appeals/{id}/decision`, `POST /moderation/users/{uid}/unban`                                                                                                                                                                                                                         |
| `TwoPersonApproval`              | `EXISTS (SELECT 1 FROM security_approval a WHERE a.request_id = :requestId AND a.approver_id != :actorId AND a.granted_at > now() - interval '30 minutes' AND a.scope = :actionScope)` else `409 APPROVAL_REQUIRED`                                                                                      | `security:mfa:reset:any`, `admin:user:account-recovery:execute`, `admin:role:grant` for `ADMIN`/`SUPER_ADMIN`, `admin:break-glass:activate`, `moderation:hash-list:manage`, `media:asset:purge:any`, `audit:log:export`, `moderation:bulk:execute` above 200 targets/24 h, `billing:refund:execute` (when billing ships) |
| `IsNotRequester`                 | `approval.approverId != approval.requesterId`                                                                                                                                                                                                                                                            | `POST /admin/approvals/{requestId}`                                                                                                                                                                                                                                                                                      |
| `JustificationProvided`          | `header('X-Nexora-Justification')` present, trimmed length ≥ 20, ≤ 500, and not equal to any of the actor's last 5 justifications verbatim (blocks copy-paste "investigating")                                                                                                                           | Every `J`-flagged permission in §3                                                                                                                                                                                                                                                                                       |
| `StepUpRecent(duration)`         | `now() - session.lastStepUpAt ≤ duration` (default 15 minutes) else `403 STEP_UP_REQUIRED`                                                                                                                                                                                                               | All `SU`-flagged permissions in §3: own credential changes, all `:case` PII reads, role grants/revocations, kill switches, config writes, secret rotation, MFA reset, account recovery                                                                                                                                   |
| `MfaSatisfied`                   | `session.amr ∋ ('otp' OR 'webauthn')`; for `TSA`/`ADM`/`SA`, `session.amr ∋ 'webauthn'` specifically                                                                                                                                                                                                     | Every staff endpoint. Enforced once in the filter chain rather than per endpoint                                                                                                                                                                                                                                         |
| `AuditRequired`                  | Not a gate — a post-condition. The interceptor asserts that a `security_audit_event` was written before the response is committed; if not, the transaction rolls back and the response is `500 AUDIT_WRITE_FAILED`                                                                                       | Every `A`-flagged permission in §3                                                                                                                                                                                                                                                                                       |
| `ActionWithinRoleCeiling`        | `requestedAction.severityRank ≤ roleCeiling(actor)` where `roleCeiling(MODERATOR) = CONTENT_REMOVAL                                                                                                                                                                                                      | WARNING                                                                                                                                                                                                                                                                                                                  | FEATURE_RESTRICTION`, `roleCeiling(SENIOR_MODERATOR) = SUSPENSION | PERMANENT_BAN`, `roleCeiling(TRUST_SAFETY_ADMIN) = all`                                           | `POST /moderation/cases/{id}/decision` |
| `AllTargetsInSameCluster`        | `∀ t ∈ targets : t.registrationClusterId = targets[0].registrationClusterId` and `                                                                                                                                                                                                                       | targets                                                                                                                                                                                                                                                                                                                  | ≤ 50`                                                             | `POST /moderation/bulk`                                                                           |
| `AggregateOnly(minBucket)`       | Every returned group's distinct-actor count `≥ minBucket` (25); otherwise `422 AGGREGATE_MINIMUM_NOT_MET`. Suppression is refusal, not silent masking, so an analyst cannot differencing-attack across queries                                                                                           | All `analytics:*:aggregate`                                                                                                                                                                                                                                                                                              |
| `NoJoinToIdentity`               | The parsed query references no table matching `^(identity                                                                                                                                                                                                                                                | auth                                                                                                                                                                                                                                                                                                                     | messaging                                                         | moderation)\_` and no column in {`email`,`phone`,`ip_address`,`device_id`,`password_hash`,`body`} | `POST /analytics/queries`              |
| `RowCap(n)`                      | `resultRows ≤ n` (1 000) else `422 ROW_CAP_EXCEEDED`                                                                                                                                                                                                                                                     | `analytics:export:aggregate`, `admin:user:search` (capped at 50 results/page, no export)                                                                                                                                                                                                                                 |
| `PublicProjectionOnly`           | The response mapper used is the `*PublicResponse` record; asserted by type, not by field filtering                                                                                                                                                                                                       | `SERVICE_ACCOUNT` reads, unauthenticated reads, SSR of indexable pages                                                                                                                                                                                                                                                   |
| `BlurByDefault`                  | Response carries `renderHint = BLUR`; the reveal action is a separate audited request                                                                                                                                                                                                                    | `media:asset:read:case`, case evidence thumbnails                                                                                                                                                                                                                                                                        |
| `NotSensitiveAccountWithoutPage` | `target ∉ sensitive_account` OR a page was raised to Security for this access. Never blocks the read; guarantees the alert fired                                                                                                                                                                         | `users:profile:read:any`, `admin:user:read` on watchlisted accounts                                                                                                                                                                                                                                                      |
| `EvidenceAttached`               | `request.evidenceRefs` non-empty and each ref resolves to a stored, immutable artefact                                                                                                                                                                                                                   | `admin:user:dob:correct`, `admin:user:handle:release`                                                                                                                                                                                                                                                                    |
| `RequestVerified`                | `dataRequest.identityVerifiedAt != null AND dataRequest.verifiedBy != actor.userId`                                                                                                                                                                                                                      | `admin:data-request:execute`                                                                                                                                                                                                                                                                                             |
| `LegalApprovalAttached`          | `request.legalApprovalId` resolves to an active approval record signed by counsel                                                                                                                                                                                                                        | `admin:legal-hold:write`                                                                                                                                                                                                                                                                                                 |
| `LegalNotified`                  | Referral cannot be committed until the Legal notification event is persisted in the same transaction                                                                                                                                                                                                     | `moderation:law-enforcement:refer`                                                                                                                                                                                                                                                                                       |
| `IncidentReferenceAttached`      | `request.incidentId` resolves to an open incident                                                                                                                                                                                                                                                        | `security:session:read:any` without a case                                                                                                                                                                                                                                                                               |
| `TargetRoleWithinGrantCeiling`   | `rank(targetRole) ≤ rank(highestRole(actor))`, and `targetRole == SUPER_ADMIN` requires the actor to be `SUPER_ADMIN` in an activated break-glass session                                                                                                                                                | `admin:role:grant`                                                                                                                                                                                                                                                                                                       |
| `TargetNotCommunityOwner`        | `target.communityRole != 'OWNER'`                                                                                                                                                                                                                                                                        | community member removal and ban                                                                                                                                                                                                                                                                                         |
| `TargetIsCommunityModerator`     | `target.communityRole == 'MODERATOR'`                                                                                                                                                                                                                                                                    | `POST /communities/{cid}/transfer`                                                                                                                                                                                                                                                                                       |
| `NotEnforcementAction`           | The requested state transition is not one of `SUSPENDED`, `BANNED`, or `RESTRICTED` — administrative state changes may never be used to enforce policy, keeping enforcement inside the audited moderation path                                                                                           | `admin:user:state:write`                                                                                                                                                                                                                                                                                                 |
| `WithinSafetyBounds`             | New limiter value `≤ 10 × documentedBaseline` and `> 0`                                                                                                                                                                                                                                                  | `config:ratelimit:write`                                                                                                                                                                                                                                                                                                 |
| `Expires(duration)`              | The write must carry an `expiresAt ≤ now() + duration`; open-ended entries are rejected                                                                                                                                                                                                                  | `security:blocklist:write` (30 d), `security:trust-level:override` (90 d)                                                                                                                                                                                                                                                |
| `NoBulkExport`                   | The endpoint has no CSV/NDJSON representation and rejects `Accept` values requesting one                                                                                                                                                                                                                 | `admin:user:search`                                                                                                                                                                                                                                                                                                      |
| `CaseNotDecided`                 | `case.status NOT IN ('DECIDED','CLOSED')`                                                                                                                                                                                                                                                                | `POST /reports/{id}/withdraw`                                                                                                                                                                                                                                                                                            |
| `CommunityScopedReportsOnly`     | Every returned report has `report.communityId = :cid` and its subject content lives in that community                                                                                                                                                                                                    | `GET /communities/{cid}/reports`                                                                                                                                                                                                                                                                                         |
| `ReviewRateWithinBudget`         | Decisions by this actor in the last 60 minutes `< reviewRateCeiling(category)` (see `MODERATION_SYSTEM.md#wellbeing`)                                                                                                                                                                                    | `POST /moderation/cases/{id}/claim`                                                                                                                                                                                                                                                                                      |

### 6.5 Client, state, and rate guards

| Guard                         | Exact predicate                                                                                                                                                                                                                                                                                   | Required by                                                                                                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `AppVersionSupported`         | `semver(header('X-Nexora-App-Version')) ≥ minimumSupported(header('X-Nexora-Platform'))` from `featureflags` config; else `426 APP_VERSION_UNSUPPORTED` with an upgrade URL. Absent header on a mobile platform is treated as unsupported; `web`/`admin` are exempt because they are served by us | Applied globally in the filter chain to all `/api/v1/**` except `GET /api/v1/health`, `GET /api/v1/meta/minimum-versions`, and `POST /api/v1/auth/session` (so a stale client can still authenticate enough to be told to upgrade) |
| `AccountActive`               | `actor.state == 'ACTIVE'`                                                                                                                                                                                                                                                                         | Every write endpoint                                                                                                                                                                                                               |
| `AccountNotBanned`            | `actor.state NOT IN ('BANNED','DELETED')`                                                                                                                                                                                                                                                         | `auth:session:create`                                                                                                                                                                                                              |
| `NotRestricted(capability)`   | `NOT EXISTS (SELECT 1 FROM moderation_restriction r WHERE r.user_id = :actorId AND r.capability = :capability AND (r.expires_at IS NULL OR r.expires_at > now()))`; else `403 ACCOUNT_RESTRICTED` with the expiry in `details`                                                                    | `POST` (capability `POST`), comment create (`COMMENT`), message send (`MESSAGE`), follow (`FOLLOW`), community create (`COMMUNITY_CREATE`), live/story create (`STORY`)                                                            |
| `TrustLevelAtLeast(level)`    | `trustLevel(actor) ≥ level` (see `THREAT_MODEL.md` §7.1)                                                                                                                                                                                                                                          | `communities:community:create` (T1), `events:event:create` (T1), first outbound link in a post (T1), DM to a non-friend (T1)                                                                                                       |
| `RoleAtLeast(role)`           | `actor.roles ∋ role` (product roles only; not a hierarchy shortcut for staff roles)                                                                                                                                                                                                               | `posts:schedule:write:own` (CREATOR), `media:limits:elevated` (CREATOR), `pages:page:create` (CREATOR or BUSINESS), `billing:payout:read:own` (CREATOR)                                                                            |
| `WithinEditWindow(d)`         | `now() - target.createdAt ≤ d` (posts 24 h, comments 15 min)                                                                                                                                                                                                                                      | `PATCH /posts/{id}`, `PATCH /comments/{id}`                                                                                                                                                                                        |
| `WithinDeleteWindow(d)`       | `now() - message.createdAt ≤ 1 h`                                                                                                                                                                                                                                                                 | delete-for-everyone on a message                                                                                                                                                                                                   |
| `StoryNotExpired`             | `story.expiresAt > now()`                                                                                                                                                                                                                                                                         | `GET /stories/{id}`                                                                                                                                                                                                                |
| `MediaReady`                  | `media.status == 'READY'`                                                                                                                                                                                                                                                                         | attaching media to a post/short video                                                                                                                                                                                              |
| `DeclaredTypeAllowed`         | `declaredContentType ∈ allowlist(surface)` — avatars {jpeg, png, webp}, post images {jpeg, png, webp, heic}, video {mp4, mov, webm}; SVG and all archive types rejected                                                                                                                           | `POST /media/upload-tickets`                                                                                                                                                                                                       |
| `LinkPolicyPermits`           | First-contact message or `T0` post: every extracted URL's domain reputation `≥ threshold` and not on the blocklist                                                                                                                                                                                | `POST /messaging/conversations/{cid}/messages`, `POST /posts`                                                                                                                                                                      |
| `*RateWithinBudget`           | `TokenBucketLimiter.tryConsume(key, cost)` where the key composes `{scope, actorId                                                                                                                                                                                                                | ip                                                                                                                                                                                                                                 | deviceId, route}`and the budget comes from`THREAT_MODEL.md`§9.3 and §7. Family members:`PostRateWithinBudget`, `CommentRateWithinBudget`, `ReactionRateWithinBudget`, `MessageRateWithinBudget`, `NewConversationRateWithinBudget`, `FollowRateWithinBudget`, `FriendRequestRateWithinBudget`, `UploadRateWithinBudget`, `InviteRateWithinBudget`, `ReportRateWithinBudget`, `DiscoveryRateWithinBudget`, `StoryRateWithinBudget`, `CommunityCreateRateWithinBudget`, `ExportRateLimit` | The endpoints listed in §3 |
| `CoolingPeriod(d)`            | `now() - lastSensitiveChangeAt ≥ d` (24 h for contact change, 48 h for MFA removal)                                                                                                                                                                                                               | `users:contact:change:own`, `auth:mfa:remove:own`                                                                                                                                                                                  |
| `RemainingFactorPresent`      | After removal, `count(activeFactors) ≥ 1` for users and `≥ 1` strong factor for staff                                                                                                                                                                                                             | `auth:mfa:remove:own`                                                                                                                                                                                                              |
| `RemainingLoginMethodPresent` | After unlinking, at least one of {password, passkey, linked provider} remains                                                                                                                                                                                                                     | `auth:oauth:link:own` (unlink)                                                                                                                                                                                                     |
| `DualChannelNotify`           | The change cannot commit unless a notification to both the old and the new contact is enqueued in the same transaction                                                                                                                                                                            | `users:contact:change:own`                                                                                                                                                                                                         |
| `RefreshTokenValid`           | Token hash found, not used, not revoked, family not revoked, `expiresAt > now()`; a used token outside the 10 s leeway revokes the family                                                                                                                                                         | `POST /auth/token/refresh`                                                                                                                                                                                                         |
| `DeviceBindingMatches`        | `sha256(header('X-Nexora-Device-Id')) == refreshToken.deviceHash`; mismatch revokes the family and emits a security event                                                                                                                                                                         | `POST /auth/token/refresh`                                                                                                                                                                                                         |
| `ResetTokenValid`             | `sha256(token)` found, single-use flag unset, `expiresAt > now()`, no credential change since issue                                                                                                                                                                                               | `POST /auth/password-reset/complete`                                                                                                                                                                                               |
| `HasVerifiedContactOfType`    | The actor has a verified contact of the same type as the hashes being submitted                                                                                                                                                                                                                   | `POST /identity/contacts/discover`                                                                                                                                                                                                 |
| `AppealWindowOpen(d)`         | `now() - decision.decidedAt ≤ 30 days`                                                                                                                                                                                                                                                            | `POST /appeals`                                                                                                                                                                                                                    |
| `NoExistingAppeal`            | No prior appeal on this decision, unless `appeals:appeal:reopen` was used                                                                                                                                                                                                                         | `POST /appeals`                                                                                                                                                                                                                    |
| `DecisionIsAppealable`        | `decision.action.appealable == true` (see the enforcement ladder in `MODERATION_SYSTEM.md`)                                                                                                                                                                                                       | `POST /appeals`                                                                                                                                                                                                                    |
| `IsServiceAccount`            | `actor.roles == {SERVICE_ACCOUNT}` and the credential is mTLS or a registered signed JWT                                                                                                                                                                                                          | `auth:token:introspect`                                                                                                                                                                                                            |

### 6.6 Guard test requirements

| Requirement                                                                           | Test                                                                                                                                                          |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every guard has a truth-table test covering allow, deny-forbidden, and deny-not-found | `backend/api/src/test/java/com/nexora/platform/security/guard/<Guard>Test.java`                                                                               |
| Every endpoint's declared guards match this document                                  | `GuardDeclarationMatchesDocsTest` parses `RBAC_MATRIX.md` §6 tables and compares against the annotations discovered by reflection; a mismatch fails the build |
| The audience matrix is exhaustive over the enum                                       | `PostVisibilityAuthorizationTest` enumerates `Audience.values()` and fails on an unhandled value                                                              |
| The privacy-setting matrix is exhaustive over the enum                                | `PrivacyDecisionServiceMatrixTest` enumerates `PrivacySetting.values()`                                                                                       |
| No endpoint lacks an authorization declaration                                        | `EndpointAuthorizationCoverageTest`                                                                                                                           |
| Guards never mutate                                                                   | `GuardPurityArchTest` — guard classes may not depend on any `*Repository` `save`/`delete` method or on `DomainEventPublisher`                                 |

---

## 7. Privileged-action audit requirements

Every row here **must** produce a `security_audit_event`. The `AuditRequired` post-condition
(§6.4) enforces this at runtime; `AuditCoverageForPrivilegedReadsTest` enforces it at build time.

Common event fields (full schema in `MODERATION_SYSTEM.md#audit-log`):
`eventId` (UUIDv7), `occurredAt`, `actorId`, `actorRoles`, `sessionId`, `requestId`,
`action` (the permission string), `targetType`, `targetId`, `outcome` (`ALLOWED`/`DENIED`),
`justification`, `caseId`, `fieldsAccessed`, `beforeState`, `afterState`, `sourceIp`, `userAgent`,
`prevHash`, `rowHash`.

| Action                                        | Retention | Justification                                                                   | Second approver               | Extra fields captured                                                    | Alert                                                                           |
| --------------------------------------------- | --------- | ------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `users:profile:read:any`                      | 3 years   | Required                                                                        | No                            | `fieldsAccessed`, `caseId`                                               | Page if target is a `sensitive_account`; daily review if no `caseId`            |
| `users:pii:read:case`                         | 3 years   | Required                                                                        | No                            | Exact fields (`email`, `phone`, `ip`), `caseId`, evidence window         | Weekly report; anomaly job on volume                                            |
| `admin:user:contact:read:case`                | 3 years   | Required                                                                        | No                            | Same as above                                                            | Same                                                                            |
| `moderation:message:read:case`                | 3 years   | Required                                                                        | No                            | `conversationId`, `messageIdRange`, `evidenceFrom/To`, `messageCount`    | Page if the range exceeds the reported window; monthly sample audit by T&S lead |
| `media:asset:read:case` + reveal              | 3 years   | Required                                                                        | No                            | `mediaId`, `revealed` boolean                                            | Reveal counts feed the wellbeing dashboard                                      |
| `moderation:decision:create`                  | 5 years   | Optional                                                                        | No                            | `caseId`, `category`, `action`, `contentIds`, `policyVersion`            | —                                                                               |
| `moderation:decision:create:severe`           | 5 years   | Required                                                                        | No                            | Plus `durationSeconds`, `strikeDelta`, `subjectFollowerCount`            | Page for accounts > 100 k followers                                             |
| `moderation:user:ban`                         | 5 years   | Required                                                                        | Yes if > 100 k followers      | Plus `priorStrikes`, `banScope`                                          | Daily digest to T&S lead                                                        |
| `moderation:user:unban`                       | 5 years   | Required                                                                        | No (but `NotOriginalDecider`) | Plus `originalDecisionId`, `reason`                                      | Reversal-rate metric                                                            |
| `moderation:strike:adjust`                    | 5 years   | Required                                                                        | No                            | `strikeId`, `delta`, `reason`                                            | Weekly review of manual adjustments                                             |
| `moderation:bulk:execute`                     | 5 years   | Required                                                                        | Yes above 200/24 h            | `targetCount`, `clusterId`, full target id list                          | Page above 200 targets                                                          |
| `moderation:policy:write`                     | 7 years   | Required                                                                        | No                            | Full diff, `policyVersion`                                               | Announce to all reviewers                                                       |
| `moderation:hash-list:manage`                 | 7 years   | Required                                                                        | Yes                           | `listName`, `hashCount`, `operation` (never the hashes' source material) | Page                                                                            |
| `moderation:law-enforcement:refer`            | 7 years   | Required                                                                        | No                            | `authority`, `caseId`, `legalNotificationId`                             | Page Legal + T&S lead                                                           |
| `appeals:appeal:decide` / `:severe`           | 5 years   | Required                                                                        | No                            | `originalDecisionId`, `outcome`, `strikeReversal`                        | Reversal rate per original decider                                              |
| `reports:reporter:identity:read:case`         | 3 years   | Required                                                                        | No                            | `reportId`, `reporterId`                                                 | Monthly sample audit                                                            |
| `admin:role:grant` / `:revoke`                | 7 years   | Required                                                                        | Yes for `ADMIN`/`SUPER_ADMIN` | `targetUserId`, `role`, `before`/`after` role set                        | Page Security on any staff-role grant                                           |
| `admin:staff:create` / `:disable`             | 7 years   | Required                                                                        | No                            | `staffUserId`, `roles`                                                   | Daily digest                                                                    |
| `admin:user:account-recovery:execute`         | 7 years   | Required                                                                        | Yes                           | `verificationMethod`, `evidenceRefs`                                     | Page Security                                                                   |
| `admin:user:dob:correct`                      | 7 years   | Required                                                                        | No                            | `before`/`after`, `evidenceRefs`, `ageBandChanged`                       | Page T&S if the band changes to minor                                           |
| `admin:legal-hold:write`                      | 7 years   | Required                                                                        | No                            | `scope`, `legalApprovalId`, `expiresAt`                                  | Notify Privacy                                                                  |
| `admin:data-request:execute`                  | 7 years   | Required                                                                        | No                            | `requestType`, `subjectUserId`, `verifiedBy`                             | Privacy dashboard                                                               |
| `admin:break-glass:activate`                  | 7 years   | Required                                                                        | Yes                           | `approverId`, `incidentRef`, `expiresAt`                                 | Immediate page to Security + exec on-call                                       |
| Any action inside a break-glass session       | 7 years   | Required                                                                        | —                             | Plus `breakGlassSessionId`                                               | Real-time stream to the separate log account                                    |
| `security:mfa:reset:any`                      | 7 years   | Required                                                                        | Yes                           | `verificationMethod`, `factorsRemoved`                                   | Page Security                                                                   |
| `security:session:revoke:any`                 | 3 years   | Required                                                                        | No                            | `sessionCount`, `reason`                                                 | —                                                                               |
| `security:blocklist:write`                    | 2 years   | Required                                                                        | No                            | `signalType`, `value` (hashed for device ids), `expiresAt`               | —                                                                               |
| `security:trust-level:override`               | 2 years   | Required                                                                        | No                            | `before`/`after`, `expiresAt`                                            | Weekly review                                                                   |
| `security:secret:rotate`                      | 7 years   | Required                                                                        | No                            | `secretName` (never the value)                                           | Page Security                                                                   |
| `flags:killswitch:write`                      | 3 years   | Required                                                                        | No                            | `flag`, `before`/`after`, `incidentRef`                                  | Page Engineering on-call                                                        |
| `config:write`, `config:ratelimit:write`      | 3 years   | Required                                                                        | No                            | Full diff                                                                | Diff posted to the engineering channel                                          |
| `audit:log:read` / `:search`                  | 3 years   | Not required for `search`, required for targeted reads of another actor's trail | No                            | `queryFilter`, `resultCount`                                             | Reading the audit log is itself audited; recursive reads are rate-limited       |
| `audit:log:export`                            | 7 years   | Required                                                                        | Yes                           | `range`, `rowCount`, `destination`                                       | Page Security                                                                   |
| `analytics:query:run:aggregate`               | 1 year    | No                                                                              | No                            | Query text, parameters, row count, runtime                               | Differencing-attack detector on repeated near-identical queries                 |
| `analytics:export:aggregate`                  | 1 year    | No                                                                              | No                            | `rowCount`, `destination`                                                | —                                                                               |
| `media:asset:purge:any`                       | 7 years   | Required                                                                        | Yes                           | `mediaId`, `reason`, `legalRef`                                          | Page T&S lead                                                                   |
| `communities:community:quarantine:any`        | 5 years   | Required                                                                        | Yes                           | `communityId`, `reason`, `memberCount`                                   | Page T&S lead                                                                   |
| `pages:verification:decide:any`               | 5 years   | Required                                                                        | No                            | `pageId`, `outcome`, `evidenceRefs`                                      | —                                                                               |
| Failed authorization on a privileged endpoint | 1 year    | —                                                                               | —                             | `action`, `targetId`, `denialReason`                                     | Threshold alert: > 10 denials per staff actor per hour                          |

Audit events are written **in the same database transaction** as the action they describe. If the
audit write fails, the action rolls back. There is no "best effort" audit path.

---

<a id="access-review"></a>

## 8. Staff access review

| Activity                                                                                        | Cadence                                   | Owner                                                | Output                                                    | Deadline                                                                  |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------- |
| Full role-assignment review: every staff account, every role, confirmed by the person's manager | Quarterly (first week of Jan/Apr/Jul/Oct) | `ADMIN` + Security, with T&S lead for the T&S ladder | Per-account decision: keep / reduce / revoke              | Revocations executed within 5 business days                               |
| `SUPER_ADMIN` roster review                                                                     | Monthly                                   | Security + exec sponsor                              | Confirmed roster ≤ 3, all disabled, all WebAuthn enrolled | Same week                                                                 |
| Break-glass session review                                                                      | Per session, and a monthly roll-up        | Security                                             | Every session justified, scoped, and closed               | 5 business days per session; an unreviewed session blocks new activations |
| Case-free privileged read review ("who looked at whom without a case")                          | Weekly                                    | T&S lead + Security                                  | Explanation per read, or an insider-abuse investigation   | 5 business days                                                           |
| Sensitive-account access review                                                                 | Weekly                                    | Security                                             | Every access explained                                    | 5 business days                                                           |
| Service-account review: owner, permissions, last use, expiry                                    | Quarterly                                 | `ADMIN` + owning engineer                            | Unused > 60 days ⇒ disabled; expired ⇒ deleted            | Immediate on finding                                                      |
| Permission-catalogue drift review: does any role hold a permission not documented here          | Continuous (CI) + quarterly manual        | Cybersecurity Architect                              | `RoleDenyInvariantTest` green, doc updated                | Build-blocking                                                            |
| Community-moderator audit (accounts holding community authority over very large communities)    | Semi-annual                               | T&S                                                  | Confirmed by community owners                             | 10 business days                                                          |
| Wellbeing opt-out and review-rate compliance                                                    | Monthly                                   | T&S lead                                             | Reviewers within session limits, opt-outs honoured        | Immediate                                                                 |
| MFA posture: every staff account's enrolled factors vs the requirement for its role             | Monthly (automated report)                | Security                                             | Non-compliant accounts disabled until remediated          | 2 business days                                                           |

Review mechanics:

- The review is generated from `identity_user_role` joined to `security_audit_event` usage in the
  period, so a reviewer sees **"this person holds `moderation:user:suspend` and used it 0 times in
  90 days"**. Unused privileged permissions are the default candidates for removal.
- A role that a reviewer does not affirmatively confirm is **revoked**, not retained. Silence
  removes access.
- Reviews are recorded as audit events (`admin:role:revoke` for actions, plus a
  `security:access-review:complete` marker) so that a later investigation can see who confirmed what.

---

## 9. Offboarding checklist

Triggered by: resignation, termination, role change out of a staff function, contract end, or
extended leave over 30 days. Owner: People Ops raises it; `ADMIN` executes; Security verifies.

**T-minus (before the last working hour, for planned departures)**

- [ ] Confirm the departure date and time in writing, and whether it is a for-cause termination
      (for-cause ⇒ execute the immediate block below _before_ notification).
- [ ] Identify every role held (from the access-review report), every service account owned, and
      every open case assigned.
- [ ] Reassign open moderation cases and appeals to another reviewer; release all case locks.
- [ ] Transfer ownership of any service account, on-call rota slot, runbook, or dashboard.

**T-zero (within 15 minutes of the effective time — target, measured)**

- [ ] Disable the identity provider account (SSO) — this is the single highest-value step.
- [ ] `admin:staff:disable` on the Nexora staff account.
- [ ] `admin:role:revoke` for every role held, individually, so each revocation is separately audited.
- [ ] `security:session:revoke:any` on the staff account; confirm zero active sessions and zero
      valid refresh-token families.
- [ ] Revoke WebAuthn credentials and TOTP enrolment; invalidate recovery codes.
- [ ] Remove from every access group: AWS IAM/SSO, Kubernetes RBAC, GitHub org and teams,
      Terraform Cloud, observability tooling, on-call paging, admin app allowlist, VPN.
- [ ] Revoke personal access tokens, SSH keys, and any signed device certificates.
- [ ] Remove from the two-person approver pool and from any break-glass roster.
- [ ] If they held `SUPER_ADMIN`: rotate break-glass credentials and re-seal, and confirm the
      remaining roster is ≥ 2.
- [ ] If they held `security:secret:rotate` or any secret access: rotate every secret they could
      read (§8.3 of the threat model), not only those they demonstrably read.

**T-plus 24 hours**

- [ ] Verify zero authentication attempts from the disabled account; any attempt is a security event.
- [ ] Verify no orphaned service account, cron job, or automation is running under their identity.
- [ ] Collect and wipe company devices; confirm disk encryption and remote wipe status.
- [ ] Reassign document and dashboard ownership; remove from shared vaults.

**T-plus 7 days**

- [ ] Security review of the departing person's audit trail for the last 90 days
      (180 days for a for-cause termination, or any period Legal specifies): volume of privileged
      reads, targets accessed, exports performed, anomalies.
- [ ] Confirm all checklist items are closed; file the completed checklist as an audit artefact.
- [ ] For a for-cause termination or any anomaly found: open an incident under
      `THREAT_MODEL.md` §10 (SEV2 default for insider-abuse findings) and preserve evidence before
      any account deletion.

**Never done at offboarding**

- The staff account is **disabled, never deleted.** Deleting it would orphan the audit trail's
  actor reference. `security_audit_event` rows keep pointing at a permanently disabled identity.
- Audit records are never removed, redacted, or shortened as part of offboarding.

---

## 10. Change log

| Date       | Change                                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-08-27 | Initial baseline: 12 roles, ~150 permissions across 19 domains, full role × permission matrix, 90+ ABAC guards, audit requirements, quarterly access review, offboarding checklist |
