# Nexora — Legal review register

> **Engineering document, not legal advice.** Every item below **requires legal review** by qualified counsel for
> the market concerned. Nothing here states, implies or should be quoted as a claim that Nexora complies with any
> law. Where this file describes what the product does, it describes engineering behaviour so counsel can assess
> it; the assessment is counsel's.
>
> The privacy-specific blocking list is `PRIVACY_MODEL.md` [§8.3](PRIVACY_MODEL.md#legal-review) (items P-1 … P-18
> below refer to it). This register adds the platform, content, messaging and minors items around it and maps each to
> the product behaviour counsel needs to look at. Statute names identify the area of law to review; whether a law
> applies, and what it requires, is exactly the question being asked.

---

## How to use this register

- Each item has an owner (Legal unless noted), the product surface it touches, and what it blocks.
- An item is closed only by a written counsel conclusion linked from the item. Engineering cannot close an item.
- A product change that touches a listed surface re-opens the item in the same pull request.
- Status values: `open` (not yet reviewed), `in review`, `concluded` (link required). Every item starts `open`.

---

## 1. India — Digital Personal Data Protection Act 2023 (and its Rules)

| #    | Requires legal review                                                                                                                                       | Product surface                                                    | Blocks                                | Status |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------- | ------ |
| IN-1 | Notice and consent design: itemised per-purpose notice, languages, withdrawal parity                                                                        | Consent ledger, `IN` region profile (`PRIVACY_MODEL.md` §8.2), P-3 | Collection of consent-gated telemetry | open   |
| IN-2 | Verifiable parental consent for users under 18, and whether self-declared birth date plus protective defaults is adequate                                   | Age gate, 13–17 defaults (`PRIVACY_MODEL.md` §10), P-6             | Under-18 accounts in India            | open   |
| IN-3 | Prohibitions on tracking, behavioural monitoring and targeted advertising directed at children, as applied to our analytics and ranking                     | Minor analytics subset, personalisation forced off for minors      | Under-18 accounts in India            | open   |
| IN-4 | Grievance officer / contact surface, response timelines                                                                                                     | Placeholder grievance route, P-14                                  | Launch in India                       | open   |
| IN-5 | Whether any Significant Data Fiduciary obligations could attach (DPIA, audit, DPO) at our scale                                                             | Whole platform                                                     | Scale-up in India                     | open   |
| IN-6 | Cross-border transfer rules and `ap-south-1`-primary hosting with a second backup region                                                                    | Hosting, backups, subprocessors, P-4, P-9                          | Any non-local processing              | open   |
| IN-7 | Breach notification to the Board and to affected principals: thresholds, clock, template                                                                    | Incident process (`THREAT_MODEL.md` §10), P-8                      | Launch in India                       | open   |
| IN-8 | Intermediary obligations (IT Act 2000 and IT Rules 2021): takedown timelines, grievance handling, any significant-social-media-intermediary duties at scale | Moderation queues and SLAs (`../moderation/MODERATION_SYSTEM.md`)  | Launch in India                       | open   |

## 2. European Union — GDPR and the Digital Services Act

