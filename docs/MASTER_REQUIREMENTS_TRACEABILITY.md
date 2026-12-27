# Nexora — master-requirements traceability

Baseline reviewed 25 December 2026: [main at afaeaea](https://github.com/ankitraj6767/nexora/commit/afaeaea05264e33afedc93c92d5f0647df66a756).
Reference: the 100 numbered sections in the product master requirements. This is a coverage audit, not a
completion certificate. Section numbers below allow the requirements to be traced without reproducing the
entire brief. At freeze, reassess against the exact new main SHA and record evidence per feature.

## How to read this matrix

- **Present:** representative implementation files and/or current tests exist; individual requirements may
  still need flow-level verification. File presence is never equivalent to §74/93 completion.
- **Partial:** concrete gap, unverified parity/lifecycle, or missing acceptance evidence.
- **External:** implementation depends on real deployment, credentials, store or legal prerequisites.
- **Later:** explicitly conditional or deferred in the master requirements.
- **P0:** cannot safely launch without; §§71–72 are the first-public-launch floor.
- **P1/P2:** wider requested final product (§§43, 70, 100), not grounds to discard work and not all
  launch blockers. Scheduling and implementation order still follow dependency, safety and priority.

Historical starting baseline CI: [25 green jobs](https://github.com/ankitraj6767/nexora/actions/runs/51433476718),
one PR-only contract check skipped on main, with [separate direct-push contract green](https://github.com/ankitraj6767/nexora/actions/runs/51433476715).
[Deploy](https://github.com/ankitraj6767/nexora/actions/runs/51433476690) skipped all jobs; no staging,
production, native installed app, signed release or external provider result is inferred. Exact tree has
76 API controllers, 94 web, 34 admin, 18 Creator Studio page files, 74 mobile screen files, 75 migration SQL
files, 36 web E2E specs and 83 mobile unit/widget test files. These are inventory counts, not completed
feature counts. The September TODO and feature matrix contain stale embedded history; current source and
exact-SHA CI take precedence.

## Historical interim checkpoint — 26 December 2026, 01:25 IST

This is not a freeze, completion percentage or launch approval. The matrix below preserves the
starting assessment; later candidate verification and hosted results are distinguished here.

- Current observed main: [6d9a09c](https://github.com/ankitraj6767/nexora/commit/6d9a09c44087ee9c68a96a1fed3a13eedbcc965b).
  [CI 491](https://github.com/ankitraj6767/nexora/actions/runs/51839592277) pending at this checkpoint;
  [direct API contract 237](https://github.com/ankitraj6767/nexora/actions/runs/51839592326) succeeded;
  [Deploy 350](https://github.com/ankitraj6767/nexora/actions/runs/51839593090) skipped. No staging or
  production deployment was performed.
- The last detailed hosted evidence reviewed was [CI 483 at d39d8ff](https://github.com/ankitraj6767/nexora/actions/runs/51836960173),
  still waiting on the staff-console job at this checkpoint. Successful jobs on that exact revision:
  platform 556 tests; API 2,223 actual passes of 2,307 (84 skipped); PostgreSQL contract lane 36
  classes / 97 actual passes with no skips; backend live verification 29 suites / 2,555 assertions
  (including OAuth 47 and realtime 58); web 1,271, admin 213 and Creator Studio 171 unit passes;
  Flutter 830 actual passes and one skip, six synthetic host checks and feed performance; Android
  debug/release APK builds, unsigned iOS simulator artifact, six scanned container builds, CodeQL,
  negative authorization, bundle, Terraform and k6 smoke. These are job-level observations, not
  an aggregate green run and not certification of current main.
- Hosted browser results at that revision were not green: Chromium 166 passed, three video skips,
  two hard failures and two flaky results; mobile web 166 passed, three video skips and four hard
  failures; Creator Studio 11 passed and one hard failure. Outstanding evidence included hidden
  streamed duplicate witnesses in authentication/onboarding/realtime, notification older-page
  navigation, pin state reverting to a stale source, mobile block-confirmation layout, and Creator
  Studio's client remaining in Posting after a verified server write. Subsequent fixes were
  integrated, but must be verified by hosted execution on their exact revision.
- Public-page accessibility: all five axe checks passed in both Chromium and the mobile browser
  project at CI 483 (landing, login, register, public post, transparency). This automated gate
  blocks serious/critical WCAG 2.0/2.1 A/AA findings; it does not certify full application
  accessibility, screen-reader journeys or installed-native behavior.
- Source/synthetic evidence since the starting review includes account deletion contention,
  current privacy visibility, messaging history boundaries, subject-scoped community/messaging/
  graph/admin/analytics/event export records, own handle editing, settings search, email and
  phone exact mutation receipts. The latest phone candidate passed 70 targeted local tests,
  lint and TypeScript; browser discovery is not a browser execution result. Fresh disposable
  PostgreSQL 16 verified all 77 migrations through V1084, not a production migration.
- Remaining coding/acceptance work: close exact integrated browser, staff and Creator failures,
  exercise the skipped video playback fixture with ffmpeg, verify synthetic mail/push and
  installed Android/iOS runtime, broader P0 cross-client journeys, and the complete P1/P2 master
  scope. Real provider delivery, staging/deployment, restore, measured capacity, legal review,
  signed store releases and operator approval remain separate external gates.

## Interim evidence checkpoint — 26 December 2026, 04:26 IST

This is a dated observation, not a freeze, launch approval or percentage of feature completion.
The exact revision is important: job-level evidence below belongs to a previous hosted run
unless specifically identified as the current revision.

- Observed main: [c0f95b3](https://github.com/ankitraj6767/nexora/commit/c0f95b3630dbec5c85fbb60ba6b07ac5e3ca880d).
  [CI 547](https://github.com/ankitraj6767/nexora/actions/runs/51860492085) was pending at this
  checkpoint; [direct API contract 293](https://github.com/ankitraj6767/nexora/actions/runs/51860492226)
  succeeded; [Deploy 406](https://github.com/ankitraj6767/nexora/actions/runs/51860492070) skipped.
  There was no staging or production deployment, and no qualified aggregate green result for
  this exact main revision yet.
- The separately reviewed hosted [CI 537 at b761df6](https://github.com/ankitraj6767/nexora/actions/runs/51858741471)
  passed the static and negative authorization gates; its PostgreSQL lane passed 62 classes /
  146 tests, and backend verification passed 29 suites / 2,555 assertions (including discovery 68,
  account deletion 46, OAuth 47 and realtime 58). Web 1,895, admin 421 and Creator Studio 386
  unit tests passed; Creator Studio browser 20/20 passed. Native tests passed 995 with one skip,
  six synthetic host checks and an unsigned iOS build; k6 smoke/load checks passed. These do
  not certify installed-device runtime, signed release, production capacity or current main.
- Chromium at CI 537: 195 passed, three video skips, one hard failure and no flaky results.
  Both failed attempts belonged to the notification preference witness, which required a
  synchronous checkbox change despite the deliberately confirmed-only UI. The exact trace
  and final error-context snapshots showed a completed native receipt, visible saved notice
  and unchecked input after the premature assertion. The correction waits for the saved notice,
  unchecked state, exact own API readback and reload rather than weakening the UI or persistence
  check. Hosted execution on the corrected revision remains required. Mobile web and staff
  browser jobs on CI 537 were still active at this checkpoint.
- Follow-up at 04:26:35 IST: CI 537 mobile browser completed with 194 passes, three video
  skips, the same notification witness hard failure and one flaky account cancellation case.
  Its first trace ended with the exact own status showing no open deletion request, after a
  transient recovery link detached as the receipt settled. Retry passed. The narrow test
  correction requires one cancellation, a bounded native own `NONE` readback and a
  fresh read-only status document; no repeated mutation or inference from a missing control.
  Hosted execution on the corrected revision is still required. Staff browser remained active.
- Five of six container lanes passed CI 537. The workers build imported its GHA cache but
  its Maven cache mount was absent; downloading Spring Boot parent 4.0.10 from Maven Central
  received HTTP 429. The image and scan artifact were not produced; this is neither a passed
  scan nor evidence of a vulnerability or source compile failure. A conservative build-stage
  cache correction is present in [6bfa69c](https://github.com/ankitraj6767/nexora/commit/6bfa69ce1e44d73c512315985a082b7b8e734f19);
  exact hosted worker build and scan qualification remain necessary.
- Separate isolated source checks since the first checkpoint strengthened current-owner
  profile and notification settings, account standing/appeals, safety settings and connected
  account unlink receipts, including ambiguity retirement and bounded own readback. The
  profile-image candidate also passed 782 settings/onboarding/media tests in its isolated
  source snapshot; its local browser discovery is not hosted browser execution. Disposable
  PostgreSQL verified all 79 migrations through V1086; the synthetic V1085-to-V1086 upgrade
  preserved 3,000 tied invitation rows. No production data or provider was used.
- Remaining gates: obtain a green exact integrated CI revision including both browser projects,
  staff console, every container build/scan and the previously skipped video playback
  fixture; verify synthetic mail/push and installed Android/iOS runtime, broader cross-client
  P0 journeys and complete P1/P2 traceability. Real providers, staging/deployment, protected
  backup/restore, measured scale, legal review, signed store builds and operator approval
  remain separate external gates. Do not treat the earlier green baseline or individual
  job successes as authorization to release.

## Interim evidence checkpoint — 26 December 2026, 23:08 IST

This is a dated observation, not a freeze, launch approval or completeness percentage.
Individual successful gates and their exact source revisions must not be conflated.

- Observed main: [42e1065](https://github.com/ankitraj6767/nexora/commit/42e10658fbc3f76b8670e81db6f98ef95bdc383f).
  [CI 550](https://github.com/ankitraj6767/nexora/actions/runs/51983734041) was pending;
  [direct API contract](https://github.com/ankitraj6767/nexora/actions/runs/51983734010) succeeded
  and [Deploy](https://github.com/ankitraj6767/nexora/actions/runs/51983734015) skipped. No
  staging or production deployment was performed.
- Completed hosted [CI 548 at 303d35f](https://github.com/ankitraj6767/nexora/actions/runs/51860652013)
  remained red solely because Chromium's account lifecycle cancellation witness failed in both
  attempts. Chromium recorded 198 passes, four skipped video tests and one hard failure;
  mobile web passed 199 with four video skips. Staff browser passed 60 with one known empty
  dead-letter skip (completed 05:14 IST), Creator Studio passed 20/20, backend verification
  passed 29 suites / 2,555 assertions, and the PostgreSQL lane passed 67 classes / 158 tests.
  Web 1,944, staff 484 and Creator Studio 386 unit tests passed; Flutter 1,002 passed with one
  skip, six synthetic host checks and the unsigned iOS build passed. All six container lanes
  passed. These are exact-revision job results, not all-product or installed-device readiness.
- The earlier notification confirmed-only checkbox witness was corrected without weakening
  durable readback. The CI 548 cancellation failure was a transient recovery link detaching
  as the exact own deletion status settled. A correction in main after CI 548 now requires
  one cancellation, bounded authoritative `NONE` readback and a fresh read-only status
  document; no duplicate cancellation. CI 549 on that corrected revision was still active
  at this checkpoint: static passed without compiler warnings (platform 556 and API 2,385
  total, including 147 skipped); PostgreSQL 68 classes / 160 tests, Creator Studio and all
  six container lanes were green; backend, browser, staff and native jobs remained active.
  Neither CI 549 nor CI 550 had an aggregate final success at this observed time.
- Continue to verify the corrected browser flow on exact hosted source, previously
  skipped video playback fixtures, synthetic mail/push, installed Android/iOS runtime,
  broader P0 cross-client journeys and all remaining master scope. Real provider
  delivery, staging/production deployment and backup restore, measured production
  capacity, legal review, signed store releases and operator approval remain distinct
  external gates.

## Interim evidence checkpoint — 26 December 2026, 23:34 IST

The preceding pending checkpoint now has an aggregate result for its exact older source.
This does not certify subsequent main or authorize a public release.

- Hosted [CI 549 at 3c38e86](https://github.com/ankitraj6767/nexora/actions/runs/51983063109)
  completed successfully at 23:34:06 IST. Its staff browser suite passed 60 with one
  known empty dead-letter-queue skip, without flaky cases; Chromium recorded 199 passes,
  four optional video skips and one lost-receipt retry flake (the retry passed);
  mobile web passed 200 with four optional video skips and no flakes. Creator Studio
  browser passed 20/20. This is an exact-source, aggregate required-CI success; it
  is not a claim of zero skips or zero intermittent failure.
- The same exact run passed backend verification 29 suites / 2,555 assertions,
  PostgreSQL 68 classes / 160 tests, web 1,970, staff 515 and Creator Studio 386 unit
  tests; Flutter passed 1,002 with one skip, six synthetic host checks plus unsigned
  iOS and APK build checks. All six container checks passed. The earlier cancellation
  witness was corrected on this exact revision; the separate lost-receipt flake was
  subsequently addressed in newer source and still requires exact hosted requalification.
- At this later checkpoint the observed main was
  [99e4e4a](https://github.com/ankitraj6767/nexora/commit/99e4e4a87e7430aa0bfde982270f66c327368bfb),
  with [CI 559](https://github.com/ankitraj6767/nexora/actions/runs/51986760802) active,
  [direct API contract](https://github.com/ankitraj6767/nexora/actions/runs/51986760922)
  successful and [Deploy](https://github.com/ankitraj6767/nexora/actions/runs/51986760778)
  skipped. The currently observed revision is not the older successful 3c38e86
  checkpoint, and does not yet have a completed aggregate result.
- Keep the final freeze table pending. Exact current integrated browser/native/Creator/
  staff/backend results, skipped video runtime, synthetic mail/push, installed Android/
  iOS behavior, wider P0 cross-client journeys and P1/P2 master scope remain separate
  coding/acceptance evidence requirements. Real providers, manual staging/production
  deployment, protected backup restore, measured scale, legal review, signed store builds
  and operator approval remain external. No production deployment or feature flag
  enablement is implied by CI 549.

## Interim evidence checkpoint — 27 December 2026, 00:41 IST

This dated observation is not a freeze, launch approval, or completeness percentage. CI 549
remains an exact earlier aggregate-green reference, not a guarantee of subsequent changes.

- Observed main: [0abd582](https://github.com/ankitraj6767/nexora/commit/0abd5829706948d98522e9bca921b4e9fee103bf).
  [CI 583](https://github.com/ankitraj6767/nexora/actions/runs/51994951469) pending;
  [direct API contract 329](https://github.com/ankitraj6767/nexora/actions/runs/51994951479)
  succeeded; [Deploy 442](https://github.com/ankitraj6767/nexora/actions/runs/51994951463)
  skipped. No staging or production deployment was performed. The separate
  [CI 582 at bc19198](https://github.com/ankitraj6767/nexora/actions/runs/51994330841)
  was still active; its direct contract check passed and Deploy skipped.
- Completed [CI 570 at 4e83d8b](https://github.com/ankitraj6767/nexora/actions/runs/51990738727)
  was aggregate red. Backend verification passed 29 suites / 2,555 assertions and the strict
  PostgreSQL lane passed 73 classes / 172 tests. Static checks and all six container jobs
  passed. Creator Studio passed 20/20; staff browser passed 61 with one known empty
  dead-letter fixture skipped and no flaky results (finished 00:39:31 IST). Flutter passed
  1,027 tests with one skip, six synthetic host checks and the Android APK build passed.
  Mobile browser passed 210 with four optional video skips and no flaky results. The
  new browser-runner wrapper qualified Creator Studio, staff and mobile browser, and
  correctly rejected the Chromium failures.
- Chromium at CI 570 passed 207 with four optional video skips and three hard failures:
  onboarding Finish did not navigate to feed after a cookie-changing Flight response,
  the stranger messaging witness, and report-history duplicate rendering. Newer source
  revisions contain scoped corrections; they require hosted execution on their exact
  integrated revision. The iOS `Runner.app` simulator artifact built, but the new isolated
  XCTest host phase timed out (100 seconds). That is not an installed-native runtime pass;
  a bounded sequential retry strategy is under review, and the actual installed-app gate
  remains unqualified.
- Source/synthetic verification since the green baseline includes additive V1087 text-post
  receipt and V1088 owned-block pagination migrations (fresh 81 migrations in disposable
  PostgreSQL), owner-bound settings and guide/recommendation actions, report-history read
  handling, and staff passkey UI with exact synthetic origin configuration. Real provider
  delivery, production flags, credential enrollment, signed store builds, device runtime,
  staging/restore/capacity and legal/operator approval remain separate. No broader
  production readiness or master-completion percentage is inferred.

## Interim evidence checkpoint — 27 December 2026, 01:57 IST

This is an exact-revision development observation, not a freeze or launch approval. CI 549 remains
a historical aggregate green baseline, not a result for later changes.

- Observed newer main [35a73c7](https://github.com/ankitraj6767/nexora/commit/35a73c7ba11f292b942f0e636b7c89f284e7297):
  [CI 614](https://github.com/ankitraj6767/nexora/actions/runs/52003499580) pending,
  [direct API contract 360](https://github.com/ankitraj6767/nexora/actions/runs/52003499521)
  succeeded and [Deploy 473](https://github.com/ankitraj6767/nexora/actions/runs/52003499576)
  skipped at the QA observation. [CI 612 at 684b305](https://github.com/ankitraj6767/nexora/actions/runs/52003108543)
  was active. These are dated observations, not the eventual freeze SHA or a current deployment.
- [CI 596 at 8a455da](https://github.com/ankitraj6767/nexora/actions/runs/51998737923)
  finished red; staff completed at 01:50:01 IST. On that exact revision the platform passed 556,
  API 2,431 total with 184 expected opt-in skips and no compiler warnings, strict PostgreSQL
  80 classes / 197 actual tests, backend 29 suites / 2,555 assertions, all six container
  build/scan jobs and native Flutter 1,091 with one skip plus six synthetic host tests
  (APK artifact 17932720684). These are individual successful lanes only.
- CI 596 Chromium: 217 pass, six explicit optional video skips, one hard event witness and
  two flakes (comment receipt and locale prehydration); mobile web: 218 pass, six optional
  skips and two hard event witnesses. The prior profile-preservation witness passed.
  Later corrections are integrated, including the mounted locale gate and exact ordinary
  navigation; hosted execution on the corrected revision is still required. Package branding
  failed on six exact source/test strings, subsequently corrected without changing the gate.
- Creator Studio had 20 passes and a new virtual passkey test reached the signed-in shell
  but lacked the expected device cookie. Staff: 59 passes, one exact empty fixture skip,
  one flaky hidden permission duplicate and three hard failures (TOTP fixture double-start,
  signed-in passkey device cookie and hardware upgrade-to-console transition). Corrections
  are newer than CI 596; do not mark the lanes green until their exact hosted runs complete.
- Native iOS at CI 596 actually built the host (22s), booted the simulator (264.78s),
  installed the exact artifact (19.37s) and verified its fingerprint (artifact 17930784740),
  but XCTest timed out at 145s. No first-screen or installed-app UI qualification followed
  merely from installation; Android and iOS release/runtime, physical-device and provider
  evidence remain distinct.
- Separate local evidence includes exact web registration, recovery, passkey, OAuth, logout,
  owner-checked onboarding and device-local preference changes. The device-preference candidate
  passed 32 isolated synthetic tests, strict TypeScript/lint/format and browser discovery;
  discovery is not actual browser execution. Community quarantine stage 3 and primary-role
  protection passed disposable synthetic suites, but the capability remains default false
  with outstanding owner/member notice, remediation, public reporting and erasure/redress
  policy. No production data, flag activation or staff action was performed.
- Remaining acceptance: exact integrated hosted browser, staff, Creator Studio, native
  installed UI, skipped video/provider fixtures, broader §43/44 and §52/72 cross-client
  evidence. Real providers, protected staging/restore, measured scale, signed stores, legal
  and operator approval remain separate. Leave the freeze and final go/no-go table pending.

## Interim evidence checkpoint — 27 December 2026, 02:32 IST

This is an exact historical run observation, not a freeze or authorization to release. Subsequent
source corrections and isolated tests are not hosted acceptance.

- At the QA observation, [CI 624 at 84a57d8](https://github.com/ankitraj6767/nexora/actions/runs/52006827069)
  was active. Newer observed [main d59edb8](https://github.com/ankitraj6767/nexora/commit/d59edb85854568349ede0d7c760ecc43ccca645a)
  had [CI 625](https://github.com/ankitraj6767/nexora/actions/runs/52007831985) pending,
  [direct API contract 371](https://github.com/ankitraj6767/nexora/actions/runs/52007831990)
  succeeded and [Deploy 484](https://github.com/ankitraj6767/nexora/actions/runs/52007831961)
  skipped. No staging or production deployment was performed.
- Completed [CI 612 at 684b305](https://github.com/ankitraj6767/nexora/actions/runs/52003108543)
  was red. Static, packages, negative authorization, six container build/scan jobs and k6
  smoke passed; strict PostgreSQL 83 classes / 205 tests and backend verification 29 suites /
  2,555 assertions passed. Creator Studio passed 21/21, including its hosted virtual
  passkey sign-in witness. That establishes synthetic hosted behavior, not real hardware,
  production RP origin or provider readiness.
- Chromium passed 223 with six explicit optional video skips and one hard hidden streamed
  event witness; mobile browser passed 222 with six optional skips, one hard event witness
  and one recovered authenticator recovery-code dismissal flake. The trace showed a successful
  recovery receipt followed by an aborted Flight refresh after acknowledgement, not an
  incorrect authenticator code. Newer source uses deliberate ordinary document readback;
  the corrected browser execution is not yet qualified on its exact revision.
- Staff completed at 02:26:36 IST with 61 passes, one exact empty-fixture skip and two
  hard failures (older pending-MFA navigation and hardware-required post-proof console
  transition). The previously missing passkey device cookie witness passed. Newer corrections
  require exact hosted execution; no green staff aggregate is inferred.
- iOS built, installed and fingerprinted the exact unsigned simulator artifact, and
  launched actual XCTest. The first-screen test failed 0/1 after 55 seconds (not a boot
  timeout); detailed diagnostic evidence was unavailable for this run. Native Flutter
  passed 1,123 with one known skip and one hard failure corrected in newer source.
  Terraform prod 36/staging 33 checks passed, with three remote rate-schema errors;
  a newer pinned local source verification passed 72 checks. Neither source fix
  establishes the pending hosted result or signed physical-device release.
- [V1091 at cfd7147](https://github.com/ankitraj6767/nexora/commit/cfd7147) integrated
  disabled-by-default community quarantine member/owner notice storage and backend
  authority. Disposable PostgreSQL applied all 84 migrations fresh and an additive
  upgrade; the associated strict suite passed 193/193 and fresh PostgreSQL tests 16/16.
  Member/owner/admin actual UI, successor erasure/redress and public reporting still
  require completion and verification. The operational flag remains false.
- Keep exact final hosted native, browser, Creator, staff, Terraform, video/provider
  fixture, cross-client and full master acceptance open. Real providers, protected
  staging/restore, measured scale, signed stores, legal review and operator approval
  remain separate prerequisites. No final freeze or go/no-go entry is filled here.

## Interim evidence checkpoint — 28 December 2026, 00:20 IST

This is an exact-revision development observation, not a launch approval or freeze.

- Observed main [7bdde84](https://github.com/ankitraj6767/nexora/commit/7bdde84db978e4f415115d1e0cabce512c292f9f):
  [CI 682](https://github.com/ankitraj6767/nexora/actions/runs/52155013949) pending,
  [direct API contract 428](https://github.com/ankitraj6767/nexora/actions/runs/52155014034) succeeded,
  [Deploy 541](https://github.com/ankitraj6767/nexora/actions/runs/52155013979) skipped.
  No deployment, real provider invocation or release capability activation was performed.
- The previous completed [CI 674 at 0a9a64f](https://github.com/ankitraj6767/nexora/actions/runs/52149165675)
  remained red overall. Exact successful jobs included full Java reactor/static and environment/route
  hygiene, PostgreSQL contract 100 classes / 288 executed tests without skips, live backend 29
  suites / 2,555 assertions, Creator Studio 21 browser tests, staff browser 64 actual passes / one
  known empty-fixture skip, Flutter 1,296 passes / one known skip and six host checks, APK 33.38 MiB,
  and six container checks. These belong to that revision only.
  Both public-browser jobs stopped before runtime on route/contract preflight, with the actual fix
  later integrated in [db3d880](https://github.com/ankitraj6767/nexora/commit/db3d880b500e2447ed64984044afdb5c487d8bf9);
  [CI 679](https://github.com/ankitraj6767/nexora/actions/runs/52153829830) was active at the preceding
  observation. The iOS exact unsigned artifact, fingerprint, test host build and simulator boot
  passed in CI 674, but exact-app installation hit its 45-second bound; there was no installed
  first-screen proof.
- Text-comment aggregate correctness: code-only post/direct-parent transition and account-erasure
  fixes are in main [9bb7f79](https://github.com/ankitraj6767/nexora/commit/9bb7f799e4c7c8e7e4816e336ba8e8ac714ea2fe).
  Actual local full 49/49, no skips/failures, with fresh PostgreSQL 16.16 through 89 migrations at
  V1096, including ten real parent/post-counter concurrency/lifecycle tests. No historical repair,
  real account erasure or schema change for the counter fix.
- GIF comments: sanitized animation, exact own READY attachment and visibility-gated rendition
  backend are integrated. Web [f8b1cec](https://github.com/ankitraj6767/nexora/commit/f8b1cecf15801f4a68466d0a0af6288349e4eb86)
  adds capability-gated composer/read/manual playback, targeted 46/46 synthetic tests with strict
  TypeScript/lint; native [7bdde84](https://github.com/ankitraj6767/nexora/commit/7bdde84db978e4f415115d1e0cabce512c292f9f)
  adds the owner/session-bound composer on the already integrated read/receipt flow, exact recovered
  87/87 adjacent tests, analyzer and localization checks. The explicit synthetic browser opt-in
  fixture exists but has not been executed successfully in a hosted positive configuration.
  Keep `NEXORA_GIF_COMMENTS_ENABLED=false`; verified installed-client parity, positive disposable
  media/storage playback, moderation/export/erasure and configured staging provider evidence remain
  separate gates.
- No current exact integrated all-green/freeze claim. Installed Android/iOS runtime, synthetic
  SMTP/push and video/provider fixtures, broader cross-client acceptance, signed stores, protected
  staging deployment/restore, measured load/capacity and legal/operator approval remain open as applicable.

## Interim synthetic delivery fixture — 28 December 2026, 00:23 IST

- Actual local isolated delivery smoke passed **24/24 assertions**, zero failures, with process
  exit 0 and every fixture process stopped. This execution used the executable API artifact from
  [CI 674 at 0a9a64f](https://github.com/ankitraj6767/nexora/actions/runs/52149165675)
  (verified SHA-256 `d4af79a3bed4f6db23d2add5dec2176ab4d54b2a654938574734b2f708494d4f`),
  fresh PostgreSQL 16.16 with all 89 migrations through V1096, checksum-verified Redis 8
  (the planned hosted lane uses Redis 7), and immutable Mailpit 1.21.8 from the official image
  `sha256:b68fac5c01d90c31cd2dcabed60bec3ca0c9680dadac87c527c6a43c85e5b814`.
  All endpoints and recipients were disposable loopback fixtures; no actual provider credentials,
  real addresses, real device tokens, or deployed services were used.
- The guarded launcher and smoke use exact native responses and SMTP receipt from Mailpit, not
  log-mail fallback. Actual registration challenge delivery, both mock FCM and APNs HTTP sends,
  unauthenticated/malformed/foreign device refusals, idempotent registration, no raw device-token
  echo, explicit own unregister, provider-rejected token disablement, exact delivery ledger outcomes,
  default follow-email suppression and user push-preference suppression all passed.
- This proves the isolated mail/push transport and notification behavior on that exact artifact,
  not installed-device push delivery, real SMTP/FCM/APNs, password-reset-link transport, or a
  current hosted CI pass. The separate strict synthetic delivery lane is being integrated; retain
  the existing log-mail/SMS and OAuth lanes independently. Real provider credentials, live
  configured staging and device acceptance remain operator gates. No deployment or release
  activation occurred.

## Interim synthetic recovery and restore — 28 December 2026, 01:00 IST

- The combined local guarded delivery fixture passed **84/84** assertions (24 notification delivery,
  29 SMTP recovery, 31 synthetic SMS recovery), with exit 0 and isolated services stopped.
  The recovery legs covered uniform known/unknown responses, no unknown-recipient dispatch,
  exact fixture-only recovery challenge delivery, one-use reset receipt and replay refusal,
  revocation of two existing access/refresh sessions, old-password refusal and new distinct
  same-owner session. The SMTP transport used Mailpit; SMS used an isolated loopback stand-in,
  never a real carrier or actual recipient.
- [Hosted CI 692](https://github.com/ankitraj6767/nexora/actions/runs/52158232226/job/161285758388)
  on exact `01bfb09` passed 24 delivery + 29 SMTP assertions in its isolated lane. The SMS leg
  subsequently entered main at `7fbafc0d36f95a7a0f6f88211479b4e306002f60`; its hosted result remains
  pending at this checkpoint. This is not real SMTP/FCM/APNs/SMS or device delivery qualification.
- The local PostgreSQL 16.16 logical restore passed in separate disposable clusters: all 89
  migrations, 250 physical tables / 443 rows with exact row signatures, 7,679 logical catalog
  records with the narrow logical normalization documented in
  [Disaster Recovery §4.3](operations/DISASTER_RECOVERY.md#43-local-synthetic-logical-restore--28-december-2026-0100-ist).
  Restored non-owner role permissions and selected constraints were tested, rolled back and the
  unchanged row signatures rechecked. The copied data and archive were removed. Local fixture
  durations do not establish AWS snapshot/PITR recovery, production RPO/RTO, media recovery,
  audit replay or application readiness.

## Interim GIF positive backend fixture — 28 December 2026, 01:14 IST

- The isolated positive GIF API/storage fixture passed **39/39** checks with exit 0. It used the
  checksum-verified [CI 692](https://github.com/ankitraj6767/nexora/actions/runs/52158232226)
  executable artifact (source `01bfb09bd1a384b1dbc098701bb613f0b2a3ffbd`, artifact 17994818732,
  JAR SHA-256 `f97ad83fa39bb411b4a7caaff0622c77c3f2c9b60b160f02614f626d40c4fedf`).
  Comment, media, platform storage and migration source were unchanged at `52c358f`.
  Fresh PostgreSQL 16.16 applied 89 migrations; Redis 8 and a checksum-verified S3Proxy 4.4.0
  transient S3-compatible stand-in were private loopback services. Only this ephemeral process
  opted in; repository and shared deployment defaults remain off.
- Actual issued presigned PUT, exact length/type pins, browser-origin preflight and private bucket
  access were verified against the stand-in. Altered type/length and unsigned rendition requests
  were denied. The worker processed the original generated 32×32 two-frame GIF, the owner received
  a native GIF-only comment 201, foreign and repeated attachment were refused, and the fresh
  thread contained exactly the one comment. Actual signed original/thumbnail GETs returned bytes;
  both decoded original pixel frames and 160/240 ms timing matched the generated input, while the
  thumbnail was one static frame.
- The repository-pinned MinIO binary could not start in this local sandbox; pinned Chromium was
  unavailable. Therefore the positive browser fixture, manual play/pause and real MinIO/AWS
  storage/provider/installed-device acceptance are not established by these results. All fixture
  services stopped and private synthetic runtime data/logs were removed. No actual provider,
  real upload, shared capability activation or deployment occurred.

## Interim synthetic video and reel backend fixture — 28 December 2026, 01:24 IST

- The isolated positive video/reel fixture passed **90/90** checks, exit 0, using the exact
  CI 692 executable API artifact (source `01bfb09bd1a384b1dbc098701bb613f0b2a3ffbd`;
  SHA-256 `f97ad83fa39bb411b4a7caaff0622c77c3f2c9b60b160f02614f626d40c4fedf`).
  Relevant media, short-video, post, platform storage, migrations and both container FFmpeg
  definitions were unchanged at `851213a`. The disposable fixture used fresh PostgreSQL 16.16
  with 89 migrations, Redis 8, a private S3Proxy 4.4.0 loopback stand-in, and the repository's
  exact AMD64 FFmpeg/FFprobe `n8.1.2-50-g1a748fe2cd-20260831` archive (SHA-256
  `c733b4b2951e5957e15505f788b2c65a7a41b6da4b289e295852cc38079b4d2b`) with the required
  transcoder and usual single-worker settings.
- Actual signed MP4 upload and completion led to READY for three assets derived from an original
  generated silent 854×480, 3 s fixture. A real poster, both non-upscaled 360p/480p HLS rungs,
  completed VOD playlists, signed segment redirects and MPEG-TS bytes were verified. Both
  entire segments decoded with pinned FFmpeg; source container metadata was removed, and
  unsigned storage and altered HLS signatures were denied. Exact native video post and
  PUBLIC/FRIENDS reel plus companion receipts matched; the nonfriend read/list/feed included
  only PUBLIC and refused the FRIENDS reel/companion.
- The silent generated variants actually contain only H.264 video, while the master playlist
  currently advertises AAC as well. This signaling mismatch is under separate audit; the
  checks did not establish any browser playback consequence. Positive browser/installed
  device playback, real malware scanning, configured storage and providers remain
  separately unqualified. All fixture processes stopped and private synthetic media, data
  and runtime logs were removed. No actual account, media, provider or deployment was used.

## Interim HLS codec signaling correction — 28 December 2026, 01:41 IST

- The separate native emitted-segment audit found five inaccurate codec declarations across six
  generated rungs (video-only 360p/480p and silent AAC 360p/480p/720p/1080p).
  The static manifest advertised AAC for video-only tracks and an AVC level that differed
  from five of the actual streams. No browser playback failure was inferred.
- [V1097 at 896d21e](https://github.com/ankitraj6767/nexora/commit/896d21e78a5f8e6719891536dfa25675c08b493c)
  adds nullable verified per-rung codec metadata. The focused strict Maven suite passed 49/49,
  including two actual PostgreSQL tests and generated six-rung pinned FFmpeg checks;
  fresh PostgreSQL 16.16 applied all 90 migrations. A separate exact V1096→V1097 upgrade
  retained its synthetic legacy HLS row unchanged with null codec metadata, validated
  the new constraint and refused malformed/non-HLS values.
- The compiled candidate API and worker passed 79/79 actual isolated native checks plus
  persistence of all six verified codec rows. All six emitted TS streams now matched their
  manifest: video-only 360p/480p `avc1.4d401e` without AAC; silent AAC 360p/480p, 720p and
  1080p `avc1.4d401e`, `avc1.4d401f` and `avc1.4d4028` respectively with `mp4a.40.2`.
  The candidate ran against private loopback PostgreSQL/Redis/S3Proxy and the pinned AMD64
  FFmpeg/FFprobe. Legacy or ambiguous generated information omits the optional CODECS field;
  no invented metadata, historical reconstruction, or read-time storage scan.
- This is exact synthetic native backend evidence, not browser/device playback, external
  storage/scanner/provider, ARM64, production deployment or migration qualification.

## Interim V1098 notification group totals

- The notification sample retains only three actor IDs; it cannot prove distinct counts or
  the visibility of older contributions. V1098 adds an exact group/actor ledger for new
  writes only after startup schema proof and explicit default-off rollout opt-in.
- Complete groups expose only current-visible distinct contributors and last activity;
  legacy or uncertain details are unavailable without removing an eligible base receipt.
  Block/erasure retraction and bounded group metadata retention preserve data rights.
  Synthetic fresh/upgrade and concurrency evidence does not qualify production scale,
  external providers, or activation on a mixed writer fleet.

## Requirements-to-evidence matrix

| Master section(s)                                                                                 | Priority and disposition                              | Historical starting evidence                                                                                                                                                                                                               | Required closure / verification                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Product philosophy; 2 Codename; 3 Main applications                                             | P0/P1, present + partial                              | Four app trees, shared design-token package, branding verification script; product/design docs.                                                                                                                                            | Verify distinctive responsive UI, consistent replaceable brand and real API-backed feature inventory across all roles; visual/accessibility review.                                                                                                                                                               |
| 4 Backend technology; 5 Core infrastructure                                                       | P0 present; external/later                            | Spring Boot API/realtime/workers and shared platform, Flyway, containers, Terraform; Kafka/OpenSearch/Kubernetes staged by architecture.                                                                                                   | Verify module boundaries, DB/Redis/storage/CDN/worker configuration in staging; do not introduce Kafka/OpenSearch/Kubernetes until measured trigger.                                                                                                                                                              |
| 6 Authentication                                                                                  | P0 present + partial/external                         | AuthController, OAuthController, WebauthnController, ContactChangeController; password/phone/device/MFA/passkey/session endpoints; auth/recovery/phone/OAuth smoke and browser specs.                                                      | Complete cross-client signup/verify/login, recovery, session revocation, change contact, MFA/passkey failures and logout-all tests. Real OTP and OAuth require provider credentials; disable unavailable options honestly.                                                                                        |
| 7 Onboarding                                                                                      | P0 present + partial                                  | Web onboarding routes for photo, interests, people, communities, privacy, language, notifications and profile; mobile onboarding_screen.dart.                                                                                              | Verify each of 15 specified steps (including location optional), skip/resume, exact completion and consented analytics on both clients.                                                                                                                                                                           |
| 8 Profile                                                                                         | P0 core + P1 expanded, present + partial              | ProfileController; public web user page, mobile profile/edit screens, tagged/media and community routes, profile graph specs.                                                                                                              | Reconcile every requested field, counts/mutuals, identity type and tabs against actual authorized projection; test privacy of birthday, work, education, tagged content and hidden profiles.                                                                                                                      |
| 9 Social graph                                                                                    | P0 present + partial                                  | GraphController, FriendRequestController, InteractionLimitController; block, restriction, mute, close friends and follow request routes; friends/social smoke.                                                                             | Test mutual graph presentation and effective visibility, counts/list paging, rejected writes, live block/unblock and cache/realtime invalidation.                                                                                                                                                                 |
| 10 Content; 11 Composer                                                                           | P0 text/images; P1 rich features, present + partial   | PostController CreatePostRequest supports audience, attachments, polls, location, feeling, page/community; archive, share, tagged and scheduling routes; web Composer/GifPicker and mobile composer tests.                                 | Verify all post kinds, edit/archive/save/quote/reshare/report, mention/tag/hashtag, draft isolation, custom audience, alt text, progress/cancel/retry. Scheduled posts explicitly later but present; keep intact.                                                                                                 |
| 12 Media pipeline                                                                                 | P0 photo security; P1 rich video, present + external  | MediaController, VideoTranscoder, VideoProcessingWorker, HlsController, CaptionController; signed-upload smoke, video and media browser specs; clamd provider.                                                                             | Test upload isolation, type/length limits, safe scan failure, variants, thumbnail/alt text and adaptive-video playback. Verify deployed malware scanning and CDN; no local noop scanner in prod.                                                                                                                  |
| 13 Feeds; 14 Hybrid fan-out                                                                       | P0 core + P1 intelligence, present + partial          | FeedController has following/friends/communities/discover, FeedRanker.score has all nine specified terms, outbox/feed workers and hybrid-fanout ADR.                                                                                       | Test real cursor order and retries, near/celebrity threshold, safety filter, followed-content floor, personalization off and chronological fallback. Do not reimplement the existing ranker. Benchmark only after staging.                                                                                        |
| 15 Comments; 16 Reactions                                                                         | P0 text/reactions, P1 GIF, partial qualification      | Comment moderation/pin/hide/edit/sorting, reaction API, post/direct-parent count and erasure locking (actual fresh PG49/49); web/native default-off authorized GIF read/composer and exact receipt (local web46/46, native87/87 adjacent). | Keep GIF writes off until compatible replicas/clients, positive isolated GIF upload/playback, moderation, archive/erasure and configured media staging qualification. Generic media comments explicitly later. Verify six reactions, nested depth, sorting and installed-client acceptance.                       |
| 17 Stories; 18 Reels                                                                              | P2 required growth scope, present + partial/external  | StoryController tray/archive/view/poll/reply, StoryHighlightController; shortvideo feed/watch and native reel_edit_sheet.dart; web story/reel routes, mobile stories widgets.                                                              | Walk every story media/sticker/poll/view/reply/archive and expiry; music placeholder only as explicitly requested. Verify reel edit, autoplay, preload, watch telemetry, follow and reporting in both clients; no fake music integration.                                                                         |
| 19 Messaging                                                                                      | P0 private communication + P1 rich, present + partial | MessageController covers reply/forward/unsend/hide/delivery/typing/presence, legacy and multi-asset documents/voice; ConversationController, realtime gateway, mobile offline tests and message smoke.                                     | Verify both 1:1/group membership and request gates, failed/pending/read states, reconnect, upload types, block and presence/read receipt privacy. E2EE explicitly later; transport-only copy remains honest.                                                                                                      |
| 20 Notifications                                                                                  | P0 in-app + P1 push/email, present + external         | NotificationController grouped and read routes, preference service, DeviceTokenController, FCM/APNs sender; delivery/notifications smoke, actual local synthetic SMTP/FCM/APNs24/24, and mobile preview receipt tests.                     | Test category links, grouping, preference cancellation and security privacy. Real SMTP/push, dead-token handling and recipient-device receipt require staging credentials.                                                                                                                                        |
| 21 Global search                                                                                  | P0 people/content + P1 broad, present + partial       | SearchController people/creators/posts/videos/hashtags/trending/recent/suggestions; Events/Pages/Communities independent search, mobile search tests.                                                                                      | Verify categories, filters, typo/ranking/safe exclusion and stale response fencing (#37); no disclosure through result metadata. OpenSearch only when scale demands.                                                                                                                                              |
| 22 Communities/groups; 23 Pages; 24 Events                                                        | P1/P2 requested wider features, present + partial     | Community membership/invite/moderation controllers, PageController roles/state/follow/insights, EventController attendees/RSVP/invitations/cohosts; all corresponding app routes and smoke suites.                                         | Walk explicit features including hidden/private groups, pending moderation, announcements/pins/logs, page CTA/contact, page-linked events and calendar details. Verify outsider denial, last-admin and host operations and consumer-client parity; inspect actual page-event linkage before declaring it present. |
| 25 Creator system                                                                                 | P2 requested studio, present + partial                | CreatorController dashboard, follower/engagement series, comments moderation and monetization readiness; separate 18-page studio and E2E suite; content scheduling/library/communities.                                                    | Verify creator/business roles and publishing/insights, no leaked private audience data; demographics only where lawfully permitted. Monetization readiness now, payments/payouts later.                                                                                                                           |
| 26 Privacy; 27 Blocking                                                                           | P0 present + partial                                  | PrivacySetting has 34 named controls including requested indexing, discovery, receipts, presence and visibility; VisibilityEvaluator; block handlers and recent main community filtering fix, privacy/negative-auth smoke.                 | Verify controls enforce on every backend read/write including mentions, tags, recommendation cache, threads, group rosters, SEO and media; a UI-only setting is not complete.                                                                                                                                     |
| 28 Trust and safety                                                                               | P0 present + partial                                  | ReportController, moderation decision/appeal/console routes, deterministic triage, audit trail and transparency routes, moderation smoke and staff E2E.                                                                                    | Test every report target/reason, queue severity, enforcement scope, notification, independent appeal, moderator permissions and immutable evidence access. No AI classifier claim.                                                                                                                                |
| 29 Admin panel; 30 RBAC                                                                           | P0 moderation/security + P1 ops, present + partial    | 34 admin route pages, dashboard/users/content/queues/appeals/staff/flags/incident/approvals/audit; AdminStaffController, role catalog, NegativeAuthorizationTest.                                                                          | Verify all staff writes by actual permitted roles (including passkey-only), two-person approvals, deny-by-default and log reason/before-after. Verify expected KPI and staff flows; don't assume dashboard inventory is complete.                                                                                 |
| 31 Database design; 32 DB performance                                                             | P0 correctness + conditional scale                    | 75 Flyway SQL migrations, ERD, UUIDv7, schema/architecture tests, graph counter reconciliation worker.                                                                                                                                     | Verify all entities/indexes/foreign keys, migration compatibility and query plans under synthetic load; read replicas/sharding only measured triggers and guard authoritative reads.                                                                                                                              |
| 33 Caching; 34 Domain events                                                                      | P0 consistency + P1 cache coverage                    | CACHE_DESIGN.md, CacheKey, ProfileCache, outbox drain and health metrics, event catalog; Redis authoritative exclusion ADR.                                                                                                                | Cross-check each requested cache TTL/invalidation/failure semantics and every specified event publisher/consumer with tests. No unnecessary cache or Kafka until justified.                                                                                                                                       |
| 35 Rate limits; 36 Anti-spam/bot; 37 Security                                                     | P0 present + external                                 | Platform security/rate infrastructure, RiskScorer and security review; TLS/secret and threat docs, successful negative authorization, CodeQL/dependency/container checks.                                                                  | Validate all listed endpoints, device/user/IP/risk combinations, abuse and privacy gates, admin MFA and session reuse; staging secrets/TLS/backup/access monitoring must be verified separately.                                                                                                                  |
| 38 API design; 39 Pagination                                                                      | P0 present + partial                                  | /api/v1 controllers; error envelope, OpenAPI contract generated package; signed cursor and route checks, direct-push contract.                                                                                                             | Validate cursor ownership and keyset behavior for all specified lists, no offset infinite feed; additive changes, safe HTTP statuses/no stack traces, consistent error IDs.                                                                                                                                       |
| 40 Design system; 41 Mobile nav; 42 Web nav; 43 Complete screen set; 44 UX states                 | P0/P1/P2 by feature, present + partial                | Shared design tokens; app navigation and screen tree across 4 apps; a11y/accessibility and route/browser tests; screen inventory doc.                                                                                                      | Cross-check every §43 screen and §44 state, including non-happy paths, keyboard/screen reader/dynamic text/reduced motion, actual tablet/desktop and phone layouts; no claim of visual parity from file count.                                                                                                    |
| 45 Offline / poor network                                                                         | P0 loss prevention + P1 polish, present + partial     | Mobile composer drafts, conversation_offline_test.dart, offline_test.dart and feed cache; web OfflineBanner.                                                                                                                               | Verify offline launch does not sign out, drafts survive, safe mutations and retries deduplicate; private cached data clears on logout/block/account change.                                                                                                                                                       |
| 46 Analytics; 47 Product metrics                                                                  | P0 consent, P1 breadth, partial                       | AnalyticsController, DailyMetricsWorker and admin series; activation, retention, CTR, volume and video watch rollups; client catalogues. Web-only consent/scope-fenced foreground session_ended producer verified (ce7b7ef).               | Session duration is observed consenting foreground web activity only, not universal usage or cross-device deduplication; broaden native coverage and validate event context/cohorts/KPIs without synthetic zeros.                                                                                                 |
| 48 Recommendations                                                                                | P1/P2 present + partial                               | RecommendationController/Service: people, groups, creators, topics, posts, reels; PostCandidateGenerator; topics and posts now implemented, not stale TODO.                                                                                | Test privacy opt-out and blocked/dismissed users; distinguish trending topics from person-specific interest suggestions, candidate diversity and content recommendation correctness. Later ML pipeline only with permissible data.                                                                                |
| 49 Observability; 50 Reliability                                                                  | P0 present + external                                 | Observability/runbooks docs, Prometheus rules, platform outbox metrics, API status, search fallback docs, alert validation in CI.                                                                                                          | Exercise Redis/search/provider/recommender/media degradation and alerts on synthetic staging; verify correlation/error redaction and queue recovery, not just dashboards.                                                                                                                                         |
| 51 Tests; 52 Authorization tests; 53 CI/CD                                                        | P0 present + partial/external                         | Historical starting CI: 25 successful jobs including negative authorization/API/live backend/web/admin/studio/Flutter; contract separately green; Android artifact and unsigned iOS build.                                                 | Map each §52 explicit denial and §51 journey to exact tests. Native installed-app E2E, staging/production approvals/smoke and real provider/device tests remain separate. Do not weaken checks; later canary/blue-green when warranted.                                                                           |
| 54 Flags; 55 Config                                                                               | P0/P1 present + partial                               | FeatureFlagController, RuntimeConfigController and admin routes; feed experiment guards; meta config capabilities.                                                                                                                         | Verify percentage/account/platform/country/version targeting and bounded changes audited; safe defaults, operational limits and no permanent dead flags.                                                                                                                                                          |
| 56 Internationalization                                                                           | P1 present + partial/external                         | Web i18n E2E, Flutter generated localizations/ARB and Arabic architecture, AccountPreferences locale/timezone; TranslationController configured-provider only.                                                                             | English/Hindi completeness, RTL/Unicode/date/time/number correctness, accessible locale switching; translation architecture exists but provider-dependent execution and advanced translation deferred.                                                                                                            |
| 57 Data privacy; 58 Account deletion                                                              | P0 core + external legal, partial                     | AccountLifecycleController deactivation/deletion/export/status, password confirmation, session and media cleanup tests; smoke-deletion/export and native scheduling test; consent/moderation retention commit at main.                     | Verify end-to-end grace/cancel/restore/erase/export media and discovery invisibility with synthetic accounts. Public outside-app guide absent at baseline, draft #36 candidate; mobile recovery #35. Legal/backup policy separately validated.                                                                    |
| 59 Backup/DR                                                                                      | P0 external                                           | Terraform backup module, restore drill and evidence checker; DISASTER_RECOVERY.md.                                                                                                                                                         | Conduct private synthetic restore and confirm disposable instance deletion. Record actual RPO/RTO and restore procedure; no success claim from config alone.                                                                                                                                                      |
| 60 Scaling; 61 Extraction                                                                         | Conditional later with now-safe design                | Modular boundaries, scaling strategy, ADRs, Terraform.                                                                                                                                                                                     | Phase 1 staging performance and graceful degradation first; only measured workload warrants read replica/Kafka/OpenSearch/extraction/Kubernetes/multi-region.                                                                                                                                                     |
| 62 Coding standards; 63 Contracts; 64 App version compatibility; 65 Error handling                | P0 present + partial                                  | ModuleBoundaryArchTest, typed contracts and separate contract check, MetaController minimum-versions, centralized errors; static/type/lint CI.                                                                                             | Keep backwards compatibility, validate optional/forced-security-only update and client error IDs; user-friendly failures and no secrets/stack traces.                                                                                                                                                             |
| 66 Developer experience; 67 Seed data                                                             | P1 present + partial                                  | Root nine required docs, Docker Compose, script seed-dev.sh, synthetic verification.                                                                                                                                                       | Reconcile stale README bootstrap/mobile/port/test counts against current commands; verify clean onboarding with synthetic data only.                                                                                                                                                                              |
| 68 Quality; 69 No fakes                                                                           | P0 acceptance + P1/P2 per scope                       | Capability fields explicitly distinguish provider availability/E2EE/moderation classification; tests prevent fake claims; UI, API and docs exist.                                                                                          | Reject inert controls, false availability and unverified claims; trace implementation to backend and applicable UI/API/DB/auth/analytics/logs/error/state/a11y/tests.                                                                                                                                             |
| 70 Execution phases; 71 Priorities; 72 First launch; 73 Scale; 74 Quality gates                   | P0 first + P1/P2 scope + conditional later            | Phase 0–6 implementation exists with broad CI; staging/load evidence only local smoke.                                                                                                                                                     | Follow dependencies, not narrower MVP-only scope: make P0 launch safe first, then verify rich/creator/intelligence features and the complete screen inventory. Use staged 1k/10k/100k benchmarks only after deployment; feature done requires all §74 evidence.                                                   |
| 75 Required architecture/product outputs; 76 Execution behavior; 77 Safe changes; 78 Coding rules | P0 process + P1 ongoing                               | All 20 named §75 docs, repository structure, tests, additive API and documented invariants; current branch unprotected.                                                                                                                    | Audit documents against current source, serialize main integration and exact CI, preserve functionality/permissions; no destructive migrations, fake returns, lint/test bypass, or secret logging.                                                                                                                |
| 79 Visual direction; 80 Microinteractions; 81 Optimistic UI; 82 Realtime selectivity              | P1 polish + P0 safety, partial                        | Design tokens, existing optimistic components, composer feedback and realtime/message/notification integration.                                                                                                                            | Verify premium original visual result, interaction performance and rollback on rejected writes; security-sensitive changes wait for confirmed results; use WebSocket only for appropriate live channels.                                                                                                          |
| 83 SEO; 84 Web performance; 85 Mobile performance                                                 | P0 privacy + P1 performance, present + partial        | Public routes, sitemap route/robots, SEO metadata; Chromium Core Web Vitals, bundle budgets, Flutter host scroll perf and release APK budget green.                                                                                        | Verify private content noindex/404/meta/OG/sitemap, responsiveness on actual devices, startup/memory/video preload/battery and public landing bundle. No device metric inferred from host test.                                                                                                                   |
| 86 Moderation operations; 87 Audit logging                                                        | P0 present + partial                                  | Admin queue/case panels, case content browser, policy/appeals, append-only AuditWriter and audit seal verification.                                                                                                                        | Verify severity and filters, rationale/evidence minimization, cross-role denied access, required actor/action/target/reason/before-after and tamper detection.                                                                                                                                                    |
| 88 Deployment; 89 Environments; 90 Cost                                                           | P0 external + P1 ops                                  | AWS Terraform/ECS deployment workflow and vercel.json optional container setup; cost model, separate environment docs; deployment skipped at baseline.                                                                                     | Choose one coherent deployment, configure isolated synthetic staging vs production, cost limits, DNS/TLS, secrets, provider/store and backup gates. No automated release before operator readiness.                                                                                                               |
| 91 Future features                                                                                | Explicitly later                                      | Modular architecture permits calls/live/commerce/payments/ads/AI/channels; translation adapter present but provider-gated.                                                                                                                 | Do not prioritize speculative integrations before core quality; monitor readiness and only plan confirmed future scope.                                                                                                                                                                                           |
| 92 Status doc; 93 Definition of done                                                              | P0 process                                            | TODO.md and matrix but older entries conflict with current code (e.g. ranker and session status); CI run evidence.                                                                                                                         | Keep traceability/current TODO updated with exact implementation and verification; no feature marked done on screenshot or code presence.                                                                                                                                                                         |
| 94 First execution task; 95 Foundation; 96 Core social; 97 ADRs                                   | P0 present + partial                                  | Required product/architecture docs, four clients, foundation modules and 12 ADRs; backend/contract/browser green at the historical starting baseline, not on every current revision.                                                       | Reconcile all requested architecture outputs and developer setup; verify full core E2E including native/real providers before advancing dependent launches.                                                                                                                                                       |
| 98 Avoid mistakes; 99 Success criteria; 100 Final product expectation                             | P0 safety + full requested end-state                  | Modular monolith, signed media, backend RBAC/visibility, typed contracts, multiple clients, infra/tests; no measured production capacity claim.                                                                                            | Enforce prohibitions and verify real functionality across all requested modules through phase 6. Preserve explicit later/conditional scale and revenue features; never promise unlimited scale, legal approval, E2EE or fake integrations.                                                                        |

## Action queue (dependency-first)

1. **P0/verification, all workstreams:** Preserve green baseline and exact commit gate. Review current
   safety denials and core web/native journeys against §52 and §72; don't repeat existing completed
   features. Test synthetic identities only.
2. **P0 web/native account lifecycle:** Reconcile #36 public deletion guide and #35 recovery guidance
   against main, validate correct authenticated action and no bypass; prove synthetic deletion, grace and
   cancellation on real native runtime where feasible. Keep verification and publication separate.
3. **P0 admin/security:** Confirm privilege-separated staff write operations, moderation queue through
   independent appeal, restricted evidence and audit. Reconcile outdated notes only with source/tests.
4. **P1 correctness:** Fence stale mobile search (#37), test offline/publish receipts and browser focus
   navigation/draft regressions. Integrate change only if current-main behavior and tests support it.
5. **P1 identified feature gaps:** qualify the implemented default-off GIF comment clients and staged media path (§15),
   broaden consent-gated metric coverage beyond foreground web (§46–47); inspect
   mutual relationships, page-events linkage, complete group/community and profile tab parity (§8–9,
   22–24). Prioritize according to dependency and verified acceptance risk; don't invent functionality.
6. **P1/P2 wider acceptance:** Run every §43 screen/§44 state checklist across web/mobile/admin/studio;
   verify rich media/stories/reels, creator and heuristic recommendations to the master brief, not only §72.
   Accessibility/SEO/privacy and failure behavior are required, not cosmetic extras.
7. **Release:** Prepare exact unsigned native build runtime checks, signed release instructions and
   provider/staging restore evidence; reconcile draft #27 and failed workflow evidence without weakening
   checks. Operator-only production promotion, external credentials, legal clearance and store submission
   remain separate from code completion. Record exact handoff SHA and go/no-go.

See [client handoff](operations/CLIENT_HANDOFF_2027-01-06.md) for the dated development/deployment
split. A release blocker is unresolved until a reproducible exact-revision result or a verified
external prerequisite closes it.
