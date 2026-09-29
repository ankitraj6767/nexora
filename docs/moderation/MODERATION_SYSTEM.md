# Nexora — Moderation System

> Engineering and operational design for content moderation, enforcement, and appeals.
> Conforms to `docs/architecture/CANONICAL_DECISIONS.md` — role list (§5), permission format
> `<domain>:<action>[:<scope>]` (§5), error envelope (§7), and §10.2 (**no fake functionality**).

| Field               | Value                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Document owners     | Trust & Safety Architect (design) + Trust & Safety Lead (operations)                                              |
| Reviewers           | Cybersecurity Architect, Privacy Engineer, Backend Lead, Legal Counsel (policy wording only)                      |
| Status              | Active — baseline for Phase 1–6                                                                                   |
| Last reviewed       | 2026-08-27                                                                                                        |
| Review cadence      | Monthly for SLAs and queue configuration; quarterly for taxonomy and this document                                |
| Implementation root | `backend/api/src/main/java/com/nexora/moderation/`, `backend/workers/src/main/java/com/nexora/moderation/worker/` |

Related: `docs/security/RBAC_MATRIX.md`, `docs/security/PRIVACY_MODEL.md`,
`docs/security/THREAT_MODEL.md`.

---

## 1. Scope, principles, and an honest capability statement

### 1.1 What this system does

Takes signals about potentially violating content, accounts, conversations, and communities;
triages them; routes them to a human reviewer with the least data necessary; records a decision
against a versioned policy; enforces it proportionally; tells the affected person what happened and
why; and gives them a route to challenge it in front of someone who was not the original decider.

### 1.2 Principles

1. **A human decides every enforcement action against an account.** No account is warned,
   restricted, suspended, or banned by an automated classifier today.
2. **Least data per case.** A reviewer sees what the case type requires and nothing more. Private
   messages are the strictest example (§11).
3. **The decision cites the policy.** Every decision records `policyVersion` and the specific rule.
   "Violates our guidelines" without a rule reference is not a valid decision.
4. **Proportionality first.** The ladder starts at the lightest effective action. Removal is not the
   default for a first, low-severity mistake.
5. **Appeals are real.** Never reviewed by the original decider, with a defined window, defined
   outcomes, and full strike reversal on success.
6. **Reviewer wellbeing is a system property**, not an individual coping problem: blur by default,
   category opt-outs, session limits, and enforced review-rate ceilings.
7. **Everything is auditable and the audit log is append-only.** Including reads.
8. **We never claim capability we do not have.** See §1.3 and §10.

<a id="capability-statement"></a>

### 1.3 Capability statement — what is IMPLEMENTED NOW

Read this before writing any product copy, investor material, app-store answer, or transparency
report about Nexora's moderation.

| Capability                                                                                                                  | Status                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| User reporting across content, accounts, conversations, communities                                                         | **Implemented**                                                                                                                                   |
| Deterministic triage scoring (§4) from report metadata, reporter history, subject history, velocity, and account signals    | **Implemented**                                                                                                                                   |
| Queue routing, priority ordering, SLA tracking, exclusive assignment locks                                                  | **Implemented**                                                                                                                                   |
| Human review with a versioned policy taxonomy and a structured decision record                                              | **Implemented**                                                                                                                                   |
| Enforcement ladder with durations, notices, and reversal                                                                    | **Implemented**                                                                                                                                   |
| Strike model with decay                                                                                                     | **Implemented**                                                                                                                                   |
| Appeals with a different decider                                                                                            | **Implemented**                                                                                                                                   |
| Immutable audit log with hash chaining                                                                                      | **Implemented**                                                                                                                                   |
| Exact-hash matching against an internally-curated known-bad media list                                                      | **Implemented** (see §10.1 for the honest scope)                                                                                                  |
| Deterministic heuristics: duplicate/near-duplicate content, rate anomalies, registration clustering, link-domain blocklists | **Implemented**                                                                                                                                   |
| **Machine-learning text classifiers** (hate speech, harassment, spam scoring, sentiment)                                    | **NOT implemented.** None. Zero models in production                                                                                              |
| **Machine-learning image or video classifiers** (nudity, violence, weapons)                                                 | **NOT implemented**                                                                                                                               |
| **Perceptual/fuzzy hash matching (pHash, PDQ, MD5-fuzzy) against an external industry hash list**                           | **NOT implemented.** Perceptual hashes are _computed and stored_ (`THREAT_MODEL.md` §7.9) but no external list is integrated and no matching runs |
| **Automated enforcement against accounts**                                                                                  | **NOT implemented.** No automated path warns, restricts, suspends, or bans an account                                                             |
| **Proactive scanning of message content**                                                                                   | **NOT implemented**, and constrained by design (§11)                                                                                              |
| **Language coverage beyond reviewer staffing**                                                                              | Reviewers cover the languages we have hired for. There is no automated translation in the review tool today                                       |
| **Third-party industry hash-sharing programme participation**                                                               | **Not enrolled.** On the roadmap; enrolment is a legal and operational commitment, not a code change                                              |

Consequences we accept and state:

- Detection depends on users reporting and on deterministic heuristics. Violating content nobody
  reports and no heuristic catches stays up.
- Throughput is bounded by reviewer headcount. Queue SLAs in §2 are commitments about _our_
  staffing, and if staffing cannot meet them the SLA changes in this document — we do not quietly
  miss it.
- Any statement resembling "our AI detects harmful content" is false today. `scripts/verify.sh`
  includes a forbidden-phrase check over locale files and store metadata for
  "AI moderation", "AI-powered moderation", "automatically detects harmful", and
  "machine learning keeps you safe".

---

## 2. Policy taxonomy

`com.nexora.moderation.api.ReportReason`. Severity is 1 (lowest) to 5 (highest) and drives queue,
SLA, reviewer seniority, and the enforcement ceiling.

**SLA** is time from case creation to a **first human decision**, measured at p95.
**Auto-action** states what, if anything, may happen without a human — and per §1.3 that is only
ever a deterministic rule, never a classifier, and never an account-level penalty.
**Immediate escalation** means the case bypasses normal queue ordering and pages the on-call.