| #     | Requires legal review                                                                                                                         | Product surface                                         | Blocks                      | Status |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------- | ------ |
| EU-1  | Lawful basis per data-inventory row and legitimate-interest balancing tests                                                                   | `PRIVACY_MODEL.md` §5, P-1                              | Launch in the EU            | open   |
| EU-2  | Age of digital consent per member state (13–16) and parental consent for users below it                                                       | Age gate, P-6                                           | Under-16 accounts in the EU | open   |
| EU-3  | Data-subject rights implementation: export format, erasure completeness, the "sent messages stay with the recipient" position, backup horizon | Export (§6.1), nine-step deletion (§6.2), P-12, P-13    | Launch in the EU            | open   |
| EU-4  | Transfer mechanism for processing outside the EEA (hosting is in India)                                                                       | Hosting, subprocessors, P-4                             | Any EU user data processing | open   |
| EU-5  | DPO requirement, EU representative (Art. 27), records of processing, DPIAs for profiling-based ranking and minors                             | Ranking, minors, P-14                                   | Launch in the EU            | open   |
| EU-6  | Automated decision-making disclosure for any enforcement or ranking effect                                                                    | Moderation (human decider today), feed ranker, P-7      | Automated enforcement       | open   |
| EU-7  | DSA: notice-and-action mechanism, statement of reasons to affected users, internal complaint handling, out-of-court dispute settlement        | Reports, moderation decisions, appeals                  | Launch in the EU            | open   |
| EU-8  | DSA: transparency reporting content and cadence, and whether VLOP thresholds could ever apply                                                 | `TransparencyReportController`, P-10                    | First report publication    | open   |
| EU-9  | DSA: recommender-system transparency and a non-profiling feed option                                                                          | Chronological/non-personalised feed default for `EU_UK` | Launch in the EU            | open   |
| EU-10 | DSA: protection of minors (Art. 28) and the ban on profiling-based ads to minors                                                              | Minor defaults; no ad system exists                     | Under-18 accounts in the EU | open   |
| EU-11 | ePrivacy: device storage (cookies, local storage) before consent on web                                                                       | Web BFF session cookie (`adr/0012`), client telemetry   | Web launch in the EU        | open   |

## 3. United Kingdom — UK GDPR, Online Safety Act, Age Appropriate Design Code

| #    | Requires legal review                                                                                                                  | Product surface                                | Blocks                      | Status |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------- | ------ |
| UK-1 | UK GDPR equivalents of EU-1 … EU-5, including the UK transfer mechanism (IDTA / addendum) and a UK representative                      | As EU-1 … EU-5                                 | Launch in the UK            | open   |
| UK-2 | OSA: illegal-content risk assessment, children's-access assessment and children's risk assessment, and record-keeping                  | Whole platform                                 | Launch in the UK            | open   |
| UK-3 | OSA: whether "highly effective age assurance" is required for any feature, given we only collect a self-declared birth date            | `PRIVACY_MODEL.md` §10.2 limits                | Launch in the UK            | open   |
| UK-4 | OSA: reporting and complaints duties, terms-of-service clarity, user empowerment tools                                                 | Reports, appeals, block/mute/restrict controls | Launch in the UK            | open   |
| UK-5 | AADC: high-privacy defaults, geolocation off, nudge techniques, profiling off by default, parental controls transparency for under-18s | 13–17 defaults; onboarding and settings copy   | Under-18 accounts in the UK | open   |
| UK-6 | Ofcom fees/notification thresholds and transparency notices                                                                            | Transparency reporting, P-10                   | Scale-up in the UK          | open   |

## 4. United States

