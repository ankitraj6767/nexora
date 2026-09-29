# Security Policy

## Reporting a vulnerability

**Email `security@nexora.example`** with `[SECURITY]` in the subject. Do not open a public issue, pull
request or discussion.

Include: what you found, where, reproduction steps, the impact you believe it has, and anything you
need from us to demonstrate it. A proof of concept helps but is not required to report.

| Stage                       | Target                |
| --------------------------- | --------------------- |
| Acknowledgement             | 1 business day        |
| Triage and initial severity | 3 business days       |
| Status updates              | Weekly until resolved |
| Fix — Critical              | 24 hours              |
| Fix — High                  | 7 days                |
| Fix — Medium                | 30 days               |
| Fix — Low                   | 90 days               |

Severity definitions and the full remediation policy:
[`docs/security/THREAT_MODEL.md`](docs/security/THREAT_MODEL.md) §9.4.

## Safe harbour

We will not pursue legal action for good-faith research that:

- stays within the scope below,
- uses only accounts you control or accounts created for testing,
- does not access, modify, retain or exfiltrate another person's data — if you encounter it, stop and
  tell us,
- does not degrade the service for others (no denial-of-service, no automated scanning above 5
  requests/second, no spam to real users),
- does not use social engineering against our staff or users, and
- gives us reasonable time to fix before any disclosure.

If you are unsure whether something is in scope, ask first. We would rather answer a question than
receive a report about something we asked you not to do.

## Scope

**In scope:** the API (`/api/v1`), the realtime gateway (`/ws`), the web and admin applications, the
Android and iOS apps, the media pipeline and its signed URLs, authentication and session handling,
authorization and the privacy gate, the moderation and staff plane, and this repository's
infrastructure definitions.

**Out of scope:** third-party services we do not control · findings that require a rooted or
jailbroken device with no further impact · missing hardening headers with no demonstrated exploit ·
rate limits you were able to reach with fewer than 100 requests · self-XSS · clickjacking on pages
with no state-changing action · social engineering · physical attacks · reports produced solely by an
automated scanner with no manual validation.

## What we are especially interested in

These map to the threat classes we consider most damaging
([threat model](docs/security/THREAT_MODEL.md) §6):

| Class                | Example                                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Authorization bypass | Reading a post, conversation, or media item the privacy gate should have denied                                  |
| Privilege escalation | Reaching a staff capability from a user account, or a higher staff role from a lower one                         |
| Privacy leak         | Distinguishing "private" from "does not exist" · enumerating users by email, phone or handle · inferring a block |
| Account takeover     | Anything in the login, refresh, reset, MFA or recovery path, including passwordless passkey sign-in              |
| Signed-URL abuse     | Reading media after losing access · writing outside your own prefix                                              |
| SSRF                 | Reaching internal services through link unfurling or media fetching                                              |
| Stored XSS           | Executing script from post, comment, bio, community or page content                                              |
| Audit integrity      | Modifying, deleting or bypassing `security_audit_event`                                                          |
| Insider-abuse bypass | Reaching another user's data from a staff account without a case binding                                         |

## Known limitations — please do not report these as findings

We publish these because pretending otherwise would waste your time and ours.

| Limitation                                  | Detail                                                                                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **No end-to-end encryption**                | Direct messages are encrypted in transit and at rest but are readable by the platform. Deliberate and documented: [privacy model](docs/security/PRIVACY_MODEL.md#messaging) |
| **No ML moderation**                        | Detection is user reports plus deterministic heuristics. [Capability statement](docs/moderation/MODERATION_SYSTEM.md#capability-statement)                                  |
| **Age is self-declared**                    | No document or biometric age assurance. Protective defaults for 13–17, with stated limits                                                                                   |
| **Backups retain deleted data**             | Up to 35 days (monthly copies up to 12 months). Every restore replays completed deletions before serving traffic                                                            |
| **Public data can be scraped slowly**       | We make _bulk_ collection expensive and detectable, not impossible                                                                                                          |
| **A state-level adversary is out of scope** | Explicitly not part of our threat model, with the consequences stated                                                                                                       |
| **Screenshots**                             | Anyone who can see content can save it. We say so in the UI rather than implying otherwise                                                                                  |
| **A passkey alone is a full sign-in**       | By design: user verification is required, and `amr: ["webauthn"]` satisfies MFA and the staff hardware factor. [Threat model](docs/security/THREAT_MODEL.md) T-36           |

## Our commitments

- We fix, we do not silence. A report is not resolved by asking you to keep quiet.
- Every SEV1 and SEV2 gets a written, blameless post-mortem
  ([§10.5](docs/security/THREAT_MODEL.md)). An incident is closed only when every action item ships.
- We notify affected users when their data was accessed without authorization — SEV1 within 24 hours
  of confirmation, SEV2 within 72 hours.
- We credit reporters who want credit, and respect those who do not.
- A public vulnerability disclosure programme with rewards will launch alongside the public product.
  Until then, reports are handled under this policy.

## For contributors

Practices that keep this policy honest are enforced mechanically, not culturally:

- `.env` is never committed; `.env.example` is the contract and CI fails if a new configuration key is
  missing from it.
- gitleaks runs pre-commit and in CI over full history.
- Semgrep, SpotBugs with find-sec-bugs, ESLint security rules, Trivy, tfsec and checkov gate every
  pull request.
- An endpoint without an authorization declaration **fails application startup**.
- Authorization and privacy test suites are build-blocking and never skippable.
- Copy checks fail the build on text implying end-to-end encryption or AI moderation.

Full detail: [`docs/security/THREAT_MODEL.md`](docs/security/THREAT_MODEL.md) §9.
