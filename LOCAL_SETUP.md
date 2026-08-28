# Local Setup

Target: from a clean clone to a running stack in under ten minutes.

## Prerequisites

| Tool    | Version                   | Check                                                                                 |
| ------- | ------------------------- | ------------------------------------------------------------------------------------- |
| Java    | 21+ (Temurin recommended) | `java -version`                                                                       |
| Maven   | 3.9+ (or use `./mvnw`)    | `mvn -v`                                                                              |
| Node    | 22+                       | `node -v`                                                                             |
| pnpm    | 9+                        | `pnpm -v` — install with `corepack enable && corepack prepare pnpm@9.15.4 --activate` |
| Flutter | 3.44+                     | `flutter --version` (mobile only)                                                     |
| Docker  | 24+ with Compose v2       | `docker compose version`                                                              |

ffmpeg is only needed to run the media worker outside Docker: `brew install ffmpeg` /
`apt install ffmpeg`.

## Steps

The backend is runnable now. The web, admin and mobile apps are not yet implemented — steps 6 to 8
are the intended shape, not something that works today. See `TODO.md` for what exists.

```bash
# 1. Configuration. Every value in .env.example is a local-only placeholder.
cp .env.example .env

# 2. Start PostgreSQL, Redis and MinIO, and export the connection settings.
#    Read the port note below before substituting `docker compose up` for this.
eval "$(scripts/dev-up.sh)"

# 3. Backend. Flyway applies every migration at startup; there is no separate
#    migrate step and no second migration path.
cd backend/api && mvn spring-boot:run     # http://localhost:8080

# 4. Verify it came up correctly (new terminal)
#    Pipe the API through `tee` when you start it, because the suites read
#    verification codes out of the log:
#      ... spring-boot:run 2>&1 | tee /tmp/nexora-api.log
scripts/verify-all.sh http://localhost:8080 /tmp/nexora-api.log   # 158 assertions

# --- not implemented yet ------------------------------------------------
# pnpm install && pnpm dev:web            # http://localhost:3000
# pnpm dev:admin                          # http://localhost:3100
# cd apps/mobile && flutter run
```

## A port collision will silently give you the wrong database

Read this before running `docker compose up` directly.

The compose file publishes PostgreSQL on 5432 and Redis on 6379. Those are the right defaults, and on
a developer machine they are frequently already taken — by Homebrew, by Postgres.app, by another
project. The failure mode is not a clear error:

- the container starts and reports healthy;
- `docker ps` shows `0.0.0.0:5432->5432/tcp`, because that mapping is inside the Docker VM;
- the application connects successfully — **to the other server**;
- your migrations, your rows and your Redis keys all go somewhere you are not looking.

This happened during development of this repository, twice. The application had been reading a
Homebrew Redis 8.4 and a host PostgreSQL for an hour before the mismatch was spotted, and it was only
spotted because that other PostgreSQL happened to have a role our container did not.

`scripts/dev-up.sh` exists for this. It publishes PostgreSQL on **55432** and Redis on **56379**,
warns if even those are occupied, and prints the exact environment the backend needs. Override with
`POSTGRES_PORT` and `REDIS_PORT` if you prefer different ones.

```bash
eval "$(scripts/dev-up.sh)"        # start and export
scripts/dev-up.sh --print          # just the exports
scripts/dev-up.sh --down           # stop
```

If you insist on the defaults, confirm what is actually answering before trusting it:

```bash
docker exec nexora-postgres psql -U nexora -d nexora -c "select 1"   # the container
psql -h localhost -p 5432 -U nexora -d nexora -c "select 1"          # what your app will reach
```

## Ports

| Service        | Port      | Notes                                                                                                    |
| -------------- | --------- | -------------------------------------------------------------------------------------------------------- |
| API            | 8080      | `/api/v1`, `/swagger-ui.html`, `/actuator/health`                                                        |
| Realtime       | 8081      | `/ws` — not implemented yet                                                                              |
| Web            | 3000      | not implemented yet                                                                                      |
| Admin          | 3100      | not implemented yet                                                                                      |
| PostgreSQL     | **55432** | `nexora` / `nexora` / `nexora_local_only`. 5432 in the compose default; `dev-up.sh` moves it — see above |
| Redis          | **56379** | no password locally. 6379 in the compose default; `dev-up.sh` moves it                                   |
| MinIO API      | 9000      | `nexora_minio` / `nexora_minio_local_only`                                                               |
| MinIO console  | 9001      |                                                                                                          |
| Mailpit        | 8025      | **All local email lands here.** `NEXORA_MAIL_PROVIDER=log` also prints to the console                    |
| OTel collector | 4317/4318 |                                                                                                          |
| Prometheus     | 9090      |                                                                                                          |
| Grafana        | 3001      | `admin` / `admin`                                                                                        |

## Seeded accounts

> **Status: not implemented.** `database/seeds/` is empty and there is no `pnpm bootstrap` yet. To get
> a usable account today, register one through the API — `scripts/smoke-auth.sh` does exactly that, and
> the verification code appears in the API console because the mail provider is `log`.

The intended seed set, for when the seeder lands. Password for all: `Nexora_Local_123!`