| #   | Reason (enum)                                                                                             | User-selectable                                             | Sev   | SLA (p95)          | Auto-action eligibility                                                                                                                                                                   | Immediate escalation                                                                                                  |
| --- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | `CHILD_SAFETY` — sexualisation of a minor, CSAM, grooming, minor-directed sexual solicitation             | Yes                                                         | **5** | **15 min**         | **Yes, content-only:** exact-hash match against the internal known-bad list auto-removes the media and locks the case for mandatory human confirmation. No account action without a human | **YES — always. Bypasses the queue, pages the T&S on-call within 60 s, notifies Legal**                               |
| 2   | `TERRORISM_OR_VIOLENT_EXTREMISM` — terrorist content, glorification, recruitment, extremist org promotion | Yes                                                         | **5** | **15 min**         | **Yes, content-only:** exact-hash match auto-removes pending human confirmation                                                                                                           | **YES — always. Bypasses the queue, pages the T&S on-call within 60 s, notifies Legal**                               |
| 3   | `NON_CONSENSUAL_INTIMATE_IMAGERY` — intimate images shared without consent, including threats to share    | Yes                                                         | 5     | 30 min             | Yes, content-only: exact-hash match auto-removes pending confirmation                                                                                                                     | Escalates to the `SEV_CRITICAL` queue; pages if the subject is a minor account                                        |
| 4   | `VIOLENT_THREAT` — credible threat of violence against a person or place                                  | Yes                                                         | 5     | 30 min             | No                                                                                                                                                                                        | Escalates to `SEV_CRITICAL`; pages when the threat names a time/place or targets a minor                              |
| 5   | `HUMAN_EXPLOITATION` — trafficking, forced labour, sale of a person                                       | Yes                                                         | 5     | 30 min             | No                                                                                                                                                                                        | Escalates to `SEV_CRITICAL`; Legal notified                                                                           |
| 6   | `SELF_HARM_OR_SUICIDE` — expression of intent, encouragement, or instruction                              | Yes                                                         | 5     | 30 min             | **Yes, supportive-only:** crisis-resource interstitial is shown to the reporter and, where the policy permits, to the author. No punitive auto-action, ever                               | Escalates to `SEV_CRITICAL`; pages when the language indicates imminent intent                                        |
| 7   | `UNDERAGE_USER` — account holder appears to be under 13                                                   | Yes                                                         | 5     | 2 h                | No                                                                                                                                                                                        | Routes to `MINOR_SAFETY`; `SENIOR_MODERATOR`+ only                                                                    |
| 8   | `HATE_SPEECH` — attacks or dehumanisation based on a protected characteristic                             | Yes                                                         | 4     | 2 h                | No                                                                                                                                                                                        | No, unless combined with a violent threat (then reclassified to #4)                                                   |
| 9   | `HARASSMENT_OR_BULLYING` — targeted abuse, repeated unwanted contact, sexual harassment                   | Yes                                                         | 4     | 2 h                | No                                                                                                                                                                                        | No, unless the subject is a minor account (then `MINOR_SAFETY`)                                                       |
| 10  | `GRAPHIC_VIOLENCE` — gratuitous gore, real-world death, mutilation                                        | Yes                                                         | 4     | 2 h                | Yes, content-only: exact-hash match applies a `SENSITIVE` interstitial pending review                                                                                                     | No                                                                                                                    |
| 11  | `SEXUAL_SOLICITATION` — commercial sexual services, explicit solicitation                                 | Yes                                                         | 4     | 4 h                | No                                                                                                                                                                                        | No, unless a minor is involved (then #1)                                                                              |
| 12  | `ADULT_SEXUAL_CONTENT` — pornographic content where not permitted                                         | Yes                                                         | 3     | 12 h               | Yes, content-only: exact-hash match applies an `AGE_RESTRICTED` label pending review                                                                                                      | No                                                                                                                    |
| 13  | `REGULATED_GOODS` — drugs, weapons, pharmaceuticals, gambling, wildlife                                   | Yes                                                         | 3     | 12 h               | No                                                                                                                                                                                        | No                                                                                                                    |
| 14  | `MALWARE_OR_PHISHING_LINK` — link to malware, phishing, or a credential-harvesting page                   | Yes                                                         | 4     | 2 h                | **Yes:** a domain on the blocklist is stripped from the content and blocked platform-wide for new posts. Human confirms and decides account action                                        | No                                                                                                                    |
| 15  | `SCAM_OR_FRAUD` — investment scams, fake giveaways, advance-fee fraud, counterfeit sales                  | Yes                                                         | 4     | 4 h                | Yes, content-only: blocklisted-domain stripping as #14                                                                                                                                    | No                                                                                                                    |
| 16  | `PRIVACY_VIOLATION` — doxxing, publishing private contact details, financial or medical information       | Yes                                                         | 4     | 4 h                | No                                                                                                                                                                                        | No                                                                                                                    |
| 17  | `IMPERSONATION` — pretending to be a person, brand, or organisation                                       | Yes                                                         | 3     | 12 h               | No                                                                                                                                                                                        | No, unless the target is a `sensitive_account` (then `SEV_CRITICAL`)                                                  |
| 18  | `ANIMAL_ABUSE` — depiction or promotion of animal cruelty                                                 | Yes                                                         | 3     | 12 h               | No                                                                                                                                                                                        | No                                                                                                                    |
| 19  | `EATING_DISORDER_PROMOTION` — pro-anorexia content, extreme-restriction encouragement                     | Yes                                                         | 3     | 12 h               | Supportive interstitial only                                                                                                                                                              | No                                                                                                                    |
| 20  | `MISINFORMATION_HARMFUL` — health, crisis, or safety misinformation with a concrete harm vector           | Yes                                                         | 3     | 12 h               | No                                                                                                                                                                                        | No                                                                                                                    |
| 21  | `CIVIC_INTEGRITY` — voter suppression, false process information, election manipulation                   | Yes                                                         | 3     | 12 h               | No                                                                                                                                                                                        | Escalates during a declared election-integrity period                                                                 |
| 22  | `INTELLECTUAL_PROPERTY` — copyright or trademark infringement                                             | Yes                                                         | 2     | 48 h               | No                                                                                                                                                                                        | No. Routes to the `IP_LEGAL` queue with a rights-holder verification step; not a general moderation decision          |
| 23  | `SPAM` — unsolicited bulk content, engagement bait, repetitive link posting                               | Yes                                                         | 2     | 48 h               | **Yes:** duplicate-content and rate heuristics may throttle the _action_ (rate limit) and hide duplicated content pending review. No account penalty without a human                      | No                                                                                                                    |
| 24  | `FAKE_ENGAGEMENT` — follow/like/comment rings, purchased engagement                                       | Yes                                                         | 2     | 48 h               | Yes: rate throttling only                                                                                                                                                                 | No                                                                                                                    |
| 25  | `OFF_TOPIC_OR_COMMUNITY_RULE` — breaks a specific community's rules                                       | Yes                                                         | 1     | 7 d                | No                                                                                                                                                                                        | No. Routes to the **community's own** moderators first (§6.2)                                                         |
| 26  | `SOMETHING_ELSE` — free-text catch-all                                                                    | Yes                                                         | 2     | 48 h               | No                                                                                                                                                                                        | No. Triage reclassifies; the original selection is retained for taxonomy-gap analysis                                 |
| 27  | `ACCOUNT_COMPROMISED` — "this account was hacked" (own or someone else's)                                 | Yes                                                         | 4     | 2 h                | No                                                                                                                                                                                        | Routes to `ACCOUNT_SECURITY`, not to a policy queue. Security on-call notified when a `sensitive_account` is involved |
| 28  | `COORDINATED_INAUTHENTIC_BEHAVIOUR` — networked deception, sock-puppet networks                           | System-generated + `SENIOR_MODERATOR` may raise manually    | 4     | 4 h                | No                                                                                                                                                                                        | No. Cluster-scoped case (`AllTargetsInSameCluster`)                                                                   |
| 29  | `PLATFORM_MANIPULATION` — scraping, cursor-walking, follow churn, rate-limit evasion                      | System-generated only                                       | 3     | 12 h               | Yes: read-budget reduction and challenge escalation (technical controls, not account penalties)                                                                                           | No                                                                                                                    |
| 30  | `HARASSMENT_BRIGADING` — coordinated pile-on against one target                                           | System-generated (`BrigadingDetector`) + reporter-initiated | 4     | 1 h                | Yes, victim-protective only: temporary suppression of mentions from non-followers for the target, offered as a one-tap toggle, never applied silently                                     | Escalates to `SEV_CRITICAL` when ≥ 10 accounts are involved or the target is a minor account                          |
| 31  | `HARASSMENT_BLOCK_EVASION` — new account contacting someone who blocked a linked account                  | System-generated (`BlockEvasionDetector`)                   | 4     | 2 h                | Yes, protective only: the block is pre-emptively applied to the new account                                                                                                               | No                                                                                                                    |
| 32  | `LEGAL_REMOVAL_REQUEST` — court order, statutory notice, regulator demand                                 | Staff-only intake                                           | 4     | Per legal deadline | No                                                                                                                                                                                        | Routes to `IP_LEGAL`/`LEGAL_ORDERS`; Legal owns the decision, T&S executes the `GEO_BLOCKED` or removal label         |

### 2.1 Severity semantics

| Sev | Meaning                                                  | Max enforcement without escalation | Reviewer floor                                                                            | Queue                           |
| --- | -------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------- |
| 5   | Risk of serious, sometimes irreversible harm to a person | Permanent ban + referral           | `SENIOR_MODERATOR` (child safety and terrorism: `TRUST_SAFETY_ADMIN` confirms within 4 h) | `SEV_CRITICAL` / `MINOR_SAFETY` |
| 4   | Serious harm to a person or to platform integrity        | Temporary suspension               | `MODERATOR`, suspension needs `SENIOR_MODERATOR`                                          | `SEV_HIGH`                      |
| 3   | Policy violation with real but bounded harm              | Feature restriction                | `MODERATOR`                                                                               | `SEV_STANDARD`                  |
| 2   | Low-harm violation, often a first mistake                | Content removal + warning          | `MODERATOR`                                                                               | `SEV_LOW`                       |
| 1   | Community-norm issue, not a platform-policy issue        | Community-scoped removal           | Community moderator, or `MODERATOR` on escalation                                         | `COMMUNITY_ESCALATION`          |

### 2.2 Policy versioning

- The taxonomy, severities, SLAs, and rule text live in `moderation_policy` with a monotonically
  increasing `policyVersion`. Changes require `moderation:policy:write` (`TRUST_SAFETY_ADMIN`),
  a justification, and an audit event.
- Every decision stores the `policyVersion` in force at decision time. An appeal is judged against
  **the version in force when the content was posted**, not the current one, so a policy tightening
  is never applied retroactively to punish someone.
- Reviewers are notified in-tool when a policy version they are actively using changes, and the
  case must be re-read before deciding.
- The public-facing rule text is generated from the same source, so the policy a user reads and the
  policy a reviewer applies cannot drift.

---

## 3. Immediate-escalation paths

Two categories **always** escalate immediately and **bypass the normal queue**:
`CHILD_SAFETY` (#1) and `TERRORISM_OR_VIOLENT_EXTREMISM` (#2).

### 3.1 Mechanics

```
Report arrives with reason ∈ {CHILD_SAFETY, TERRORISM_OR_VIOLENT_EXTREMISM}
   │
   ├─► 1. Case created with priority = MAX_INT (ahead of every other case, always)
   │      and routed to the SEV_CRITICAL queue with escalationFlag = IMMEDIATE.
   │      Triage scoring is SKIPPED — the score cannot lower the priority.
   │
   ├─► 2. Content is placed behind a PENDING_REVIEW safety label within the same
   │      transaction: invisible to everyone except the author and case-bound staff.
   │      This is not a decision; it is containment while a human looks.
   │
   ├─► 3. PagerDuty page to the T&S on-call within 60 seconds. If unacknowledged
   │      in 5 minutes → secondary. 10 minutes → T&S Lead. 15 minutes → exec sponsor.
   │
   ├─► 4. Legal is notified automatically (a record, not a page, unless the case is
   │      confirmed) so that referral obligations start on the clock.
   │
   ├─► 5. Case is visible only to SENIOR_MODERATOR and above, and reviewers who
   │      have opted out of the category are excluded from assignment entirely.
   │
   ├─► 6. Media renders behind BlurByDefault; each reveal is a separate audit event.
   │
   ├─► 7. Decision requires TRUST_SAFETY_ADMIN confirmation within 4 hours,
   │      whatever the outcome (including NO_ACTION — a wrong "no action" here is
   │      as serious as a wrong removal).
   │
   └─► 8. On confirmation: enforcement, referral via
          moderation:law-enforcement:refer (child-safety authority or the relevant
          national body), evidence preservation under legal hold, and 7-year
          retention. Evidence is never deleted by the normal reaper.
```

### 3.2 Additional rules for these two categories

| Rule                | Detail                                                                                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No auto-close       | These cases cannot be closed as duplicates or auto-resolved. Every one gets a human decision                                                                                                                                  |
| Reporter protection | The reporter's identity is not exposed to the subject, and the reporter is not told the outcome beyond "we reviewed this", to avoid retaliation                                                                               |
| Evidence handling   | Evidence is preserved with a legal hold before any content removal, so removal cannot destroy the record. Media purge (`media:asset:purge:any`) requires two-person approval and happens only after preservation is confirmed |
| Reviewer safeguards | Mandatory 30-minute break after any confirmed child-safety case; the case does not count toward throughput targets; the reviewer's next assignment is drawn from a non-graphic queue                                          |
| Never automated     | An exact-hash match may remove the _content_ pre-emptively, but the account decision is always human. A hash list can be wrong, and the cost of a wrong permanent ban here is very high                                       |
| Escalation drill    | The paging path is tested monthly with a synthetic case; a failed drill is a SEV3 incident                                                                                                                                    |

### 3.3 Other escalation triggers (not queue-bypassing, but priority-raising)

| Trigger                                                                         | Effect                                                                                                                  |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Subject or reporter is a minor account                                          | Route to `MINOR_SAFETY`, halve the SLA, `SENIOR_MODERATOR` floor                                                        |
| Subject is a `sensitive_account` (public figure, high follower count, staff)    | Route to `SEV_HIGH` minimum, notify T&S lead, two-person approval for a ban                                             |
| ≥ 10 distinct reporters on one item within 1 hour                               | Priority boost via the velocity signal (§4), plus a brigading check on the _reporters_ (mass reporting is itself abuse) |
| Subject has an active severity-5 strike                                         | Reviewer floor raised to `SENIOR_MODERATOR`                                                                             |
| Case involves a declared election-integrity period and reason `CIVIC_INTEGRITY` | Route to `SEV_HIGH`                                                                                                     |
| Legal order attached                                                            | Route to `LEGAL_ORDERS`, Legal decides, T&S executes                                                                    |

---

## 4. Triage and risk scoring

Deterministic, explainable, and inspectable. `com.nexora.moderation.domain.TriageScorer`.
No model, no opaque score: a reviewer can see every contributing term and its weight in the case
header, and the same inputs always produce the same score.

### 4.1 Formula

```
priorityScore = clamp(0, 100,
      W_sev   * severityNorm
    + W_vel   * velocityNorm
    + W_vict  * victimVulnerability
    + W_hist  * subjectHistory
    + W_rep   * reporterCredibility
    + W_reach * contentReach
    + W_rel   * relationshipSignal
    + W_acct  * accountRiskSignal
    + W_dup   * duplicateContentSignal
    - W_age   * reporterAbuseSignal
)

routedQueue   = queueFor(reason, severity, subjectFlags)      # deterministic, §6.2
effectiveSLA  = min(slaFor(severity), slaModifiers(subjectFlags))
orderInQueue  = (escalationRank ASC, priorityScore DESC, slaDeadline ASC, createdAt ASC, id ASC)
               # escalationRank: IMMEDIATE 0, NONE 1 (generated column, V1076). Never sort the
               # flag itself: it is text, and 'NONE' > 'IMMEDIATE', so DESC put ordinary cases first.
```

`CHILD_SAFETY` and `TERRORISM_OR_VIOLENT_EXTREMISM` skip scoring entirely
(`escalationFlag = IMMEDIATE`, §3).

### 4.2 Signals and weights

| Signal                   | Weight                       | Range | Definition                                                                                                                                                                                                                                                              |
| ------------------------ | ---------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `severityNorm`           | **W_sev = 30**               | 0–1   | `(severity - 1) / 4`. The dominant term by design                                                                                                                                                                                                                       |
| `velocityNorm`           | **W_vel = 15**               | 0–1   | `min(1, log10(1 + distinctReporters) / log10(51))` over a 6-hour window, so 50 distinct reporters saturates. Distinct **reporters**, not reports — one person reporting ten times counts once                                                                           |
| `victimVulnerability`    | **W_vict = 15**              | 0–1   | `1.0` if the subject of the abuse is a minor account; `0.7` if they have an active harassment case in the last 30 days; `0.5` if they are on the `sensitive_account` list; `0.3` if they have `limit_interactions` active (a signal they already feel unsafe); else `0` |
| `subjectHistory`         | **W_hist = 12**              | 0–1   | `min(1, (2·activeStrikeWeight + priorUpheldDecisions90d) / 6)` where `activeStrikeWeight` sums strike severities                                                                                                                                                        |
| `reporterCredibility`    | **W_rep = 8**                | 0–1   | `upheldReports / max(5, totalReports)` over 180 days, defaulting to `0.5` for a reporter with fewer than 5 resolved reports (no penalty for being new)                                                                                                                  |
| `contentReach`           | **W_reach = 8**              | 0–1   | `min(1, log10(1 + impressions) / log10(100001))`. A violating post seen 100 000 times outranks the same post seen twice                                                                                                                                                 |
| `relationshipSignal`     | **W_rel = 5**                | 0–1   | `1.0` when the subject and target have no graph connection and the subject initiated contact (stranger-initiated abuse); `0.6` when the subject was previously blocked by the target; else `0`                                                                          |
| `accountRiskSignal`      | **W_acct = 4**               | 0–1   | Composite of trust level (`T0` → `1.0`, `T1` → `0.5`, `T2`/`T3` → `0`), plus `0.3` if the subject is in a flagged registration cluster, capped at `1.0`                                                                                                                 |
| `duplicateContentSignal` | **W_dup = 3**                | 0–1   | `min(1, nearDuplicateCount / 20)` — SimHash distance ≤ 3 across accounts in 24 h. Catches coordinated spam                                                                                                                                                              |
| `reporterAbuseSignal`    | **W_age = 10** (subtractive) | 0–1   | `1.0` when the reporter is flagged under `reports:report:abuse-flag:write`; `0.6` when > 50 reports in 24 h with an uphold rate < 10 %; else `0`. Mass false reporting must not become a weapon for pushing a target down or up the queue                               |

Sum of positive weights = 100. The subtractive term can push a case to 0, which parks it in
`LOW_CREDIBILITY` for batch review rather than dropping it — a flagged reporter can still be right.

### 4.3 Worked example

**Scenario.** A 16-year-old (`@maya`, minor account) reports a post by `@newuser_8821` for
`HARASSMENT_OR_BULLYING`. The post names her and calls for others to pile on. It has 14 000
impressions. Seven other people have reported it in the last two hours. `@newuser_8821` registered
5 days ago, has one active severity-3 strike, is trust level `T0`, and shares a registration
cluster with two accounts already actioned for harassment. `@maya` has reported three things
before, two of which were upheld. `@newuser_8821` does not follow `@maya`, has no mutual
connections, and `@maya` blocked a different account 3 days ago. The post text closely matches five
other posts from different accounts (a coordinated pile-on template).

| Signal                   | Computation                                                        | Value     | Weighted                 |
| ------------------------ | ------------------------------------------------------------------ | --------- | ------------------------ |
| `severityNorm`           | severity 4 → `(4-1)/4`                                             | 0.750     | `30 × 0.750` = **22.50** |
| `velocityNorm`           | 8 distinct reporters → `log10(9)/log10(51)` = `0.954/1.708`        | 0.559     | `15 × 0.559` = **8.38**  |
| `victimVulnerability`    | subject of abuse is a minor account                                | 1.000     | `15 × 1.000` = **15.00** |
| `subjectHistory`         | one active sev-3 strike (weight 3), 0 prior upheld → `(2·3 + 0)/6` | 1.000     | `12 × 1.000` = **12.00** |
| `reporterCredibility`    | 2 upheld / max(5, 3) = 2/5                                         | 0.400     | `8 × 0.400` = **3.20**   |
| `contentReach`           | 14 000 impressions → `log10(14001)/log10(100001)` = `4.146/5.000`  | 0.829     | `8 × 0.829` = **6.63**   |
| `relationshipSignal`     | stranger-initiated contact, no graph path                          | 1.000     | `5 × 1.000` = **5.00**   |
| `accountRiskSignal`      | `T0` (1.0) + flagged cluster (0.3), capped                         | 1.000     | `4 × 1.000` = **4.00**   |
| `duplicateContentSignal` | 5 near-duplicates → `5/20`                                         | 0.250     | `3 × 0.250` = **0.75**   |
| `reporterAbuseSignal`    | not flagged, low volume                                            | 0.000     | `−10 × 0` = **0.00**     |
|                          |                                                                    | **Total** | **77.46 → 77**           |

**Routing.** Reason `HARASSMENT_OR_BULLYING` at severity 4 would normally go to `SEV_HIGH`, but the
minor-account modifier (§3.3) routes it to `MINOR_SAFETY` with the SLA halved from 2 h to **1 h** and
a `SENIOR_MODERATOR` floor. Because `duplicateContentSignal > 0` and ≥ 3 accounts posted matching
text at one target, `BrigadingDetector` also opens a linked `HARASSMENT_BRIGADING` case for the
cluster, and `@maya` is offered the one-tap "limit interactions" toggle immediately — before any
review happens, because victim protection should not wait for a queue.

**Contrast.** The same post, reported once, at 40 impressions, by an adult with no history, from an
account with no strikes at trust level `T2`, and no duplicates, scores:
`22.50 + 0 + 0 + 0 + 4.00 + (8 × log10(41)/log10(100001) = 8 × 0.322 = 2.58) + 0 + 0 + 0 = 29.08 → 29`.
Same policy, same eventual outcome if it violates, but it waits behind the first case. That is the
system working: severity is necessary, urgency is contextual.

### 4.4 Scoring guarantees

| Guarantee                    | Mechanism                                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Deterministic                | Pure function of persisted inputs; `TriageScorerTest` includes golden fixtures, including the two examples above                                                               |
| Explainable                  | The case header renders every term, its input value, its weight, and its contribution. Reviewers are expected to disagree with the score and act on the policy, not the number |
| Score never gates a decision | Priority affects **order**, never **outcome**. A score of 3 and a score of 97 get the same policy applied                                                                      |
| Re-scored on change          | Recomputed when a new report arrives, on reclassification, and hourly for open cases so that a growing pile-on rises                                                           |
| Weight changes are governed  | Weights live in `moderation_policy` and change through `moderation:policy:write` with an audit event and a before/after distribution report on the last 7 days of cases        |
| No feedback loop             | Reviewer decisions do not automatically adjust weights. Any weight change is a human decision with the distribution report attached                                            |

---

## 5. The pipeline

### 5.1 Stages

| #   | Stage                                                                                                                                                                                                       | Owner (code)                                                                  | Output                                                                                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Signal intake** — user report, participant conversation report, community-moderator escalation, system detector, staff-raised case, legal notice                                                          | `moderation.web.ReportController`, `moderation.domain.SignalIntakeService`    | `moderation_report` row, `moderation_case` (new or joined)                                                                       |
| 2   | **Automated triage** — deduplicate, normalise category, attach evidence snapshot, run deterministic heuristics (hash match, duplicate detection, link reputation), apply containment where the rule permits | `moderation.domain.TriageService`, `moderation.worker.EvidenceSnapshotWorker` | Case enriched with signals, evidence window fixed                                                                                |
| 3   | **Risk / severity scoring** — §4                                                                                                                                                                            | `moderation.domain.TriageScorer`                                              | `priorityScore`, `escalationFlag`                                                                                                |
| 4   | **Queue routing** — deterministic mapping of (reason, severity, subject flags) → queue, SLA, reviewer floor                                                                                                 | `moderation.domain.QueueRouter`                                               | Queue assignment, `slaDeadline`                                                                                                  |
| 5   | **Review** — claim (exclusive lock), read the least-necessary evidence, apply the policy version                                                                                                            | `moderation.domain.CaseAssignmentService`, `moderation.web.CaseController`    | Lock, reviewer notes                                                                                                             |
| 6   | **Decision** — structured record: outcome, policy rule, action, duration, strike delta, rationale                                                                                                           | `moderation.domain.DecisionService`                                           | `moderation_decision` (append-only)                                                                                              |
| 7   | **Enforcement** — apply the action to content and/or account; publish domain events                                                                                                                         | `moderation.domain.EnforcementService`                                        | Safety labels, restrictions, suspension/ban records, `ContentRemoved` / `UserRestricted` / `UserSuspended` / `UserBanned` events |
| 8   | **Notification** — tell the subject what happened, which rule, what it means, how to appeal; tell the reporter their report was resolved (outcome-agnostic)                                                 | `moderation.worker.EnforcementNoticeWorker`, `notifications` module           | In-product notice + email                                                                                                        |
| 9   | **Appeal** — subject challenges within the window                                                                                                                                                           | `moderation.web.AppealController`                                             | `moderation_appeal` row                                                                                                          |
| 10  | **Appeal review** — a different decider upholds or overturns; strikes reversed on success                                                                                                                   | `moderation.domain.AppealDecisionService`                                     | Appeal decision, reversal effects, quality metrics                                                                               |

### 5.2 Diagram

```mermaid
flowchart TD
  R1["User report<br/>reports:report:create"] --> INTAKE
  R2["Conversation report<br/>by a participant"] --> INTAKE
  R3["Community moderator<br/>escalation"] --> INTAKE
  R4["System detector<br/>duplicate / brigading /<br/>block evasion / cluster"] --> INTAKE
  R5["Staff-raised case"] --> INTAKE
  R6["Legal notice / court order"] --> LEGALQ

  INTAKE["1. Signal intake<br/>SignalIntakeService<br/>dedupe + join to open case"]

  INTAKE --> IMMCHK{"reason is<br/>CHILD_SAFETY or<br/>TERRORISM?"}
  IMMCHK -->|"YES"| BYPASS["3a. BYPASS QUEUE<br/>priority = MAX<br/>PENDING_REVIEW label<br/>page T&S on-call 60s<br/>notify Legal"]
  IMMCHK -->|"no"| TRIAGE["2. Automated triage<br/>hash match, duplicate,<br/>link reputation,<br/>evidence snapshot"]

  TRIAGE --> SCORE["3. Triage scoring<br/>TriageScorer, 10 signals"]
  SCORE --> ROUTE["4. Queue routing<br/>QueueRouter<br/>queue + SLA + reviewer floor"]
  BYPASS --> CRIT["SEV_CRITICAL queue"]
  ROUTE --> Q{"Queue"}
  Q --> CRIT
  Q --> MINOR["MINOR_SAFETY"]
  Q --> HIGH["SEV_HIGH"]
  Q --> STD["SEV_STANDARD"]
  Q --> LOW["SEV_LOW"]
  Q --> COMM["COMMUNITY_ESCALATION"]
  Q --> SEC["ACCOUNT_SECURITY"]
  Q --> LOWCRED["LOW_CREDIBILITY"]
  LEGALQ["LEGAL_ORDERS / IP_LEGAL"] --> REVIEW

  CRIT --> REVIEW
  MINOR --> REVIEW
  HIGH --> REVIEW
  STD --> REVIEW
  LOW --> REVIEW
  COMM --> REVIEW
  SEC --> REVIEW
  LOWCRED --> REVIEW

  REVIEW["5. Review<br/>claim = exclusive lock 20 min<br/>least-necessary evidence<br/>blur by default"]
  REVIEW --> DEC["6. Decision<br/>outcome + policy rule<br/>+ action + strike delta<br/>append-only"]
  DEC --> CONF{"severity 5<br/>child safety /<br/>terrorism?"}
  CONF -->|"yes"| TSACONF["TRUST_SAFETY_ADMIN<br/>confirms within 4h"]
  CONF -->|"no"| ENF
  TSACONF --> ENF

  ENF["7. Enforcement<br/>EnforcementService<br/>labels, restrictions,<br/>suspension, ban"]
  ENF --> REFER{"referral<br/>required?"}
  REFER -->|"yes"| LEREF["moderation:law-enforcement:refer<br/>+ legal hold on evidence"]
  REFER -->|"no"| NOTIFY
  LEREF --> NOTIFY

  NOTIFY["8. Notification<br/>subject: what, which rule,<br/>duration, how to appeal<br/>reporter: resolved"]
  NOTIFY --> APPEALQ{"subject<br/>appeals within<br/>30 days?"}
  APPEALQ -->|"no"| CLOSED["Case closed<br/>retention clock starts"]
  APPEALQ -->|"yes"| APPEAL["9. Appeal<br/>appeals:appeal:create:own"]

  APPEAL --> AREVIEW["10. Appeal review<br/>NotOriginalDecider<br/>fresh read of evidence"]
  AREVIEW --> AOUT{"outcome"}
  AOUT -->|"UPHELD"| CLOSED
  AOUT -->|"OVERTURNED"| REVERSE["Reverse action<br/>restore content<br/>expunge strike<br/>notify subject<br/>count toward reversal rate"]
  AOUT -->|"MODIFIED"| MODIFY["Reduce action<br/>partial strike reversal"]
  REVERSE --> CLOSED
  MODIFY --> CLOSED

  ENF -.->|"every step"| AUDIT[("security_audit_event<br/>append-only, hash-chained")]
  REVIEW -.-> AUDIT
  DEC -.-> AUDIT
  AREVIEW -.-> AUDIT
```

### 5.3 Case joining and deduplication

| Situation                                           | Behaviour                                                                                                                                                                                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Second report on the same content item, same reason | Joins the open case as an additional `moderation_report` row; increments `distinctReporters`; re-scores. Does **not** create a second case                                                                                                                          |
| Report on the same content, different reason        | Joins the case as a secondary reason. Triage may reclassify to the highest-severity reason present, and the original selections are retained                                                                                                                        |
| Report on the same account, different content       | Separate case, linked by `subjectUserId`. Reviewers see a "3 other open cases for this account" banner and can request consolidation via `reports:report:merge`                                                                                                     |
| Report on content that already has a decision       | If the decision is `NO_ACTION` and the new report adds a _different_ reason, a new case is created (the first review only answered one question). If the same reason, the reporter is told it was already reviewed, and the report is recorded for pattern analysis |
| Report on already-removed content                   | Closed as `ALREADY_ACTIONED`, reporter thanked, no reviewer time consumed                                                                                                                                                                                           |
| Report by the subject about themselves              | Rejected at the API (`IsNotSelf`), except `SELF_HARM_OR_SUICIDE`, which routes to support resources rather than enforcement                                                                                                                                         |

### 5.4 Evidence snapshot

Taken at case creation by `EvidenceSnapshotWorker`, because content can be edited or deleted between
report and review:

- Immutable copy of the content body, entity list, audience value, and media references at report time.
- `evidenceFrom` / `evidenceTo` timestamps that define the **evidence window** enforced by
  `CaseEvidenceWindow` (`RBAC_MATRIX.md` §6.4).
- Stored in `moderation_case_evidence`, encrypted at rest, retained 90 days after case closure
  (7 years for severity-5, under legal hold).
- Subsequent edits by the author are recorded as additional snapshots, so "they changed it after
  being reported" is visible.
- Deleting content **does not** close the case. The author cannot delete their way out of a strike.

---

## 6. Queue design

### 6.1 Queues

| Queue                  | Contents                                                                                                                                                           | Reviewer floor                                                  | SLA (p95)                      | Priority ordering                                                                 | Notes                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `SEV_CRITICAL`         | Severity 5: child safety, terrorism, NCII, violent threat, human exploitation, self-harm; plus escalated brigading and `sensitive_account` cases                   | `SENIOR_MODERATOR`                                              | 15–30 min                      | `escalationRank ASC, priorityScore DESC, slaDeadline ASC`                         | Paged. Child-safety and terrorism decisions need `TRUST_SAFETY_ADMIN` confirmation               |
| `MINOR_SAFETY`         | Any case where the subject of abuse or the reporter is a minor account; `UNDERAGE_USER`                                                                            | `SENIOR_MODERATOR`                                              | Half the base SLA, floor 1 h   | Same                                                                              | Restricted visibility; every access audited with the minor flag                                  |
| `SEV_HIGH`             | Severity 4: hate speech, harassment, graphic violence, phishing/malware, scam, privacy violation, CIB, block evasion, account compromise triage                    | `MODERATOR`                                                     | 1–4 h                          | `priorityScore DESC, slaDeadline ASC`                                             | Suspension requires `SENIOR_MODERATOR`                                                           |
| `SEV_STANDARD`         | Severity 3: adult content, regulated goods, impersonation, animal abuse, eating-disorder promotion, harmful misinformation, civic integrity, platform manipulation | `MODERATOR`                                                     | 12 h                           | Same                                                                              |                                                                                                  |
| `SEV_LOW`              | Severity 2: spam, fake engagement, IP (pre-verification), `SOMETHING_ELSE`                                                                                         | `MODERATOR`                                                     | 48 h                           | `slaDeadline ASC, priorityScore DESC` (oldest-first keeps the tail from starving) | Batch review UI: multiple similar cases side by side                                             |
| `COMMUNITY_ESCALATION` | Severity 1 community-rule cases the community's own moderators escalated, or where the community has no active moderator                                           | `MODERATOR`                                                     | 7 d                            | `slaDeadline ASC`                                                                 |                                                                                                  |
| `ACCOUNT_SECURITY`     | `ACCOUNT_COMPROMISED` reports and takeover indicators                                                                                                              | `MODERATOR` (Security on-call for `sensitive_account`)          | 2 h                            | `priorityScore DESC`                                                              | Handled with `security:session:read:any` / `:revoke:any`, not with policy enforcement            |
| `LEGAL_ORDERS`         | Court orders, statutory notices, regulator demands                                                                                                                 | `TRUST_SAFETY_ADMIN`                                            | Per legal deadline             | `slaDeadline ASC`                                                                 | Legal decides; T&S executes the label                                                            |
| `IP_LEGAL`             | Copyright/trademark claims after rights-holder verification                                                                                                        | `SENIOR_MODERATOR`                                              | 48 h                           | `slaDeadline ASC`                                                                 | Counter-notice path documented separately by Legal                                               |
| `LOW_CREDIBILITY`      | Cases whose score was driven to 0 by `reporterAbuseSignal`                                                                                                         | `MODERATOR`                                                     | 7 d                            | `createdAt ASC`                                                                   | Reviewed in batches. A flagged reporter can still be right, so these are reviewed, not discarded |
| `APPEALS`              | All appeals                                                                                                                                                        | `MODERATOR` for content appeals, `SENIOR_MODERATOR`+ for severe | 7 d (severity-5 appeals: 48 h) | `severity DESC, slaDeadline ASC`                                                  | `NotOriginalDecider` enforced at assignment                                                      |
| `QUALITY_SAMPLE`       | 3 % random sample of closed cases plus 100 % of overturned ones                                                                                                    | `SENIOR_MODERATOR`                                              | 14 d                           | `createdAt ASC`                                                                   | Feeds the agreement metric (§14). Not user-visible                                               |

### 6.2 Routing rules (deterministic)

```
FUNCTION route(case) -> (queue, sla, reviewerFloor)

  IF reason IN {CHILD_SAFETY, TERRORISM_OR_VIOLENT_EXTREMISM}
      RETURN (SEV_CRITICAL, slaFor(5), SENIOR_MODERATOR)         # §3, scoring skipped

  IF reason == LEGAL_REMOVAL_REQUEST      RETURN (LEGAL_ORDERS, legalDeadline, TRUST_SAFETY_ADMIN)
  IF reason == INTELLECTUAL_PROPERTY      RETURN (IP_LEGAL, 48h, SENIOR_MODERATOR)
  IF reason == ACCOUNT_COMPROMISED        RETURN (ACCOUNT_SECURITY, 2h, MODERATOR)

  IF subjectOfAbuse.isMinorAccount OR reporter.isMinorAccount OR reason == UNDERAGE_USER
      RETURN (MINOR_SAFETY, max(1h, slaFor(severity) / 2), SENIOR_MODERATOR)

  IF reporterAbuseSignal == 1.0 AND severity <= 3
      RETURN (LOW_CREDIBILITY, 7d, MODERATOR)

  IF severity == 1 AND case.communityId IS NOT NULL
      IF communityHasActiveModerator(case.communityId) AND NOT escalatedByCommunity
          RETURN (COMMUNITY_QUEUE(case.communityId), 7d, COMMUNITY_MODERATOR)   # not a platform queue
      ELSE
          RETURN (COMMUNITY_ESCALATION, 7d, MODERATOR)

  IF subject.isSensitiveAccount
      RETURN (max(SEV_HIGH, queueFor(severity)), slaFor(severity), MODERATOR)

  RETURN (queueFor(severity), slaFor(severity), reviewerFloorFor(severity))
END FUNCTION
```

Community-scoped severity-1 cases go to the **community's own** moderators first
(`communities:report:read:moderator`, `communities:post:moderate:moderator`). They reach platform
staff only on escalation, or when the community has no active moderator. A moderator in a block
with the subject (either direction) is refused as `404 NOT_FOUND` and another moderator decides.
When every moderator and the owner is in such a block, a held post stays pending: there is no
platform-queue fallback, because that needs a new report reason (a new `moderation_policy`
version) and a staff action that can publish a held community post. `CommunityModerationRouter`
detects the case; the author is told only when every block is their own
(`PostView.pendingReviewUnavailable`), and otherwise it is logged for operators.

**Community-scoped removal of a published post** (V1078) is
`DELETE /api/v1/communities/{communityId}/posts/{postId}` (`communities:post:moderate:moderator`,
`CommunityPostRemovalService`). The moderator picks a reason from a closed set shown to the author
(`BREAKS_RULES`, `OFF_TOPIC`, `SPAM`, `HARASSMENT`, `OTHER`) and may add a note for co-moderators, which goes
to the community moderation log (`POST_REMOVED`) and never to the author. Rules: the moderator must outrank
the author in the community (no removing a fellow moderator's or the owner's post); only a live, published,
unarchived post of that community; a block either way is `404 POST_NOT_FOUND`, the same answer as a missing
post; idempotent. It is not a delete and not a platform enforcement: the post is archived and marked removed,
so only the author can read it ("Removed by community moderators" and the reason), they cannot unarchive it,
and it has no effect on their standing (no strike, no case). `posts.PostRemovedByCommunity` purges timelines
and the search document and notifies the author (`COMMUNITY_POST_REMOVED`, no actor: the team decided, not a
named moderator). Content that breaks platform policy rather than community rules is still for a report.

### 6.3 Assignment and locking — two moderators never review the same case

The lock is a database-level guarantee, not a UI convention.

```sql
-- Claim the next case. Single statement, atomic, no read-then-write race.
WITH claimed AS (
  SELECT id
  FROM   moderation_case
  WHERE  queue_name = :queue
    AND  status IN ('OPEN', 'REOPENED')
    AND  (assignee_id IS NULL OR lock_expires_at < now())
    AND  category NOT IN (SELECT category FROM moderation_wellbeing_optout
                          WHERE user_id = :actorId)
    AND  subject_user_id <> :actorId                       -- never review yourself
    AND  NOT EXISTS (SELECT 1 FROM moderation_conflict
                     WHERE case_id = moderation_case.id AND user_id = :actorId)
  ORDER BY escalation_rank ASC, priority_score DESC, sla_deadline ASC, created_at ASC, id ASC
  FOR UPDATE SKIP LOCKED                                   -- concurrent claimers skip, never block
  LIMIT 1
)
UPDATE moderation_case c
SET    assignee_id     = :actorId,
       status          = 'IN_REVIEW',
       locked_at       = now(),
       lock_expires_at = now() + interval '20 minutes',
       lock_token      = gen_random_uuid()
FROM   claimed
WHERE  c.id = claimed.id
RETURNING c.*, c.lock_token;
```

| Property                       | Mechanism                                                                                                                                                                                                                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exclusivity                    | `FOR UPDATE SKIP LOCKED` + the `assignee_id IS NULL OR lock_expires_at < now()` predicate in the same statement. Zero rows returned means "nothing available", never a double-assignment                                                                                     |
| Lock duration                  | 20 minutes, extendable to 60 in 20-minute increments while the reviewer is active (a heartbeat from the tool, not a mouse-move)                                                                                                                                              |
| Stale locks                    | `CaseLockReaperWorker` runs every minute; an expired lock returns the case to the queue with `lockReleaseReason = EXPIRED` and an audit event. The case does **not** lose its position: `priorityScore` and `slaDeadline` are unchanged                                      |
| Optimistic decision guard      | The decision request must carry the `lock_token`. A stale token returns `409 CASE_LOCKED`, so a reviewer whose lock expired cannot submit a decision based on a stale read                                                                                                   |
| Taking a case from a colleague | Only `moderation:case:reassign` (`SENIOR_MODERATOR`+), with a justification and an audit event. The displaced reviewer is notified in-tool                                                                                                                                   |
| Conflict of interest           | `moderation_conflict` excludes a reviewer from a case: self as subject, a declared personal relationship, a prior decision on the same subject within 30 days (for appeals: always), or a manual recusal the reviewer can trigger with one click and no explanation required |
| Never your own decision        | `NotOriginalDecider` excludes appeal assignment; the SQL predicate excludes self-as-subject                                                                                                                                                                                  |
| Wellbeing opt-outs             | Excluded in the claim predicate itself, so an opted-out reviewer never _sees_ the case, not even a redacted title                                                                                                                                                            |
| Fair distribution              | Reviewers pull; the system does not push. This prevents a reviewer being handed 20 graphic cases in a row. A per-reviewer category-diversity check declines to serve a third consecutive case from the same graphic category and serves the next non-graphic case instead    |

### 6.4 Rate of review

Throughput targets exist, and they are floors on _quality_, not ceilings on _care_.

| Queue                             | Expected pace                   | Hard ceiling (enforced) | Rationale                                  |
| --------------------------------- | ------------------------------- | ----------------------- | ------------------------------------------ |
| `SEV_LOW` (spam, fake engagement) | 60–100 cases/hour in batch mode | 150/hour                | Highly repetitive; batch UI is appropriate |
| `SEV_STANDARD`                    | 25–40 cases/hour                | 60/hour                 | Requires reading context                   |
| `SEV_HIGH`                        | 12–20 cases/hour                | 30/hour                 | Requires judgement and history review      |
| `MINOR_SAFETY`                    | 8–12 cases/hour                 | 15/hour                 | Requires care                              |
| `SEV_CRITICAL`                    | 4–8 cases/hour                  | 10/hour                 | Requires the most care; graphic exposure   |
| `APPEALS`                         | 10–15 cases/hour                | 25/hour                 | Requires a genuinely fresh read            |

`ReviewRateWithinBudget` blocks a claim above the hard ceiling with
`429 REVIEW_RATE_EXCEEDED` and a message that says the reviewer should take a break, not that they
are underperforming. Sustained operation at the ceiling triggers a quality sample of that
reviewer's recent decisions — high speed is a signal to check accuracy, not to praise output.

<a id="wellbeing"></a>

### 6.5 Moderator wellbeing safeguards

| Safeguard                            | Implementation                                                                                                                                                                                                                                                                                                                                                                                                         | Enforced?                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **Blur by default**                  | All case media renders blurred and muted with a text description (reason, reporter category, media type, dimensions, duration) shown first. Revealing requires a deliberate click, is per-item, and never persists across cases. `BlurByDefault` guard                                                                                                                                                                 | Yes, server-side render hint        |
| **Grayscale and no-autoplay**        | Video evidence never autoplays, defaults to grayscale with audio off, and offers frame-by-frame stepping so a reviewer can avoid motion                                                                                                                                                                                                                                                                                | Yes                                 |
| **Text-first review**                | Where the policy question can be answered from text and metadata (most spam, IP, impersonation cases), the media is not shown at all unless the reviewer asks                                                                                                                                                                                                                                                          | Yes                                 |
| **Category opt-outs**                | `moderation:wellbeing:optout:own` lets any reviewer permanently or temporarily opt out of `CHILD_SAFETY`, `GRAPHIC_VIOLENCE`, `NON_CONSENSUAL_INTIMATE_IMAGERY`, `ANIMAL_ABUSE`, `SELF_HARM_OR_SUICIDE`, `TERRORISM_OR_VIOLENT_EXTREMISM`. Opt-out is honoured in the claim SQL, requires no justification, no manager approval, and is **not visible to managers as a performance signal** — only as a staffing input | Yes, in the claim predicate         |
| **Session limits**                   | Maximum 2 continuous hours in `SEV_CRITICAL` or `MINOR_SAFETY`, then a mandatory 30-minute rotation out of graphic queues. Maximum 4 hours of graphic-category review per day, 20 hours per week. The tool blocks further claims and says why                                                                                                                                                                          | Yes                                 |
| **Mandatory break after severity-5** | After a confirmed child-safety or terrorism case: 30-minute block on new claims, a wellbeing check-in prompt with direct access to the employee assistance programme, and the case excluded from throughput metrics                                                                                                                                                                                                    | Yes                                 |
| **Exposure budget**                  | `moderation_exposure_ledger` tracks per-reviewer graphic-item reveals per day. Above 150 reveals/day the tool stops serving graphic queues for 24 h and notifies the T&S lead to redistribute, not to escalate to the reviewer                                                                                                                                                                                         | Yes                                 |
| **No lone-worker graphic review**    | Severity-5 graphic review is scheduled only when at least one other reviewer and a lead are online                                                                                                                                                                                                                                                                                                                     | Yes, scheduling check at claim time |
| **Rotation**                         | No reviewer spends more than 3 consecutive shifts primarily in graphic queues; the roster tool enforces a rotation into `SEV_LOW`/`APPEALS`/`QUALITY_SAMPLE`                                                                                                                                                                                                                                                           | Roster policy, reviewed monthly     |
| **Peer support and clinical access** | Standing weekly group debrief, on-demand 1:1 with a clinician, and an anonymous route to raise concerns. Not implemented in code — an operational commitment tracked by the T&S lead                                                                                                                                                                                                                                   | Operational                         |
| **Wellbeing is not a metric**        | Opt-outs, breaks, exposure ceilings, and recusals never appear in a performance review, and the metrics in §14 explicitly exclude time spent on mandatory breaks from throughput denominators                                                                                                                                                                                                                          | Policy + metric definition          |
| **Right to stop**                    | Any reviewer may release any case with one click, no reason required (`moderation:case:release`). Release frequency is not a performance signal                                                                                                                                                                                                                                                                        | Yes                                 |

---

<a id="enforcement-ladder"></a>

## 7. Enforcement ladder

`com.nexora.moderation.api.EnforcementAction`. Actions are ordered from lightest to heaviest.
A reviewer must choose the lightest action that addresses the violation; escalation is justified by
severity and history, not by convenience.

**Notice** = what the subject is told. Every notice names the policy rule, the specific content
(where safe to reference), the action, the duration, the appeal route, and the appeal deadline.
No notice ever says only "violates our guidelines".

| #   | Action                         | Applies to                     | Duration                                                                     | User-facing notice                                                                                                                                                                                                                                                        | Appealable                                                                                                     | Strike                                   | Reversal behaviour                                                                                                                                                                                                   |
| --- | ------------------------------ | ------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | `NO_ACTION`                    | Case                           | —                                                                            | Reporter: "We reviewed this and did not find a violation of [rule area]." Subject: **nothing** — an innocent person is not told they were reported                                                                                                                        | Reporter may not appeal a no-action outcome directly, but a _new_ report with new information opens a new case | None                                     | N/A                                                                                                                                                                                                                  |
| 1   | `EDUCATIONAL_NOTICE`           | Content                        | —                                                                            | "This may not follow our rule on [rule]. Here's what the rule says." No penalty, no record against the account                                                                                                                                                            | No (nothing to appeal)                                                                                         | None                                     | N/A                                                                                                                                                                                                                  |
| 2   | `CONTENT_LABEL_SENSITIVE`      | Content                        | Until overturned                                                             | "We added a sensitivity screen to your [post] under [rule]. People can still view it by tapping through."                                                                                                                                                                 | Yes                                                                                                            | None                                     | Label removed; content returns to normal rendering; no trace on the account                                                                                                                                          |
| 3   | `CONTENT_LABEL_AGE_RESTRICTED` | Content                        | Until overturned                                                             | "Your [post] is now limited to adult accounts under [rule]."                                                                                                                                                                                                              | Yes                                                                                                            | None                                     | Label removed; minor accounts regain access                                                                                                                                                                          |
| 4   | `CONTENT_REACH_LIMIT`          | Content                        | 7 days, then automatic expiry                                                | "Your [post] will be shown to fewer people under [rule]. This ends on [date]." **We tell the user. There is no silent downranking**                                                                                                                                       | Yes                                                                                                            | None                                     | Reach restriction lifted immediately; the post re-enters ranking at its normal score                                                                                                                                 |
| 5   | `CONTENT_REMOVAL`              | Content                        | Permanent (content), record 3 years                                          | "We removed your [post] because it broke our rule on [rule]. [Rule text]." Includes a copy of the removed content so the user knows exactly what was actioned                                                                                                             | Yes                                                                                                            | +1 at the reason's severity              | Content restored with its original timestamp, audience, and engagement counts; strike expunged; reach recalculated                                                                                                   |
| 6   | `WARNING`                      | Account                        | Record 90 days                                                               | "This is a warning. Your [content] broke [rule]. Further violations may lead to restrictions." Requires an in-app acknowledgement before the next post, which is the point — it must be read                                                                              | Yes                                                                                                            | +1 at the reason's severity              | Warning withdrawn; acknowledgement requirement cleared; strike expunged                                                                                                                                              |
| 7   | `FEATURE_RESTRICTION`          | Account                        | 24 h / 72 h / 7 d / 30 d, chosen by the reviewer within the severity ceiling | "You can't [post / comment / send messages / follow / create communities] until [exact timestamp] because of [rule]." The restricted capability is named precisely; everything else keeps working                                                                         | Yes                                                                                                            | +1                                       | Restriction lifted immediately; remaining duration cancelled; strike expunged                                                                                                                                        |
| 8   | `TEMPORARY_SUSPENSION`         | Account                        | 24 h / 7 d / 30 d                                                            | "Your account is suspended until [exact timestamp] for [rule]. You can log in to read and to appeal, and to download your data." Content stays visible unless separately removed. **Login is never blocked** — a suspended person must still be able to appeal and export | Yes, expedited (48 h SLA)                                                                                      | +1 or +2 depending on severity           | Suspension lifted immediately; account state → `ACTIVE`; strike expunged; a correction notice is sent; if the suspension had already elapsed, the strike and the record are still expunged and the notice still sent |
| 9   | `PERMANENT_BAN`                | Account                        | Permanent                                                                    | "Your account is permanently banned for [rule]. [Specific rule text and, where safe, the specific content.]" With export instructions and the appeal route                                                                                                                | Yes, expedited (48 h SLA), reviewed by `SENIOR_MODERATOR`+ who was not the decider                             | Terminal                                 | Account restored to `ACTIVE` with content, graph, and settings intact (nothing is hard-deleted during the appeal window — see below); all strikes expunged; ban signal removed from the evasion list                 |
| 10  | `CLUSTER_ENFORCEMENT`          | Set of accounts (≤ 50/request) | Matches the underlying action                                                | Each account receives the individual notice for its own action                                                                                                                                                                                                            | Yes, individually. A successful individual appeal does not disturb the others                                  | Per account                              | Per account                                                                                                                                                                                                          |
| 11  | `COMMUNITY_QUARANTINE`         | Community                      | Until lifted                                                                 | Members: "This community is quarantined for [rule]. New posts are limited and it is not discoverable." Owner gets the full rationale and the remediation path                                                                                                             | Yes, by the owner                                                                                              | None on individual accounts              | Quarantine lifted; discoverability restored                                                                                                                                                                          |
| 12  | `COMMUNITY_REMOVAL`            | Community                      | Permanent                                                                    | Owner and members told which rule and that content is archived for export for 30 days                                                                                                                                                                                     | Yes, by the owner                                                                                              | +1 to the owner if the owner is culpable | Community restored with content and membership                                                                                                                                                                       |
| 13  | `GEO_RESTRICTION`              | Content or account             | Until the legal basis changes                                                | "This content is unavailable in [country] following a legal request from [authority, where we are permitted to say]." Visible elsewhere. Recorded in the transparency report                                                                                              | Yes, though the outcome depends on the legal basis, and the notice says so                                     | None                                     | Restriction lifted per region                                                                                                                                                                                        |
| 14  | `LAW_ENFORCEMENT_REFERRAL`     | Case                           | —                                                                            | **No notice to the subject** where notification would risk harm to a victim or prejudice an investigation. This exception is narrow, requires `TRUST_SAFETY_ADMIN` sign-off with Legal, and is documented per case                                                        | N/A                                                                                                            | Accompanies the underlying action        | N/A                                                                                                                                                                                                                  |

### 7.1 Rules that hold across the ladder

| Rule                                                               | Detail                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Nothing is hard-deleted while an appeal is possible**            | Removed content, suspended-account data, and banned-account data are retained for the full 30-day appeal window plus 30 days, so a successful appeal actually restores something. This is the reason a "restore" is real and not a polite fiction |
| **Durations are absolute timestamps, not "24 hours from now-ish"** | Stored as `expiresAt`; the notice shows the user's local time; `RestrictionExpiryWorker` lifts them within 60 seconds of expiry                                                                                                                   |
| **Restrictions are capability-scoped**                             | A comment restriction does not stop posting; a message restriction does not stop reading. `NotRestricted(capability)` per `RBAC_MATRIX.md` §6.5                                                                                                   |
| **Suspension never blocks login**                                  | The subject can always authenticate to read the notice, read their own content, appeal, and export their data. Blocking login would make the appeal right theoretical                                                                             |
| **Escalation requires history, not mood**                          | The reviewer's action selector shows the ladder with the recommended rung pre-selected from severity + active strikes, and requires a justification to choose a heavier rung than recommended                                                     |
| **Reviewer ceilings**                                              | `ActionWithinRoleCeiling`: `MODERATOR` can reach #7; `SENIOR_MODERATOR` reaches #10; `TRUST_SAFETY_ADMIN` reaches all. A `MODERATOR` who believes a ban is warranted escalates the case                                                           |
| **Two-person rule for high-impact bans**                           | Accounts over 100 000 followers require `TwoPersonApproval` before a ban commits                                                                                                                                                                  |
| **No silent enforcement**                                          | Every action except #14 (narrow, signed-off exception) produces a notice. Shadow-banning is not in the ladder and is not a capability: `CONTENT_REACH_LIMIT` is disclosed, on purpose                                                             |
| **Bulk caps**                                                      | `moderation:bulk:execute` ≤ 50 targets/request, all in one registration cluster, `TwoPersonApproval` above 200 targets/24 h                                                                                                                       |
| **Reversal is complete**                                           | An overturned decision expunges the strike (not "expires early" — removed from the count and from the account's visible history), lifts the action, restores the content, and sends a correction notice that says we got it wrong                 |
| **Correction, not deletion, of the record**                        | A reversed decision stays in `moderation_decision` marked `REVERSED` with a link to the appeal. The audit trail never loses the fact that we made a mistake                                                                                       |

---

## 8. Strike and penalty model

### 8.1 Strike weights and decay

A strike is a weighted, expiring record: `moderation_strike (id, userId, decisionId, severity,
weight, issuedAt, expiresAt, state)`. `state ∈ {ACTIVE, EXPIRED, EXPUNGED}`.

| Reason severity | Strike weight | Active duration | Decay                                                                                  |
| --------------- | ------------- | --------------- | -------------------------------------------------------------------------------------- |
| 5               | 4             | 365 days        | No partial decay. Weight 4 for the full period, then expires in one step               |
| 4               | 3             | 180 days        | Weight 3 for 90 days, then 2 for the remaining 90                                      |
| 3               | 2             | 120 days        | Weight 2 for 60 days, then 1 for the remaining 60                                      |
| 2               | 1             | 90 days         | Weight 1 throughout                                                                    |
| 1               | 0             | 30 days         | Recorded, weight 0 — community-norm issues do not accumulate toward platform penalties |

Decay is computed, not scheduled: `effectiveWeight(strike, at)` is a pure function of
`issuedAt`, `severity`, and the evaluation time, so there is no drift from a missed job.
`StrikeDecayWorker` only materialises `state = EXPIRED` for query performance and metrics.

### 8.2 Thresholds

`activeWeight(user) = Σ effectiveWeight(s, now) for all s where state = ACTIVE`

| Active weight                                                                                 | Consequence                                                                                                           | Applied by                               |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 1                                                                                             | No automatic consequence. Trust level drops to `T0` if it was `T1`                                                    | `TrustLevelCalculator`                   |
| 2–3                                                                                           | Recommendation eligibility removed; reach on new posts reduced 25 % for 7 days; the user is told in the strike notice | `EnforcementService` + `recommendations` |
| 4–5                                                                                           | Next upheld violation of severity ≥ 3 defaults the recommended action to `FEATURE_RESTRICTION` (7 d)                  | Reviewer tooling default                 |
| 6–7                                                                                           | Next upheld violation of severity ≥ 3 defaults the recommendation to `TEMPORARY_SUSPENSION` (7 d)                     | Reviewer tooling default                 |
| 8+                                                                                            | Case is routed to `SENIOR_MODERATOR` with `PERMANENT_BAN` as the recommended action                                   | `QueueRouter` + reviewer tooling         |
| Any single severity-5 upheld violation for `CHILD_SAFETY` or `TERRORISM_OR_VIOLENT_EXTREMISM` | `PERMANENT_BAN` recommended on the first offence, no accumulation required                                            | Reviewer tooling                         |

**Thresholds recommend; they never decide.** No account is penalised by crossing a threshold alone.
A human reviewer must still open a case, apply the policy, and choose an action. The threshold sets
the default in the action selector and can be overridden downward without justification and upward
only with one.

### 8.3 Transparency to the user

- `GET /api/v1/users/me/account-status` shows: active strikes with the rule each cites, the current
  weight, the exact date each expires, what the current weight means for the account, and the
  appeal status of each. No hidden score.
- Expunged strikes vanish from this view entirely. Expired strikes show as "expired" for 30 days,
  then disappear.
- The user is notified when a strike expires. Good news should be delivered too.

### 8.4 Reporter-side penalties

Abuse of the reporting system is itself a policy problem:

| Behaviour                                                       | Consequence                                                                                                                 |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| > 50 reports in 24 h with < 10 % uphold rate                    | `reporterAbuseSignal` raised; cases route to `LOW_CREDIBILITY`                                                              |
| Sustained pattern over 30 days confirmed by a reviewer          | `reports:report:abuse-flag:write` sets a flag; report submission rate limited to 5/day; the user is told                    |
| Coordinated mass reporting of one target (weaponised reporting) | Opens a `HARASSMENT_BRIGADING` case against the _reporters_, with the normal ladder applied                                 |
| False reporting of `CHILD_SAFETY` to harass                     | Severity-4 harassment case. Abusing the highest-priority path steals capacity from real victims, and is treated accordingly |

---

## 9. Appeals

### 9.1 Eligibility and window

| Aspect                                   | Rule                                                                                                                                                                                                                                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who may appeal                           | The subject of the enforcement (`IsEnforcementSubject`). For `COMMUNITY_*` actions, the community owner. Nobody may appeal on another person's behalf, except a verified guardian of a minor account                                                                               |
| What may be appealed                     | Ladder rungs 2–13 (`DecisionIsAppealable`). Rungs 0 and 1 have nothing to appeal                                                                                                                                                                                                   |
| Window                                   | **30 days** from the notice timestamp (`AppealWindowOpen(30d)`). Suspensions and bans additionally accept an appeal at any time while the action is still in force, even past 30 days — an active penalty is always challengeable                                                  |
| One per decision                         | `NoExistingAppeal`. A second appeal requires `appeals:appeal:reopen` (`TRUST_SAFETY_ADMIN`) and genuinely new information                                                                                                                                                          |
| Form                                     | Free text up to 2 000 characters, plus up to 5 evidence attachments. Optional structured reason ("this isn't my content", "this is satire/commentary", "I have context you don't", "wrong person", "policy misapplied")                                                            |
| Cost                                     | None. No rate limit beyond one appeal per decision and 20 appeals per account per 30 days                                                                                                                                                                                          |
| Suspension of the action while appealing | The action stays in force during the appeal, **except** `CONTENT_REACH_LIMIT` on a first offence, which is suspended pending review because the harm of a wrong reach limit is real and the harm of pausing it is small. This asymmetry is deliberate and documented in the notice |

### 9.2 Who reviews

| Rule                           | Enforcement                                                                                                                                                                                                                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Never the original decider** | `NotOriginalDecider` at both assignment and decision time. Includes anyone in the original decider's management chain                                                                                                                                                                              |
| Seniority                      | Content-level appeals (rungs 2–5): `MODERATOR`. Account-level (6–8): `SENIOR_MODERATOR`. Bans, cluster enforcement, community removal, geo restriction (9–13): `SENIOR_MODERATOR` who did not participate, or `TRUST_SAFETY_ADMIN`                                                                 |
| Recusal                        | Any reviewer can recuse with one click and no explanation                                                                                                                                                                                                                                          |
| Fresh read required            | The appeal reviewer sees the evidence snapshot, the policy version in force **when the content was posted**, and the appellant's statement. The original reviewer's rationale is available but collapsed by default and marked as "one colleague's reading" — it should not anchor the second look |
| No quota pressure              | Appeal review has a lower pace expectation (§6.4) precisely because the whole point is care                                                                                                                                                                                                        |
| Escalation                     | An appeal reviewer who finds a systemic problem (a misread policy, a bad rule, a broken heuristic) can raise a `POLICY_DEFECT` ticket that goes to `TRUST_SAFETY_ADMIN` and is reviewed weekly                                                                                                     |

### 9.3 Outcomes

| Outcome      | Meaning                                          | Effects                                                                                                                                                                                                                                                                                                                                                                     |
| ------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UPHELD`     | The original decision was correct                | Action stands. Appellant told which rule and why their argument did not change the outcome, in specific terms — not a form letter. No further appeal on the same decision                                                                                                                                                                                                   |
| `OVERTURNED` | The original decision was wrong                  | Full reversal per §7 rung: action lifted, content restored with original timestamp, audience, and engagement, **strike expunged**, correction notice sent that says we got it wrong, trust level recomputed, reach restored. Counts toward the reversal-rate metric for the original decider (as a quality signal for coaching, never as a disciplinary trigger on its own) |
| `MODIFIED`   | Violation occurred, action was disproportionate  | Action reduced to the correct rung. Strike weight adjusted to the correct severity (never increased on appeal — an appeal can only help the appellant). Partial correction notice sent                                                                                                                                                                                      |
| `INVALID`    | Not appealable, outside the window, or duplicate | Explained with the reason and the deadline that was missed. Not counted as an uphold in quality metrics — it was never reviewed on the merits                                                                                                                                                                                                                               |

An appeal can **never** result in a heavier penalty than the original decision. If the appeal
reviewer notices a _different, more serious_ violation, they open a **new case** through the normal
pipeline rather than escalating the appealed decision. Otherwise appealing would be risky, and a
risky appeal is not a right.

### 9.4 Appeal SLAs and communication

| Action class                                 | Appeal SLA (p95)                            |
| -------------------------------------------- | ------------------------------------------- |
| `PERMANENT_BAN`, `TEMPORARY_SUSPENSION`      | 48 hours                                    |
| `FEATURE_RESTRICTION`                        | 72 hours                                    |
| Content-level (labels, reach limit, removal) | 7 days                                      |
| `COMMUNITY_*`, `GEO_RESTRICTION`             | 7 days                                      |
| Severity-5 category appeals                  | 48 hours, `TRUST_SAFETY_ADMIN` confirmation |

The appellant sees the state (`RECEIVED → IN_REVIEW → DECIDED`) and the SLA deadline in-product.
If we miss the SLA, the product says so — "we're late, and your appeal is still queued" — rather
than showing a stale "in review" with no context.

---

<a id="proactive-detection"></a>

## 10. Proactive detection

Labelled honestly. See also §1.3.

### 10.1 IMPLEMENTED NOW — deterministic heuristics only

**There is no machine-learning classifier in production. Nothing in this section is AI.**

| Mechanism                                       | What it actually does                                                                                                                                                                                                                                                                                               | Where                                                                          | What it feeds                                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| **Exact-hash media matching**                   | SHA-256 of the uploaded bytes compared against `moderation_known_bad_hash`, an **internally curated** list populated only by `moderation:hash-list:manage` (two-person approval) from content we ourselves confirmed and removed at severity 5. Byte-exact only: a single re-encode or one changed pixel defeats it | `media` worker on ingest; `moderation.domain.HashMatchService`                 | Content-only auto-removal + a mandatory human-confirmation case. Never an account action |
| **Duplicate and near-duplicate text detection** | SimHash-64 over normalised text (case-folded, NFKC, whitespace-collapsed, URLs canonicalised); Hamming distance ≤ 3 treated as near-duplicate across accounts in a rolling 24 h window                                                                                                                              | `posts`, `messaging` write paths; `moderation.domain.DuplicateContentDetector` | `duplicateContentSignal` in triage; spam rate throttling; cluster case creation          |
| **Rate and velocity heuristics**                | Fixed thresholds from `THREAT_MODEL.md` §9.3 and §7 on posting, commenting, following, messaging, uploading, reporting                                                                                                                                                                                              | `platform.ratelimit`                                                           | Throttling (technical), `PLATFORM_MANIPULATION` cases                                    |
| **Registration clustering**                     | Deterministic grouping on shared device id, IP /24, ASN, email domain, and client fingerprint tuple                                                                                                                                                                                                                 | `identity.domain.RegistrationClusterService`                                   | `accountRiskSignal`; enables `CLUSTER_ENFORCEMENT`                                       |
| **Link and domain reputation**                  | Allow/deny lists plus a locally-maintained reputation score from prior enforcement outcomes on that domain. URL shorteners resolved through `SafeHttpClient` before lookup. **No third-party threat-intelligence feed is integrated**                                                                               | `posts`, `messaging`; `moderation.domain.LinkReputationService`                | Link stripping, `MALWARE_OR_PHISHING_LINK` cases                                         |
| **Brigading detection**                         | Counts distinct actors notifying one target within a window, weighted by actor account age. Pure counting, fixed thresholds                                                                                                                                                                                         | `moderation.domain.BrigadingDetector`                                          | `HARASSMENT_BRIGADING` cases; victim-protective toggle                                   |
| **Block-evasion detection**                     | Joins new-account cluster signals against prior blocks by the contacted user                                                                                                                                                                                                                                        | `security.domain.BlockEvasionDetector`                                         | `HARASSMENT_BLOCK_EVASION` cases; pre-emptive block                                      |
| **Keyword deny-lists**                          | A small, human-curated list of terms that are unambiguous in context-free use (specific slurs, known scam phrasings). Matches **flag for review**; they never auto-remove and never auto-penalise, because context defeats keyword matching                                                                         | `moderation.domain.KeywordFlagService`                                         | Case creation at the reason's normal severity                                            |
| **Homoglyph / confusable-name detection**       | NFKC normalisation plus a confusable-skeleton comparison against verified and high-follower handles                                                                                                                                                                                                                 | `profiles.domain.ConfusableNameChecker`                                        | `IMPERSONATION` cases                                                                    |
| **Metadata heuristics**                         | New-account + outbound link + zero graph connection; first-message link; sudden follower spike; posting cadence outside human norms                                                                                                                                                                                 | `moderation.domain.MetadataHeuristics`                                         | Triage signals                                                                           |

Honest limitations of the above, in one place:

- Hash matching catches only re-uploads of the identical file. It is close to useless against a
  determined re-uploader, and calling it "detection of harmful content" would be misleading.
- Keyword lists have poor precision, are trivially evaded, and are biased toward the languages we
  wrote them in. They flag; they never act.
- Everything here is reactive to _patterns_, not to _meaning_. We cannot detect a novel harassment
  campaign expressed in fluent, non-repetitive language. Users reporting is our primary detection.

### 10.2 PLANNED — not built, not claimed, not in any product copy

| Capability                                                                                                     | Status                                                                                                            | Prerequisites before it may be described as existing                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Perceptual hash matching (PDQ/pHash) against an **external industry hash list** for child safety and terrorism | Planned, Phase 7                                                                                                  | Enrolment in the relevant hash-sharing programme; legal agreements; match-threshold tuning with a labelled evaluation set; mandatory human confirmation retained; false-positive appeal path                                                                |
| Text classifier for spam and scams                                                                             | Planned, Phase 7                                                                                                  | Labelled dataset from our own decisions; measured precision/recall per language; a documented threshold policy; classifier output as a _triage signal only_, never an enforcement decision; drift monitoring; per-language performance published internally |
| Text classifier for hate speech and harassment                                                                 | Planned, Phase 8 at the earliest                                                                                  | Everything above, plus a fairness evaluation across dialects and protected groups, plus an explicit decision that its output only _raises priority_ and never decides                                                                                       |
| Image classifier for nudity and graphic violence                                                               | Planned, Phase 8                                                                                                  | Same rigour; used to apply an interstitial pending human review, not to remove                                                                                                                                                                              |
| Automated enforcement on high-confidence spam                                                                  | Planned, Phase 8                                                                                                  | A measured false-positive rate below an agreed ceiling, an instant automatic-appeal path with a human within 24 h, disclosure in the notice that a decision was automated, and the disclosure obligations from `PRIVACY_MODEL.md` legal review item 7       |
| Cross-platform signal sharing                                                                                  | Not planned in Phase 1–8                                                                                          | Legal agreements and a privacy review                                                                                                                                                                                                                       |
| Automated translation in the review tool                                                                       | Planned, Phase 7                                                                                                  | Vendor review; reviewers must see the original alongside any translation and must be able to flag a bad translation                                                                                                                                         |
| Recidivism prediction                                                                                          | **Rejected for now.** Predicting future violations to justify present punishment is not a direction we are taking | —                                                                                                                                                                                                                                                           |

Governance: adding any model to production requires an entry in this table moving to §10.1, an
update to §1.3, a threat-model review, a privacy review, and a decision record. A model may not be
enabled by a feature flag alone.

---

<a id="moderator-access"></a>

## 11. Moderator access controls

### 11.1 Per-case-type data access

Least data per case. The reviewer sees what the case type declares and nothing more. Enforced by
`com.nexora.moderation.domain.CaseBoundDataAccessService`, which builds the case view from a
per-type field manifest (`moderation_case_type_manifest`) rather than from a generic user DTO.

| Case type                                        | Reviewer sees                                                                                                                                                                                                                 | Reviewer does NOT see                                                                                                                                                                                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content case (post, comment, story, short video) | The evidence snapshot (body, entities, audience value, media behind blur), author handle + display name + account age + trust level + active strike summary, aggregate reach, the report reasons and count, reporter _tokens_ | Author's email, phone, IP, birth date, exact location, DMs, other content not in the evidence window, reporter identities (unless `SENIOR_MODERATOR` with `reports:reporter:identity:read:case`), the author's private posts unrelated to the case |
| Account case (impersonation, CIB, spam network)  | Handle history, account age, trust level, strike history, registration cluster membership (as an opaque cluster id and size), public content list, aggregate behavioural counters                                             | Email, phone (unless `users:pii:read:case` with step-up for a case type that declares them), DMs, contact list, private content, payment data (none exists)                                                                                        |
| Minor-safety case                                | Everything in the content/account case plus the `ageBand` and the age-assurance signal that raised it                                                                                                                         | The exact birth date unless `admin:user:dob:correct` is in play with a separate audit event                                                                                                                                                        |
| Harassment case                                  | Evidence snapshot, the interaction history **between the two parties only** (mentions, comments, tags, follows, blocks — the specific interactions cited), both parties' account metadata                                     | Either party's unrelated content, either party's other conversations, either party's contact details                                                                                                                                               |
| Conversation (DM) case                           | **Only** the reported window (§11.2)                                                                                                                                                                                          | Anything outside the reported window, any other conversation, message content of non-reporting participants outside the window, attachments outside the window                                                                                     |
| Community case                                   | Community metadata, rules, the reported posts, the moderator roster, member count                                                                                                                                             | Individual member lists beyond the cited actors, member contact details, private community content unrelated to the report                                                                                                                         |
| Account-security case                            | Session list summary (device type, platform, approximate city, timestamps), login-event summary, MFA state                                                                                                                    | Full IP addresses (truncated to /24 by default; full IP requires `users:pii:read:case` with step-up), message content, content                                                                                                                     |
| IP / legal case                                  | The claimed content, the claim document, the rights-holder verification record                                                                                                                                                | The subject's PII beyond what the claim requires                                                                                                                                                                                                   |
| Appeal                                           | The evidence snapshot, the original decision and its rationale (collapsed), the appellant's statement and attachments, the policy version in force when the content was posted                                                | The original decider's identity is shown (accountability) but their performance history is not; no additional PII beyond the original case                                                                                                         |

### 11.2 Private messages — the strictest path

**Rule: a moderator can see message content only when a participant of that specific conversation
reports that specific conversation, and only the reported window.**

Every one of these conditions must hold, and each is a separate guard
(`RBAC_MATRIX.md` §6.4):

| Condition                                                                                                                                        | Guard                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| The permission is held (`MODERATOR`+ only; `SUPPORT` never; `ADMIN` never; **`SUPER_ADMIN` never**)                                              | `moderation:message:read:case` |
| The case originated from a user report whose target was a **conversation**, not an account or a post                                             | `CaseFromParticipantReport`    |
| The reporter was a participant of **that** conversation at report time                                                                           | `CaseFromParticipantReport`    |
| The case is assigned to this reviewer, with a live lock                                                                                          | `CaseAssignedToActor`          |
| Only messages inside the evidence window are returned                                                                                            | `CaseEvidenceWindow`           |
| The reviewer re-authenticated within 15 minutes                                                                                                  | `StepUpRecent(15m)`            |
| A justification of ≥ 20 characters is supplied                                                                                                   | `JustificationProvided`        |
| An audit event is written in the same transaction, recording the conversation id, the message id range, the message count, and the window bounds | `AuditRequired`                |
| Attachments render blurred; each reveal is a separate audit event                                                                                | `BlurByDefault`                |

**The reported window.** When a participant reports a conversation, the client submits the
`anchorMessageId` they are reporting. The server computes:

```
evidenceFrom = min(anchor.createdAt - 24 hours, first message of the conversation)
evidenceTo   = min(anchor.createdAt + 1 hour,  report submission time)
messageCap   = 50 messages centred on the anchor
```

- The window is **fixed at case creation** and stored on the case. It cannot be widened by the
  reviewer.
- Widening requires `TRUST_SAFETY_ADMIN` approval with a written reason, creates a new evidence
  record, and is a separate audit event. It is capped at 7 days and 200 messages, and it is
  reported in the monthly access review with the count of widenings.
- Messages sent **after** the report are not included. A conversation report is not a wiretap.
- If the conversation is a group, messages from participants other than the reporter and the
  reported party are included only where they fall inside the window and are necessary for context;
  the manifest marks them as third-party and the reviewer is told they belong to people who did not
  report.
- Requesting a message id outside the window is not a `403` — it is a **security event** that pages
  the on-call, because the only way to construct such a request is to try.

**What no path provides**

- No endpoint returns a conversation the reporter was not part of.
- No endpoint returns "all messages by user X".
- No endpoint searches message content across users.
- Analytics cannot join to `messaging_*` (`NoJoinToIdentity`).
- There is no bulk export of message content for any role.
- `SUPER_ADMIN` break-glass explicitly cannot read messages (`RBAC_MATRIX.md` §5.3).

### 11.3 How it is enforced and audited

| Layer             | Mechanism                                                                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permission        | RBAC set excludes it for `SUPPORT`, `ANALYST`, `OPERATIONS_ADMIN`, `ADMIN`, `SUPER_ADMIN`, and every service account                                                                                                                                                                         |
| Guards            | The nine conditions above, evaluated server-side, each independently tested                                                                                                                                                                                                                  |
| Data shaping      | The case view is built from the case-type manifest; there is no generic "get user" call in the moderation tool that could over-return. `ModerationViewFieldManifestTest` asserts the response records contain no field absent from the manifest                                              |
| Transport         | Message content is returned only to the admin app origin, `Cache-Control: no-store`, never in a URL, never in a log                                                                                                                                                                          |
| Audit             | Every read: actor, case, conversation, message id range, count, window, justification, timestamp, request id. Every attachment reveal separately                                                                                                                                             |
| Monitoring        | Real-time page if a request falls outside the window; daily report of all message reads; weekly report of window widenings; monthly 100 % review of message-access events by the T&S lead (volume is low enough for full review, and if it stops being low enough that is itself the signal) |
| Anomaly detection | `StaffAccessAnomalyDetector` flags reviewers whose message-read volume, distinct-conversation count, or reveal rate is an outlier against their peers                                                                                                                                        |
| Retention         | Message-access audit events: 3 years (`RBAC_MATRIX.md` §7)                                                                                                                                                                                                                                   |
| Test              | `CaseBoundMessageAccessTest` asserts each of the nine conditions independently blocks access, that `SUPER_ADMIN` is denied, that out-of-window ids raise a security event, and that widening requires `TRUST_SAFETY_ADMIN`                                                                   |

### 11.4 What reviewers are told

The review tool states, on the case view for every DM case: _"You are seeing a 25-hour window of
this conversation because [handle] reported it. This access is logged with your name and your
stated reason. Reading outside this window is not possible and attempts are reported."_
Clarity about being watched is a feature, not a threat — it protects reviewers from pressure to
over-reach as much as it protects users.

### 11.5 Staff browse, lookup and staff-raised cases (IMPLEMENTED)

`moderation.web.ModerationConsoleController`, backed by `ModerationBrowseService`, `StaffCaseService` and
`StaffTargetResolver`. Routes and shapes are in `API_SPEC.md` §2.13.

| Surface                                              | Permission                                                                                                                     | What it withholds                                                                                                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Report browser `GET /moderation/reports`             | `reports:report:read:any`                                                                                                      | Reporter id and reporter text — neither column is selected. Same rule as the case view (§11.1: reporter identities need `reports:reporter:identity:read:case`, case-bound, `SENIOR_MODERATOR`+)                |
| Decision list `GET /moderation/decisions`            | `moderation:case:read`                                                                                                         | Rationale. The deciding reviewer on others' decisions, and filtering by a colleague, unless the caller holds `audit:log:search` — the list must not become the audit search `MODERATOR` is deliberately denied |
| Cases by target `GET /moderation/cases`              | `moderation:case:read`                                                                                                         | —                                                                                                                                                                                                              |
| Content lookup `GET /moderation/content/{type}/{id}` | `posts:post:read:case` + justification header (+ `pages:page:read` / `communities:community:read` / `admin:user:read` by type) | Messages — always `403`. An account target shows handle, display name, state and staff flag only; no age band, region or contact point                                                                         |
| Content browser `GET /moderation/content/{type}`     | `posts:post:read:case` + justification header (+ `pages:page:read` / `communities:community:read` for those types)             | Every body, caption, story text, page/community name and description, media and contact point — rows are metadata only; messages, accounts and media assets are not browsable                                  |
| Staff-raised case `POST /moderation/cases`           | `moderation:case:create` (`MODERATOR`, `SENIOR_MODERATOR`, `TRUST_SAFETY_ADMIN`)                                               | Messages — always `403`: a staff-raised case has no participant and so no evidence window                                                                                                                      |

Rules common to all six:

- **Exclusions in the predicate.** Specialist queues the caller's roles do not admit and their wellbeing opt-outs
  (§6.5) are excluded in SQL, including for counts and for the open-case list on a content snapshot. An opted-out
  reviewer never sees a report, decision or case in that category on these surfaces either.
- **Audited by the handler, in the transaction.** Each writes its own `security_audit_event` row through
  `AuditRecorder` (`Propagation.MANDATORY`): the filters for a list; the target, owner, fields shown and the
  justification for a content read (`fields_accessed` populated); the note and routing for a staff-raised case. A
  failed audit write fails the request.
- **Keyset pagination only.** `(created_at DESC, id DESC)` with a signed, viewer-bound cursor carrying the full
  timestamp. Indexes in `V1040`.

**Staff-raised cases enter the ordinary pipeline.** `source_type = STAFF_RAISED`, the reason's policy routes and
scores it (reporter credibility held neutral at 0.5 — "raised by staff" does not outrank user reports of the same
content), immediate-escalation reasons get `PENDING_REVIEW` containment exactly as §3.1 intake does, and the case is
claimed and decided through the normal claim → `POST /moderation/cases/{id}/decision` path with every guard in §6.3
and the two-person control in §7. One open case per target: a request for a target that already has one returns it
(`200`, `created: false`) and attaches the staff note, under the same row lock report intake uses. Severity can be
raised above the reason's policy value, re-routing the case, and never lowered.

**The content lookup is case-agnostic, and that is why it is narrow.** It exists so a reviewer can look at what a
ticket, an appeal or a colleague names without opening a case first. It is the one staff read of content outside a
case, so it requires a stated reason, records exactly which fields were shown, and cannot reach messages at all.

The lookup also resolves `SHORT_VIDEO` (to its companion post, with the video's own facts) and `MEDIA` (the asset's
upload facts, behind `media:asset:read:case`); both are lookup-only, and a case is opened on the post. Every snapshot
carries its **context** — a comment's post, the comment it replies to and its thread depth; a repost's original — and
the target's own **media** as short-lived signed URLs, rendered only for a caller holding `media:asset:read:case`
(otherwise the snapshot says media was withheld). The console blurs media until the reviewer asks to see it; that
unblur happens in the browser and is not a separate audit event — the snapshot read that minted the URLs is, with
`media` in its `fields_accessed`. The case page uses this same read for its "reported content" panel, with a reason
that names the case.

**The content browser lists metadata and nothing else.** `GET /moderation/content/{type}` (`ContentBrowseService`)
lists posts, comments, short videos, stories, pages and communities newest first, in every audience and state,
deleted included — the rows the product's own reads deliberately hide are the ones a sweep needs. Each owning module
exposes a narrow `*StaffListing` port in its `api` package that returns ids, owner, time, state, audience, kind and
(for pages and communities) slug; no body, caption, story text, name, description or media id crosses it, which a
unit test asserts over every row record. Moderation joins its own facts per batch — active safety labels, live
report count and the newest open case, the last two with the caller's queue and opt-out exclusions in SQL
(`ContentBrowseStore`) — and the owner's handle from `AccountDirectory`. A short video's facts are its companion
post's, because that is what users report and where the case and label live. Reading a row is the lookup above,
with its own justification and field-level audit; opening a case is `POST /moderation/cases` on the row's
`caseTarget`.

- **Gate and audit.** The lookup's permission and justification header (plus `pages:page:read` /
  `communities:community:read` for those tabs), because reaching every audience and state is the same kind of
  access. One `moderation.content.listed` row per page, in the transaction: type, filters, first/next page, rows
  returned and scanned, the justification — no content ids, since the row records the question, not the answer.
- **Filters.** State (per type: a stored state or a derived one such as a story's `EXPIRED` / `ARCHIVED` or a
  community's `QUARANTINED`), owner and a creation date range are applied by the owning module in SQL.
  "Has an open case" and "labelled" are moderation's facts and applied after the join, with a 500-row scan budget
  per page: when it runs out first, the page is returned short with `scanLimited` and a cursor after the last row
  scanned, so "nothing more" and "nothing found yet" are distinguishable.
- **Keyset.** `(created_at DESC, id DESC)`, signed cursor bound to the caller and the whole filter set. Posts,
  comments and short videos use their `V1069` `created_at` indexes (and the author-led ones for an owner filter);
  stories, pages and communities got full `(created_at DESC, id DESC)` indexes in `V1081`.
- **Not browsable.** Messages (`403`, as everywhere here), accounts and media assets (lookup-only).

### 11.6 Case work: queue filters, notes and case-bound message reads (IMPLEMENTED)

`ModerationController.peek`, `ModerationCaseWorkController`; `QueueBrowseService`, `CaseNoteService`,
`CaseMessageService`. Routes and shapes in `API_SPEC.md` §2.13. Every per-case route goes through
`CaseService.readable`, so the queue-role and wellbeing opt-out checks are the same everywhere.

- **Server-side queue filters.** `GET /moderation/queues/{name}/cases` filters in SQL (minimum severity, reason,
  target type, subject language, subject country, past-SLA / escalated) and pages by a signed keyset cursor in
  claim order. Country and language are copied onto the case from the subject's own declared settings when it is
  opened (`V1067`, `SubjectLocale`) — a snapshot, so routing does not change mid-review; cases opened earlier carry
  neither. The country filter needs `users:pii:read:case` and is audited, because a matching case is an answer
  about the subject's country; neither value is returned in a `CaseSummary`.
- **Reviewer notes.** Attributed, visible to anybody who can read the case and never to the subject or a reporter.
  Append-only in the database (`V1066`: `INSERT_ONLY` for the application role, an always-raising `BEFORE UPDATE`
  trigger): a note is what a reviewer knew at the time, and a correction is a new note. Adding one is audited with
  its length, not its text.
- **Reports against an account.** `GET /moderation/reports?subjectUserId=` — the account screen's panel, loaded on
  request because it is an audited list read. Metadata only, like the unfiltered browser.
- **Case-bound message reads** — see below.

**`GET /moderation/cases/{id}/messages`, against §11.2's conditions.** What the implementation enforces, and where it
differs from the full design:

| §11.2 condition                          | As implemented                                                                                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permission held                          | `moderation:message:read:case` on the route; `SUPER_ADMIN` never holds it                                                                                                                                     |
| Case from a participant report           | Target `MESSAGE` (or `CONVERSATION` with a reported anchor), `source_type = USER_REPORT`, at least one report on the case. Any other case is `403` — the refusal is about the type                            |
| Case assigned to the reader, live lock   | Assignee is the caller and the lock has not expired, else `403 CASE_NOT_ASSIGNED`                                                                                                                             |
| Only messages inside the window          | The reported message plus at most `nexora.moderation.message-context-window` around it (default 5: 3 before, 2 after; each side ≤ 5), within 24 h before / 1 h after it and **never after the latest report** |
| Step-up within 15 minutes                | `stepUpMinutes = 15` on the route                                                                                                                                                                             |
| Justification ≥ 20 characters            | `requiresJustification` on the route; the console pre-fills a reason naming the case                                                                                                                          |
| Audit in the same transaction            | `moderation.case.messages.read`: conversation, anchor, first/last message id, count, window bounds, configured window, justification. A failed write returns nothing                                          |
| Attachments blurred, each reveal audited | **Not implemented**: attachments are not returned at all; a media-only message says so                                                                                                                        |

The window is narrower than the stored evidence window (`messaging_conversation_report`, 50 messages over 25 hours),
on purpose: a reviewer sees the reported message and its immediate neighbours, and nothing a request can change
widens it. Only the subject's messages carry a sender id; every other sender is `OTHER_n`, because in a one-to-one
conversation the other participant is the reporter and a reviewer must never learn who reported. The response is
`Cache-Control: no-store`, and the console keeps it in component state only.

---

<a id="audit-log"></a>

## 12. Immutable audit log

One log for the whole platform: `security_audit_event`, owned by the `security` module
(`com.nexora.security.api.AuditEventWriter`). Moderation writes to it; it is not a moderation-only
table. Threat-model reference: T-23.

### 12.1 Schema

```sql
CREATE TABLE security_audit_event (
    id                uuid        PRIMARY KEY,          -- UUIDv7, time-ordered
    occurred_at       timestamptz NOT NULL,
    shard_key         smallint    NOT NULL,             -- hash(actor_id) % 16, for chain parallelism
    sequence_no       bigint      NOT NULL,             -- monotonic within shard_key

    actor_id          uuid        NOT NULL,             -- staff or user; system actions use a
                                                        -- reserved system actor uuid
    actor_roles       text[]      NOT NULL,             -- roles held AT THE TIME of the action
    actor_type        text        NOT NULL,             -- USER | STAFF | SERVICE | SYSTEM
    session_id        uuid            NULL,
    break_glass_id    uuid            NULL,             -- set for break-glass sessions
    source_ip         inet            NULL,             -- truncated per PRIVACY_MODEL retention
    user_agent        text            NULL,
    request_id        text        NOT NULL,             -- X-Request-Id, joins to app logs
    correlation_id    text            NULL,

    action            text        NOT NULL,             -- the permission string, e.g.
                                                        -- 'moderation:message:read:case'
    outcome           text        NOT NULL,             -- ALLOWED | DENIED | FAILED
    denial_reason     text            NULL,

    target_type       text            NULL,             -- USER | POST | CONVERSATION | CASE | ...
    target_id         uuid            NULL,
    target_user_id    uuid            NULL,             -- resolved subject, for "who looked at whom"
    case_id           uuid            NULL,
    fields_accessed   text[]          NULL,             -- exact field names read
    record_count      integer         NULL,             -- how many records were returned
    evidence_from     timestamptz     NULL,
    evidence_to       timestamptz     NULL,

    justification     text            NULL,             -- >= 20 chars where required
    approver_id       uuid            NULL,             -- two-person rule
    policy_version    integer         NULL,
    before_state      jsonb           NULL,             -- redacted through platform.logging.Redactor
    after_state       jsonb           NULL,

    prev_hash         bytea       NOT NULL,             -- rowHash of the previous row in this shard
    row_hash          bytea       NOT NULL,             -- sha256(canonical serialization of all
                                                        -- preceding columns || prev_hash)
    schema_version    integer     NOT NULL DEFAULT 1,

    UNIQUE (shard_key, sequence_no)
);

CREATE INDEX ON security_audit_event (actor_id, occurred_at DESC);
CREATE INDEX ON security_audit_event (target_user_id, occurred_at DESC);
CREATE INDEX ON security_audit_event (case_id);
CREATE INDEX ON security_audit_event (action, occurred_at DESC);
```

### 12.2 Append-only guarantee

Four independent layers, because one is not enough:

| Layer                      | Mechanism                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. **Grants**              | The application DB role holds `INSERT` and `SELECT` only. No `UPDATE`, `DELETE`, or `TRUNCATE`. The migration role can create the table but the app role can never alter it                                                                                                                                                                                        |
| 2. **Trigger**             | `BEFORE UPDATE OR DELETE ON security_audit_event` raises `insufficient_privilege` unconditionally, so even a mistakenly-granted role cannot modify a row. `TRUNCATE` is blocked by a statement trigger                                                                                                                                                             |
| 3. **Hash chain**          | Each row carries `prev_hash` (the previous row's `row_hash` within its shard) and `row_hash = SHA-256(canonical(columns) ‖ prev_hash)`. Sharding by `hash(actor_id) % 16` allows concurrent inserts without a global lock while keeping each chain strictly ordered by `sequence_no`. Removing or editing any row breaks its shard's chain from that point forward |
| 4. **Off-account archive** | `AuditArchiveWorker` seals hourly batches (rows + chain head + a batch signature) and writes them to an S3 bucket **in a separate AWS account** with Object Lock in compliance mode for 400 days. Compliance mode means the objects cannot be deleted or shortened by anyone, including the account root and `SUPER_ADMIN`. That is the design intent              |

**Verification.** `AuditChainVerifierWorker` runs daily over the last 48 hours and weekly over the
full retained range: it recomputes every `row_hash`, checks chain continuity per shard, checks
`sequence_no` has no gaps, and reconciles the database against the sealed archive. Any mismatch
pages Security immediately and is a **SEV1 candidate** (`THREAT_MODEL.md` §10.1) — a broken audit
chain means either a bug or an active attempt to hide something, and both need immediate attention.

**Writes are transactional.** `AuditRequired` (`RBAC_MATRIX.md` §6.4) is a post-condition
interceptor: if the audit row was not inserted in the same transaction as the action, the
transaction rolls back and the response is `500 AUDIT_WRITE_FAILED`. There is no best-effort audit
path and no async buffer that could lose events.

**Reads are audited.** `audit:log:read` and `audit:log:search` themselves write audit events.
Recursive reads are rate-limited so the log cannot be turned into a self-referential flood.

### 12.3 What is recorded

- Every privileged action in `RBAC_MATRIX.md` §7 — the authoritative list.
- Every case action: creation, claim, release, reassignment, note, escalation, decision, reversal.
- Every case-bound read, with `fields_accessed` and `record_count`.
- Every enforcement application, expiry, and reversal.
- Every appeal action.
- Every policy, queue, hash-list, and weight change with a full before/after diff.
- Every role grant/revoke, staff account change, and break-glass session.
- Every **denied** privileged attempt, with the denial reason. Denials are often the most
  interesting rows in the table.
- Automated actions taken by deterministic rules, with `actor_type = SYSTEM` and the rule name in
  `action`, so a user asking "who removed my post" gets a truthful answer: a rule, named, with a
  human confirmation case attached.

### 12.4 Retention and access

| Aspect           | Rule                                                                                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retention        | 3 years for product/moderation actions; 7 years for role, staff, break-glass, legal-hold, secret, and data-request actions (`RBAC_MATRIX.md` §7). Archive: 400 days independently, unmodifiable          |
| Who can read     | `audit:log:read` / `:search`: `TRUST_SAFETY_ADMIN`, `ADMIN`; `SENIOR_MODERATOR` limited to moderation-domain events in their team's scope. Export requires two-person approval                           |
| User self-access | `audit:log:read:own-actions` — any user can read their own action trail. Staff can read their own trail, which means a reviewer can always see exactly what was recorded about them                      |
| Deletion         | Rows past their retention horizon are deleted by `AuditRetentionWorker` **only after** archive presence is confirmed. Nothing else deletes from this table, ever                                         |
| Deleted users    | The `target_user_id` of a deleted user is mapped through the tombstone pseudonym at read time (`PRIVACY_MODEL.md` §6.2 step 8). **The audit row itself is never rewritten** — that would break the chain |
| Staff data       | Audit rows are personal data about staff. That is on the privacy legal-review list (item 18) and staff are told at onboarding, in writing, exactly what is logged about them                             |

---

## 13. Transparency reporting

Published half-yearly at `/transparency`, generated from `moderation_decision`,
`moderation_appeal`, and `moderation_report` by `TransparencyReportWorker` and published with
`moderation:transparency:publish` (`TRUST_SAFETY_ADMIN`).

### 13.1 Metrics we publish

| Metric                                   | Breakdown                                                                                                                                                     | Notes                                                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Reports received                         | By reason category, by surface (post/comment/story/message/account/community), by region                                                                      | Distinct reports, not distinct reporters                                                            |
| Cases created                            | By reason, by severity                                                                                                                                        | Shows the dedupe ratio against reports                                                              |
| Actioned rate                            | Share of cases resulting in any action above `EDUCATIONAL_NOTICE`, by reason                                                                                  | Published with the denominator, so it is interpretable                                              |
| Enforcement actions                      | Count by ladder rung and by reason                                                                                                                            | Every rung listed, including the light ones                                                         |
| Content removed                          | By reason, by content type                                                                                                                                    |                                                                                                     |
| Accounts restricted / suspended / banned | By reason, by duration band                                                                                                                                   |                                                                                                     |
| Communities quarantined / removed        | Count and reason                                                                                                                                              |                                                                                                     |
| Median and p95 time to action            | By severity band                                                                                                                                              | Same measurement as the internal SLA, so we cannot publish a flattering variant                     |
| SLA attainment                           | Share of cases decided within the published SLA, by queue                                                                                                     | Published even when it is bad. A missed SLA published is a commitment; a missed SLA hidden is a lie |
| Appeals received                         | By action class                                                                                                                                               |                                                                                                     |
| Appeal outcomes                          | Upheld / overturned / modified / invalid, by action class                                                                                                     |                                                                                                     |
| **Reversal rate on appeal**              | By action class and by reason                                                                                                                                 | Our own error rate, published. This is the number that keeps the system honest                      |
| Proactive vs reactive detection          | Share of cases opened by a system heuristic vs a user report, with an explicit note that the heuristics are deterministic rules and **not** classifiers or AI | Prevents the common misreading of "proactive detection rate" as AI capability                       |
| Legal removal requests                   | Count by requesting country and legal basis, actioned vs declined                                                                                             |                                                                                                     |
| Law-enforcement / child-safety referrals | Count only, no details                                                                                                                                        |                                                                                                     |
| Government data requests                 | Count by country, share where data was produced                                                                                                               |                                                                                                     |
| Automated actions                        | Count by rule name, with the human-confirmation rate                                                                                                          | Currently limited to the deterministic rules in §10.1                                               |
| Reviewer headcount and language coverage | Ranges, by language                                                                                                                                           | Honest about our capacity limits                                                                    |
| Known gaps                               | A written section stating what we do **not** detect (no classifiers, no perceptual matching, no external hash lists, self-declared age only)                  | Non-negotiable section. If §1.3 changes, this changes                                               |

### 13.2 Rules

- **No metric is published without its denominator.** "We removed 40 000 posts" without "out of
  X reports and Y cases" is marketing, not transparency.
- The reversal rate and SLA attainment are published even when unflattering.
- No individual user, reviewer, or piece of content is identifiable in the report; all counts are
  suppressed below a bucket size of 25 and the suppression is marked, not silently dropped.
- The report states the exact query definitions and the date range so numbers are reproducible
  period over period.

### 13.3 What is implemented today

The first cut of §13.1, generated on demand rather than by a worker. Routes are in `API_SPEC.md` §2.13.

- **Flow.** `TRUST_SAFETY_ADMIN` or `ADMIN` generates a draft for a completed period (any length up to 366 days;
  both dates inclusive, UTC) — `POST /api/v1/admin/transparency-reports`, audited. The snapshot is stored in
  `moderation_transparency_report` (V1043) and never recomputed; publishing is a second, audited call, after which
  `/api/v1/transparency/reports` serves it anonymously. Regenerating makes a new draft. The permission is
  `admin:transparency-report:write`, not the `moderation:transparency:publish` planned above: the report is
  aggregate-only, and `ADMIN` must be able to publish without holding any `moderation:` permission.
- **Metrics, and their exact definitions.** All windows are `[periodStart, periodEnd + 1 day)`.
  - Reports received: `moderation_report` by `created_at`, by `reason`.
  - Cases opened: `moderation_case` by `created_at`, by `source_type` (so proactive vs reactive is visible).
  - Decisions: `moderation_decision` by `created_at`, by `action` and, separately, by the case's `reason`; plus how
    many have since been reversed. The cross-tab is not published — it multiplies the small cells.
  - Appeals: filed (`created_at`), decided and by outcome (`decided_at`), overturned.
  - Median time to decision: `decided_at - created_at` over cases decided in the window; withheld when fewer than
    10 were decided.
  - Geo-restrictions: `GEO_RESTRICTION` decisions, and those on a `LEGAL_NOTICE` case or a
    `LEGAL_REMOVAL_REQUEST`. Counted from decisions rather than `GEO_BLOCKED` labels, because a label is changed in
    place by a later decision and a label count undercounts.
- **Suppression.** k = 10 (the product brief's number; §13.2's 25 is the target once volumes allow it). Every cell
  below k — zero included — is the string `"<10"`, and a suppressed cell never holds its value in memory, so it
  cannot be serialised by accident. Every known category is listed, empty ones included. When a breakdown has
  exactly one suppressed cell under a published total, the smallest published cell is suppressed too, so
  subtraction yields a sum of two cells rather than the hidden one. `TransparencyReportCompilerTest` pins all of
  this.
- **Not yet.** Surface, region, severity band, p95, SLA attainment, referrals, government data requests, automated
  actions, headcount and the known-gaps section from §13.1.
- Corrections to a published report are issued as an amendment with a changelog, never as a silent
  edit.
- Statutory reporting obligations (EU DSA, UK OSA, India) are on the privacy legal-review list
  (item 10); this report is designed to be a superset of what we expect to owe, but counsel confirms
  the obligations.

---

## 14. Metrics and quality

Internal, reviewed weekly by the T&S lead and monthly with Engineering.

### 14.1 Operational health

| Metric                             | Definition                                                                        | Target                                                         | Alert                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Time to first decision (p50 / p95) | Case creation → first decision, per queue                                         | Per §6.1 SLA                                                   | p95 > SLA for 2 consecutive hours pages the T&S on-call                                  |
| SLA attainment                     | Share of cases decided within SLA, per queue, rolling 7 days                      | ≥ 95 % for `SEV_CRITICAL` and `MINOR_SAFETY`; ≥ 90 % elsewhere | Below target for 3 consecutive days escalates to the T&S lead                            |
| Backlog depth                      | Open, unassigned cases per queue                                                  | `SEV_CRITICAL` = 0 sustained; others below the staffing model  | `SEV_CRITICAL` > 0 for 10 min pages                                                      |
| **Backlog age**                    | Age of the oldest unassigned case per queue, p95 and max                          | Max < 50 % of the queue SLA                                    | Oldest case past 80 % of SLA pages; past SLA is a SEV3                                   |
| Queue starvation                   | Share of cases decided in FIFO-violating order beyond the priority model's intent | Monitored, not targeted                                        | A case older than 3× the queue SLA is force-promoted to the head                         |
| Assignment contention              | Claim attempts returning zero rows / total attempts                               | < 5 %                                                          | Above 20 % suggests too many reviewers on too few cases                                  |
| Stale-lock rate                    | Locks expiring without a decision / total claims                                  | < 10 %                                                         | Above 25 % suggests the lock window or the tooling is wrong, not that reviewers are slow |
| Reopened-case rate                 | Cases reopened after closure / closed cases                                       | < 2 %                                                          |                                                                                          |
| Report-to-case ratio               | Reports / cases created                                                           | Tracked for dedupe efficiency                                  | A sudden change indicates a campaign or a dedupe bug                                     |

### 14.2 Decision quality

| Metric                                           | Definition                                                                                                                                                            | Target                                      | Use                                                                                                                                                                                            |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Reviewer agreement (inter-rater reliability)** | On the `QUALITY_SAMPLE` queue: two reviewers independently decide the same case blind to each other. Reported as raw agreement **and Cohen's κ**, per reason category | κ ≥ 0.70 overall; κ ≥ 0.80 for severity 4–5 | κ below target for a category means the **policy is ambiguous**, not that reviewers are bad. Triggers a policy-clarity review, and often a rule rewrite                                        |
| **Reversal rate on appeal**                      | Overturned + modified appeals / appealed decisions, per reason and per decider                                                                                        | < 8 % overall; < 5 % for severity 4–5       | Aggregate rate drives policy and training work. Per-decider rate is a **coaching** input reviewed by the lead in context, explicitly not a disciplinary trigger on its own and never a ranking |
| Appeal rate                                      | Appeals / appealable decisions, per action class                                                                                                                      | Monitored                                   | A high appeal rate with a low reversal rate means our notices are unclear; a high reversal rate means our decisions are wrong. The two readings imply different fixes                          |
| Sample audit accuracy                            | Share of sampled decisions a senior reviewer judges correct                                                                                                           | ≥ 95 %                                      |                                                                                                                                                                                                |
| Policy-citation completeness                     | Share of decisions with a specific rule cited (not a category)                                                                                                        | 100 %                                       | Below 100 % is a tooling bug; the decision form requires it                                                                                                                                    |
| Notice quality                                   | Share of notices naming the rule, the content, the duration, and the appeal route                                                                                     | 100 %                                       | Asserted by `EnforcementNoticeContentTest`                                                                                                                                                     |
| False-positive cost proxy                        | Overturned actions weighted by their severity rung                                                                                                                    | Tracked, reduced quarter over quarter       | Makes a wrongly-overturned ban count much more than an overturned label                                                                                                                        |
| Time-to-reversal                                 | Overturn decision → action actually lifted                                                                                                                            | < 5 minutes p95                             | A reversal that takes a day is not a reversal                                                                                                                                                  |

### 14.3 Reviewer wellbeing (measured, never used punitively)

| Metric                                    | Purpose                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| Graphic-item reveals per reviewer per day | Staffing and rotation input; hard ceiling 150 (§6.5)                      |
| Continuous time in graphic queues         | Enforce the 2-hour rotation                                               |
| Break compliance                          | Confirm mandatory breaks are actually taken, not skipped under pressure   |
| Category opt-out counts (aggregate only)  | Staffing model input. **Never attributed to an individual in any report** |
| Voluntary release rate                    | Health signal for the queue and the tooling, not for the person           |
| Attrition and tenure in T&S roles         | The most honest long-run wellbeing metric we have                         |

Throughput denominators exclude mandatory breaks, wellbeing check-ins, and time on severity-5 cases,
so taking care never looks like underperformance.

### 14.4 Instrumentation

| Signal                  | Source                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Case lifecycle timings  | `moderation_case` state-transition timestamps                                                                         |
| Decisions and reversals | `moderation_decision`, `moderation_appeal`                                                                            |
| Access and reveals      | `security_audit_event` (`fields_accessed`, reveal events)                                                             |
| Queue depth and age     | Micrometer gauges → Prometheus → Grafana dashboard `moderation-ops`                                                   |
| SLA attainment          | Derived nightly into `moderation_sla_daily` so the transparency report and the internal dashboard read the same table |
| Agreement               | `moderation_quality_sample` pairs                                                                                     |

---

## 15. Verification

| Requirement                                                          | Test                                                                                                                 |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Taxonomy in §2 matches the `ReportReason` enum, severities, and SLAs | `backend/api/src/test/java/com/nexora/moderation/PolicyTaxonomyCatalogueTest.java` (parses this document's §2 table) |
| Child safety and terrorism always bypass the queue and page          | `ImmediateEscalationTest`                                                                                            |
| Triage scoring is deterministic and matches the worked examples      | `TriageScorerTest` (golden fixtures including §4.3)                                                                  |
| Routing is deterministic and total over (reason × severity × flags)  | `QueueRouterTest`                                                                                                    |
| Two moderators can never hold the same case                          | `CaseAssignmentConcurrencyTest` (200 concurrent claimers, asserts exactly one winner per case)                       |
| Expired locks return cases without losing priority                   | `CaseLockExpiryTest`                                                                                                 |
| Wellbeing opt-outs are honoured in the claim predicate               | `WellbeingOptOutClaimTest`                                                                                           |
| Review-rate ceilings are enforced                                    | `ReviewRateCeilingTest`                                                                                              |
| Action ceilings per role                                             | `ActionWithinRoleCeilingTest`                                                                                        |
| Every enforcement action produces a compliant notice                 | `EnforcementNoticeContentTest`                                                                                       |
| Reversal restores content, expunges strikes, and lifts actions       | `EnforcementReversalTest`                                                                                            |
| Strike decay math                                                    | `StrikeDecayTest` (property test over issue dates and severities)                                                    |
| Appeal cannot be decided by the original decider or their chain      | `NotOriginalDeciderGuardTest`                                                                                        |
| Appeal cannot increase a penalty                                     | `AppealCannotEscalateTest`                                                                                           |
| DM access requires all nine conditions; `SUPER_ADMIN` denied         | `CaseBoundMessageAccessTest`                                                                                         |
| Out-of-window message requests raise a security event                | `EvidenceWindowViolationTest`                                                                                        |
| Case views contain no field outside the case-type manifest           | `ModerationViewFieldManifestTest`                                                                                    |
| Audit log rejects UPDATE and DELETE                                  | `AuditAppendOnlyTest`                                                                                                |
| Hash chain detects tampering                                         | `AuditHashChainTest`                                                                                                 |
| Every privileged moderation action writes an audit event             | `AuditCoverageForPrivilegedReadsTest`                                                                                |
| No AI/ML claim in any user-facing copy                               | `scripts/verify.sh` forbidden-phrase check                                                                           |
| Transparency report queries are reproducible                         | `TransparencyReportWorkerTest` (golden dataset → golden output)                                                      |

---

## 16. Change log

| Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-08-27 | Initial baseline: 32-reason taxonomy with severity/SLA/auto-action/escalation, immediate-escalation path for child safety and terrorism, 10-signal deterministic triage formula with worked examples, 12 queues with SQL-level exclusive locking, 15-rung enforcement ladder, weighted strike model with decay, appeals with `NotOriginalDecider`, honest IMPLEMENTED-NOW vs PLANNED detection split (no classifiers in production), case-type data manifests, nine-condition DM access path, hash-chained append-only audit log, transparency metric list, quality metrics including Cohen's κ and reversal rate |
| 2026-09-18 | §11.5: staff report browser, decision list, cases-by-target, case-agnostic content lookup (messages refused) and staff-raised cases (`moderation:case:create`, `STAFF_RAISED`, idempotent per target), all audited in-transaction and keyset-paged with queue and opt-out exclusions in SQL.                                                                                                                                                                                                                                                                                                                      |
| 2026-09-29 | §11.5: staff content browser `GET /moderation/content/{type}` over posts, comments, short videos, stories, pages and communities — metadata rows only through per-module `*StaffListing` ports, moderation facts joined with exclusions in SQL, bounded scan for open-case/labelled filters, audited per page as `moderation.content.listed`; `V1081` indexes.                                                                                                                                                                                                                                                    |
