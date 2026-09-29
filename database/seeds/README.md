# Seed data

There are no SQL seed files, and this directory exists to say so. Development data is created by driving the
HTTP API:

```bash
scripts/run-api.sh                       # the API must be running locally
scripts/seed-dev.sh [BASE_URL] [APP_LOG] # defaults: http://localhost:8080, /tmp/boot12.log
```

The app log is needed because the local mail provider writes email verification codes to it instead of sending
them. The script refuses to run against anything that is not local (`NEXORA_SEED_ALLOW_REMOTE=1` overrides it; do
not use that on a shared environment, because the seeded accounts share a password that the script prints).

## What it creates

Eight fictional accounts plus a staff account (`SENIOR_MODERATOR`, for `apps/admin`), a small hand-built follow and
friendship graph, posts with hashtags, comments and uneven reactions, a direct conversation, a pending message
request and a group conversation, a public community and a private one (each with members and a post), a published
page with followers and a post, an upcoming event with RSVPs, a text story, and one report in the moderation queue.
The summary at the end lists every handle and the shared password.

## It is idempotent

Handles, slugs and titles are fixed. An existing account is signed in rather than registered, and every step reads
back what an earlier run created before creating it (a `[seed:<key>]` marker in post bodies, slugs for communities
and pages, the title of a still-upcoming event, the text of a still-live story). Re-running tops up what has expired
or is missing and does not double any count. Two deliberate exceptions: a group conversation has no natural key, so
each run adds one; and a story or event that has expired is replaced with a fresh one.

## Why not SQL

A SQL seed bypasses every invariant the application maintains. It would produce a post with no outbox row (never
reaches a feed or the search index), a follow edge with no counter update, a one-directional friendship, a password
that fails the policy, or an account in a state no registration can reach. Each looks fine in the database and
breaks a screen. Seeding through the API means the data is, by construction, data the product can create: it passes
validation, raises the same domain events, writes the same audit rows and fans out through the same drain worker. A
failing seed step is a real defect in a write path.

The only direct writes are role grants (`SENIOR_MODERATOR` for the staff account, `CREATOR` for the page owner).
Granting a role over HTTP requires `admin:role:grant`, which only `ADMIN` holds, and `ADMIN` requires a passkey — so
the first grant in any deployment has to come from the database.

Reference data the schema itself needs (enums, permission catalogues, default settings) belongs in a Flyway
migration under `database/migrations`, not here.