| Handle               | Role                 | Purpose                                                       |
| -------------------- | -------------------- | ------------------------------------------------------------- |
| `priya`              | `USER`               | Everyday user with friends, follows, posts (`PERSONAS.md` P1) |
| `rehan`              | `CREATOR`            | Creator with followers and short videos                       |
| `meenakshi`          | `USER`               | Owner of a seeded community                                   |
| `sanjay`             | `BUSINESS`           | Business account with a page                                  |
| `vikram`             | `USER`               | Privacy-maximal settings — useful for testing denials         |
| `blocked_user`       | `USER`               | Has blocked `priya`, for block-semantics testing              |
| `admin@nexora.local` | `ADMIN`              | Admin console. MFA enrolment prompted on first login          |
| `mod@nexora.local`   | `MODERATOR`          | Moderation queues, with seeded cases                          |
| `tsa@nexora.local`   | `TRUST_SAFETY_ADMIN` | Policy and severe decisions                                   |

`NEXORA_BOOTSTRAP_ADMIN_ENABLED` is honoured **only** when `NEXORA_ENV` is `local` or `test`. The
application refuses to start if it is `true` in staging or production.

## What runs where

Local development uses no external provider. Every integration has a `log` or `noop` implementation:

| Concern          | Local                                | Effect                                                                           |
| ---------------- | ------------------------------------ | -------------------------------------------------------------------------------- |
| Email            | `NEXORA_MAIL_PROVIDER=log` + Mailpit | Verification links printed and captured at :8025                                 |
| SMS / OTP        | `NEXORA_SMS_PROVIDER=log`            | The code is printed to the API console                                           |
| Push             | `NEXORA_PUSH_PROVIDER=noop`          | In-app notifications work; push is a no-op and the UI does not pretend otherwise |
| Malware scanning | `NEXORA_MALWARE_SCANNER=noop`        | Uploads skip scanning locally. In production it **fails closed**                 |
| Object storage   | MinIO                                | Same S3 API path as production                                                   |
| Search           | `NEXORA_SEARCH_ENGINE=postgres`      | PostgreSQL FTS                                                                   |
| Events           | `NEXORA_EVENTS_TRANSPORT=inprocess`  | Outbox drain publishes in-process                                                |
| OAuth            | unconfigured                         | Provider buttons are **hidden**; the endpoint returns `501 NOT_IMPLEMENTED`      |

You never need production credentials to build, test or debug a feature. If you think you do, the
abstraction is missing and that is the bug to fix.

## Common tasks

```bash
# --- works today --------------------------------------------------------
# Rebuild and install the shared kernel plus the API
scripts/mvnq.sh -pl api -am install -DskipTests

# Start a clean database. Flyway re-applies every migration on the next boot.
docker compose -f infrastructure/docker/docker-compose.yml rm -sf postgres
docker volume rm nexora_postgres-data
eval "$(scripts/dev-up.sh)"

# Verify (needs the API log; see step 4 above)
scripts/verify-all.sh http://localhost:8080 /tmp/nexora-api.log
scripts/verify-schema.sh          # schema invariants only, no API needed

# Add a migration: create database/migrations/V1NNN__description.sql and restart
# the API. Flyway applies it at boot. Editing an applied migration changes its
# checksum and Flyway will refuse to start - drop the volume and rebuild instead.

# --- not implemented yet -----------------------------------------------
# pnpm install && pnpm verify
# cd backend && ./mvnw test
# pnpm --filter @nexora/contracts generate
# cd apps/mobile && flutter test
```

## Troubleshooting

| Symptom                                                        | Cause                                                                 | Fix                                                                                 |
| -------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Backend exits at startup with `CHANGE_ME` in the message       | A required secret is still a placeholder                              | Set it in `.env`. This check is deliberate                                          |
| Backend exits with "endpoint has no authorization declaration" | A controller method lacks `@PermitAnonymous` or `@RequiresPermission` | Add the declaration. Deny-by-default is intentional (`adr/0007`)                    |
| `Connection refused: localhost:5432`                           | Compose not up, or still starting                                     | `pnpm infra:logs`; PostgreSQL takes ~5 s                                            |
| Flyway checksum mismatch                                       | An applied migration was edited                                       | Migrations are immutable once applied. `pnpm infra:reset`, or write a new migration |
| `INVALID_CURSOR` while clicking around                         | A cursor from another account or endpoint, or older than 1 hour       | Expected — cursors are bound to `{principal, endpoint}` (`adr/0006`)                |
| `404` on a post you can see in the database                    | The privacy gate denied it                                            | Expected. Check audience, block state and the viewer's relationship                 |
| `429` on login after a few attempts                            | Rate limiter working                                                  | Wait, or `docker compose exec redis redis-cli FLUSHDB` locally                      |
| Login fails while Redis is down                                | Security-critical limiters **fail closed** by design (`adr/0003`)     | Start Redis. This is not a bug                                                      |
| Media stuck in `PROCESSING`                                    | Worker not running, or ffmpeg missing                                 | Start `nexora-workers`; check `NEXORA_FFMPEG_PATH`                                  |
| MinIO `NoSuchBucket`                                           | Bootstrap did not run                                                 | `pnpm bootstrap`                                                                    |
| Verification email never arrives                               | It is in Mailpit, not your inbox                                      | http://localhost:8025                                                               |
| Testcontainers cannot start                                    | Docker not running, or no socket permission                           | Start Docker; on Colima set `DOCKER_HOST`                                           |
| Flutter build fails on iOS                                     | Pods out of date                                                      | `cd apps/mobile/ios && pod install`                                                 |
| Web shows a stale API type                                     | Contracts not regenerated                                             | `pnpm --filter @nexora/contracts generate`                                          |

## Running only what you need

Most backend work needs only `api`:

```bash
pnpm infra:up && pnpm backend:run
```

Add `nexora-workers` when touching media, feeds, notifications or retention; add `nexora-realtime`
when touching messaging or presence. `scripts/dev.sh` starts all three with prefixed logs.