| #    | Requires legal review                                                                                                                                                                                                                | Product surface                                                                                                                   | Blocks                                  | Status |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------ |
| US-1 | COPPA: whether refusing under-13 signup at a neutral age gate, the 24-hour device memory of the attempted date, and suspend-then-delete on discovery avoid "actual knowledge" collection                                             | Age gate, `UNDERAGE_USER` case type (`PRIVACY_MODEL.md` §10.1)                                                                    | US launch                               | open   |
| US-2 | CCPA/CPRA: notice at collection, rights requests and verification, "do not sell or share" link truthfulness, sensitive personal information, GPC handling                                                                            | `US_STATE` profile, `GlobalPrivacyControlSignal` (`PRIVACY_MODEL.md` §8.2)                                                        | California users                        | open   |
| US-3 | State comprehensive privacy laws (e.g. Virginia VCDPA, Colorado CPA, Connecticut CTDPA, Texas TDPSA, and others as they take effect): opt-outs, universal opt-out signals, data-protection assessments, minors' data                 | `US_STATE` profile, consent ledger                                                                                                | Users in each state                     | open   |
| US-4 | State social-media / minor laws and age-verification statutes (parental consent for minor accounts, feed and notification restrictions for minors, age verification) — several are enjoined or litigated; counsel to track per state | Age gate, minor defaults, notifications, feed ranking                                                                             | Minor accounts per state                | open   |
| US-5 | CAN-SPAM for email: commercial vs transactional classification, unsubscribe mechanism, sender identification                                                                                                                         | Email notifications and digests (`NEXORA_MAIL_PROVIDER`)                                                                          | Any non-transactional email             | open   |
| US-6 | TCPA (and state mini-TCPA laws) for SMS: consent for OTP vs any other message, STOP handling, quiet hours, 10DLC/carrier registration                                                                                                | Phone OTP (`NEXORA_SMS_PROVIDER`); no marketing SMS exists                                                                        | Enabling an SMS provider for US numbers | open   |
| US-7 | DMCA §512 safe harbour: designated agent registration, notice-and-takedown, counter-notice, repeat-infringer policy                                                                                                                  | `INTELLECTUAL_PROPERTY` reports → `IP_LEGAL` queue (`MODERATION_SYSTEM.md`); counter-notice path "documented separately by Legal" | US launch                               | open   |
| US-8 | Section 230 context: how moderation practices, ranking and any editorial features interact with intermediary protections; not a compliance item, but it shapes US-4 and terms                                                        | Moderation, ranking, terms of service                                                                                             | Terms of service                        | open   |
| US-9 | Child sexual abuse material reporting obligations (18 U.S.C. §2258A, NCMEC) and preservation periods                                                                                                                                 | Child-safety escalation, legal hold (RB-10)                                                                                       | US launch                               | open   |

## 5. Cross-cutting

| #   | Requires legal review                                                                                                                                                                                                                                                         | Product surface                                                  | Blocks                          | Status |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------- | ------ |
| X-1 | Terms of service, community guidelines and their alignment with the enforcement ladder                                                                                                                                                                                        | Moderation ladder, P-16                                          | Public launch                   | open   |
| X-2 | Subprocessor inventory and DPAs (AWS, email, SMS, push, GIF, malware scanning, error tracking)                                                                                                                                                                                | `.env.example` provider switches, P-5                            | Enabling each provider          | open   |
| X-3 | Law-enforcement request handling and emergency disclosure                                                                                                                                                                                                                     | `moderation:law-enforcement:refer`, P-11                         | Public launch                   | open   |
| X-4 | Retention periods, including 5/7-year moderation retention and indefinite ban-evasion signals                                                                                                                                                                                 | `PRIVACY_MODEL.md` §7, P-2, P-15                                 | Public launch                   | open   |
| X-5 | App-store declarations (Apple privacy labels, Google Play data safety, age ratings) matching actual behaviour                                                                                                                                                                 | Mobile release (`.github/workflows/mobile-release.yml`)          | First store submission          | open   |
| X-6 | Messaging is transport-encrypted only, not end-to-end: product copy and any market-specific lawful-access regimes                                                                                                                                                             | `PRIVACY_MODEL.md` §9                                            | Public launch                   | open   |
| X-7 | Accessibility obligations for the product and privacy surfaces (e.g. European Accessibility Act, ADA, RPwD Act)                                                                                                                                                               | Web, mobile, P-17                                                | Launch per market               | open   |
| X-8 | Staff data in the audit log                                                                                                                                                                                                                                                   | Audit trail, P-18                                                | Staff plane in production       | open   |
| X-9 | Machine-translation processor (LibreTranslate host, DeepL or Google Cloud Translation): DPA / processor agreement, the provider's retention and training-use terms for submitted text, cross-border transfer, and notice copy for "See translation" and automatic translation | `NEXORA_TRANSLATION_PROVIDER`, `PRIVACY_MODEL.md` §5.1, P-4, P-5 | Enabling a translation provider | open   |

---

## What engineering will not do while an item is open

- Describe the product as compliant, certified or "GDPR/DPDP/COPPA-ready" in copy, docs, store listings or sales
  material.
- Enable a market, an age band or a provider that an open item blocks.
- Weaken a protective default to resolve an item; a protective default can only be relaxed on a written conclusion.
