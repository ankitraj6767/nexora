# Database access: roles and read-replica routing

Two things decide what a connection to PostgreSQL may do and where it lands: **which login** it uses
(§2), and, when a read replica is configured, **which server** the router picks (§3). Both are
implemented in `backend/platform/.../persistence` and `database/migrations/V1050`.

## 1. Summary

| Concern           | Mechanism                                                                                          | Default when unset                         |
| ----------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Application login | `SPRING_DATASOURCE_USERNAME/PASSWORD` — a non-owner member of `nexora_app` (`nexora_api`)          | whatever is set (the owner, pre-V1050)     |
| Migration login   | `NEXORA_DB_MIGRATION_USER/PASSWORD` (and optional `NEXORA_DB_MIGRATION_URL`) → Flyway              | the `SPRING_DATASOURCE_*` values           |
| Where Flyway runs | `NEXORA_FLYWAY_ENABLED` (services) + the one-off migrate task (`--nexora.migrate-only`), §2.5      | `true`: every service migrates at startup  |
| Privileges        | V1050: DML on everything, append-only tables narrowed, default privileges for future tables        | —                                          |
| Runtime DDL       | Two `SECURITY DEFINER` functions (partition create / drop), `EXECUTE` to `nexora_app` only         | —                                          |
| Read replica      | `NEXORA_DB_REPLICA_URL` → routing data source                                                      | no routing bean, one pool, primary for all |
| Read-your-writes  | Request pin + principal pin in Redis for `NEXORA_DB_REPLICA_PIN_WINDOW` (5 s)                      | —                                          |
| Lag guard         | `pg_last_xact_replay_timestamp` probe every 2 s; above `NEXORA_DB_REPLICA_MAX_LAG` (2 s) → primary | —                                          |

## 2. Roles

### 2.1 Model

```
nexora_admin / nexora (owner)   owns every table, function and sequence. Flyway only.
  │                             Also the break-glass login. Never the application's pool.
  │ ALTER DEFAULT PRIVILEGES → nexora_app
  ▼
nexora_app  (NOLOGIN group)     DML on every table and sequence, never TRUNCATE/REFERENCES/TRIGGER,
  │                             nothing on flyway_schema_history, EXECUTE on the two DDL functions.
  ▼
nexora_api  (LOGIN)             member of nexora_app, owns nothing. SPRING_DATASOURCE_USERNAME.
```

An owner cannot be revoked from, so the `REVOKE UPDATE, DELETE` on `security_audit_event` in V1011
bound nobody while the application connected as the owner. With the split, it binds every query the
application runs.

Append-only tables (`nexora_append_only_policy()` in V1050 is the single list; add a table there with
`CREATE OR REPLACE` in a new migration):

| Table                         | `nexora_app` holds       | Why                                                                                                 |
| ----------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------- |
| `security_audit_event`        | `SELECT, INSERT`         | Audit log. Also the V1008 trigger, which binds the owner too                                        |
| `privacy_consent_record`      | `SELECT, INSERT`         | Consent ledger: a withdrawal is a new row; erasure retains it                                       |
| `featureflags_config_history` | `SELECT, INSERT`         | Runtime-config change history                                                                       |
| `moderation_decision`         | `SELECT, INSERT, UPDATE` | Reversal and confirmation mark the row (`reversed_at`, `confirmed_by`); a decision never disappears |

The policy is applied to the parent **and every partition**: a partition is a table in its own right,
and a direct `UPDATE security_audit_event_p202601` is checked against the partition's grants, not the
parent's. Foreign-key cascades are unaffected — PostgreSQL runs referential actions as the
referencing table's owner, so deleting a `moderation_case` still removes its decisions.

### 2.2 Runtime DDL

The application performs exactly two ownership-requiring operations, both in
`platform/persistence`:

| Operation                      | Caller                                               | Now goes through                                 |
| ------------------------------ | ---------------------------------------------------- | ------------------------------------------------ |
| Create next months' partitions | `PartitionProvisioningWorker`, `AnalyticsEventStore` | `nexora_ensure_month_partition(parent, month)`   |
| Drop expired partitions        | `PartitionRetentionWorker`                           | `nexora_drop_month_partition(parent, partition)` |

Both are `SECURITY DEFINER`, owned by the migration role, `search_path` pinned to `public, pg_temp`,
`EXECUTE` revoked from `PUBLIC` and granted to `nexora_app`. `ensure` accepts only an existing
range-partitioned table and re-narrows a new partition of an append-only table. `drop` accepts only a
`<parent>_pYYYYMM` name that the catalogue confirms is a partition of `<parent>`, and refuses every
append-only parent. Neither lets the application do anything its grants did not already imply
(adding an empty partition; removing rows it may already `DELETE`).

The alternative — handing those two jobs the migration credential — was rejected: it would give the
application arbitrary DDL to run two statements. No other runtime DDL exists (checked: `CREATE`,
`ALTER`, `DROP`, `TRUNCATE`, `DETACH`, `REFRESH`, `LOCK`, advisory locks across `backend/*/src/main`).
`AnalyticsEventStore.dropPartitionsBefore`, which issued `DROP TABLE` directly and had no callers, has
been deleted: `analytics_event` partitions are dropped by `PartitionRetentionWorker` (13 months) through
the definer function like every other table. `NoRuntimeDdlArchTest` fails the build if a `DROP TABLE`,
`TRUNCATE`, `ALTER TABLE`, `CREATE TABLE` or `DETACH PARTITION` literal reappears in main sources.

### 2.3 Bootstrap on RDS (once per database)

Terraform creates the `<prefix>/database/app` secret (username `nexora_api`, a generated password) but
not the role: the database is in isolated subnets with no route from where Terraform runs, and a
`postgresql` provider would make every plan depend on reaching it.

1. Deploy a release containing V1050 with `use_dedicated_database_role = false`. Flyway (still the
   master) applies the grants; nothing changes for the application yet.
2. Create the login as the master, from something inside the VPC. The API image has no shell, so
   use a one-off `postgres:17-alpine` Fargate task in the private subnets with the tasks security
   group and ECS Exec (the repository does not define this task; it is an ad-hoc run). Inject
   `PGHOST`, `PGUSER`, `PGPASSWORD` from `<prefix>/database/master` and `APP_PASSWORD` from
   `<prefix>/database/app`, copy in `infrastructure/docker/postgres/app-role.sql`, then:

   ```bash
   psql "sslmode=require dbname=nexora" -v ON_ERROR_STOP=1 \
        -v app_user=nexora_api -v app_password="$APP_PASSWORD" \
        -f app-role.sql
   ```

   `app-role.sql` is idempotent and ends by printing `owns_tables = f`, `member_of_nexora_app = t`.
   Stop the task afterwards; it holds the master credential.

3. Set `use_dedicated_database_role = true` and apply. The services restart with
   `SPRING_DATASOURCE_*` from the app secret and `NEXORA_DB_MIGRATION_*` from the master secret.
4. Confirm: the API logs `Database login 'nexora_api' is not the schema owner`, and
   `nexora_db_app_role_privileged` is `0` on every task. Alert on `== 1`.

Rollback is step 3 in reverse (`false`), which restores the master for both. On Kubernetes the
equivalent switch is the optional `nexora-db-roles` Secret (`infrastructure/kubernetes/base/api.yaml`).

### 2.4 Rotation

The application login rotates independently of the master (Secrets Manager rotation, single-user
strategy, `ALTER ROLE nexora_api PASSWORD …` run as the master). Tasks pick up the new value on
restart.

### 2.5 Migrations as a one-off task

Flyway used to run inside every JVM service at startup, so every long-running task held the schema
owner's credential in its environment. It now runs as a separate, short-lived **migrate task**, and the
services can be started without it.

**The switch.** `spring.flyway.enabled: ${NEXORA_FLYWAY_ENABLED:true}`. Unset (local development, the
regression stack) nothing changes: the api and workers migrate at startup as before. Deployed services
set `NEXORA_FLYWAY_ENABLED=false` and skip Flyway entirely; realtime never migrates regardless.

**The task.** The workers image run with `--nexora.migrate-only` (or `NEXORA_MIGRATE_ONLY=true`):
`NexoraWorkersApplication` hands over to `platform/persistence/migrate/MigrateOnlyTask`, which boots
Flyway's auto-configuration and nothing else (no web server, JPA, Redis, scheduler or component scan),
applies the migrations, and exits `0` — or `1` on any failure, including a migration left pending. It
reads the same `spring.flyway.*` settings as the services (owner login from `NEXORA_DB_MIGRATION_*`,
`validate-on-migrate`, `clean-disabled`) and forces `spring.flyway.enabled=true`, so a copied service
environment cannot turn it into a no-op that reports success. The workers image carries
`database/migrations` at `/nexora/migrations` (`NEXORA_FLYWAY_LOCATIONS=filesystem:/nexora/migrations`),
so a deploy applies exactly the SQL built and scanned with that release.

| Runtime        | Migrate task                                                                                   | Services                                                                         | Ordering                                                                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ECS            | `<prefix>-migrate` task definition (`migrate_task_enabled = true`); no task role, owner secret | `NEXORA_FLYWAY_ENABLED=false`, no `NEXORA_DB_MIGRATION_*` injected               | `deploy.yml` "Run migrations" (with `vars.MIGRATE_TASK_ENABLED == 'true'`) registers the release image, `run-task`, waits, needs exit 0 before `Deploy api` |
| Kubernetes     | `base/migrate.yaml` Job, `nexora-db-migration` Secret, egress to 5432 only                     | `NEXORA_FLYWAY_ENABLED=false` in api/workers; `nexora-db-roles` = app login only | apply the Job, `kubectl wait --for=condition=complete job/migrate`, then the rest (commands in the file header)                                             |
| Docker Compose | `migrate` service, profile `migrate`: `docker compose --profile migrate run --rm migrate`      | not containerised here (the api runs on the host with the default `true`)        | a containerised api would `depends_on: migrate: service_completed_successfully`                                                                             |

If the order is skipped, the api is still safe: Hibernate validates the schema at startup
(`ddl-auto: validate`), so a pod started against a schema behind its code fails its startup probe and
never takes traffic.

**Turning it on (ECS)**, after §2.3 (the application login must exist first):

1. `use_dedicated_database_role = true` and `migrate_task_enabled = true`; apply. The services now
   receive only the application login and `NEXORA_FLYWAY_ENABLED=false`; the master secret is referenced
   by the migrate task definition alone.
2. Set the repository/environment variable `MIGRATE_TASK_ENABLED=true`. The deploy role additionally
   needs `ecs:RunTask`, `ecs:DescribeTasks` and `iam:PassRole` on the execution role
   (`docs/operations/DEPLOYMENT.md`).
3. Deploy. The workflow log shows `migrate task … exited 0` before `Deploy api`.

Rollback: `migrate_task_enabled = false` restores in-service Flyway and the `NEXORA_DB_MIGRATION_*`
injection; unset `MIGRATE_TASK_ENABLED`.

**What remains.** The services' shared ECS _execution_ role (the agent's, not the application's) can
still read the database secret, because `SPRING_DATASOURCE_URL` is its `jdbc_url` key; the application
process never receives the owner password. A dedicated secret for the URL would let the services'
execution role drop the master secret entirely. Separately, before this change no image contained
`database/migrations`, so in-service Flyway in a deployed task resolved no migrations at all; only the
workers image carries them now, which is another reason to run migrations through the task.

## 3. Read-replica routing

Off unless `NEXORA_DB_REPLICA_URL` is set. Off means **no** routing bean, **no** second pool, **no**
monitor thread: Spring Boot builds the single `spring.datasource` pool as before.

### 3.1 Decision

`ReadRoutingPolicy`, evaluated when a transaction takes its first connection (the router sits behind
a `LazyConnectionDataSourceProxy`, so the read-only flag is known by then):

1. not a read-only transaction → **primary** (`write`)
2. inside `DatabaseRouting.onPrimary(…)` → **primary** (`forced`)
3. not on an HTTP request thread → **primary** (`background`) — schedulers, workers, outbox handlers,
   `@Async`, realtime callbacks and startup never read from the replica
4. this request already committed a write → **primary** (`request_pinned`)
5. replica lagging beyond `max-lag` → **primary** (`replica_lagging`); unreachable or no probe in 3
   intervals → **primary** (`replica_unavailable`)
6. principal pinned in Redis → **primary** (`principal_pinned`); Redis unanswerable → **primary**
   (`pin_unknown`)
7. otherwise → **replica** (`read_only`)

A replica that refuses a connection after being chosen costs one read the connection timeout (1 s),
falls back to the primary (`replica_failover`) and is skipped until its next probe.

Flyway always uses the primary: `spring.flyway.url` is explicit and opens its own connection.

### 3.2 Read-your-writes

When a non-read-only transaction on a request thread commits, the router pins:

- the rest of the request (request attribute), and
- the principal in Redis for `pin-window` (5 s): `nexora:v1:dbpin:u:<userId>` and, when the client
  sent `X-Nexora-Device-Id`, `nexora:v1:dbpin:d:<sha256(deviceId)>`. The device key is what carries
  the guarantee across sign-in, where the writing request is anonymous and the next is not.

The pin lookup happens at most once per request. A rollback pins nothing. A primary connection used
outside any transaction (auto-commit) pins the request only — it cannot be told apart from a read.

Redis failure is fail-safe: a failed lookup routes to the primary, and after any failure (lookup or
pin write) the instance stops trusting the store for one pin window.

Consequences worth knowing:

- A service method that only reads but is annotated `@Transactional` (read-write) pins its caller.
  Mark read paths `@Transactional(readOnly = true)` to benefit from the replica.
- A read whose result is **cached** beyond the pin window (a principal's roles after a revocation,
  written by a different principal) can cache a replica-stale value for the cache TTL. Wrap such
  loads in `DatabaseRouting.onPrimary(…)`. Every `PrincipalLoader.load` — the Redis principal cache
  fill included — now runs forced to the primary: `PrincipalLoaderPrimaryPinning`
  (`platform/persistence/routing`) wraps the loader bean outside its transactional proxy, so the HTTP
  filter, the realtime handshake and the security module are all covered (`reason="forced"`).
- `max-lag` must not exceed `pin-window`, or a pin can expire before the replica has the write. The
  monitor logs a warning at startup if it does.

### 3.3 Configuration

| Variable                               | Default                          | Meaning                                   |
| -------------------------------------- | -------------------------------- | ----------------------------------------- |
| `NEXORA_DB_REPLICA_URL`                | empty (off)                      | Replica JDBC URL (RDS reader endpoint)    |
| `NEXORA_DB_REPLICA_USERNAME/PASSWORD`  | the `SPRING_DATASOURCE_*` values | Roles replicate, so usually unset         |
| `NEXORA_DB_REPLICA_PIN_WINDOW`         | `5s`                             | Principal pin after a write               |
| `NEXORA_DB_REPLICA_MAX_LAG`            | `2s`                             | Lag above which all reads use the primary |
| `NEXORA_DB_REPLICA_LAG_CHECK_INTERVAL` | `2s`                             | Probe interval; stale after 3             |
| `NEXORA_DB_REPLICA_POOL_SIZE`          | `10`                             | Replica pool ceiling                      |

Set it on the API only. Workers and realtime would never route to it.

The replica pool is deliberately not a `DataSource` bean, so it is not part of the `db` readiness
check: a replica outage must not take API pods out of the load balancer when the router already
absorbs it.

### 3.4 Metrics

| Metric                                   | Meaning                                                             |
| ---------------------------------------- | ------------------------------------------------------------------- |
| `nexora_db_route_total{target, reason}`  | Connection acquisitions by target (`primary`/`replica`) and reason  |
| `nexora_db_replica_lag_seconds`          | Lag at the last probe; NaN when the probe failed                    |
| `nexora_db_replica_available`            | 1 when reads may use the replica                                    |
| `nexora_db_pin_store_failures_total{op}` | Redis pin lookups/writes that failed (fail-safe engaged)            |
| `nexora_db_app_role_privileged`          | 1 when the application login can modify the audit log (§2.3 step 4) |
| `hikaricp_*{pool="nexora-replica"}`      | Replica pool                                                        |

Replica share: `sum(rate(nexora_db_route_total{target="replica"}[5m])) / sum(rate(nexora_db_route_total[5m]))`.
A share near zero with the replica healthy usually means read paths are not `readOnly` (§3.2).

### 3.5 Turning it off

Unset `NEXORA_DB_REPLICA_URL` and restart. There is no partial state to clean up; pins in Redis expire
on their own.

### 3.6 Read-only audit of hot GETs (before enabling a replica)

Checked: every `GET` route in `feed`, `analytics`, `admin` and `security` and the service method behind it.
All already run in `@Transactional(readOnly = true)` — `FeedService.read` (every feed kind),
`FeedExperimentService.overview`, `MetricQueryService.series/cohorts`, `AdminDashboardService.overview`,
`AdminDashboardSeriesService.series`, `AdminUserService.search/read`, `StaffRoleService.*` reads,
`AnnouncementService.list/read/forViewer`, `DeadLetterQueueService.list/read/unresolved`,
`AuditWriter.search/verifyChain`, `SecurityReviewService.list/read/summary`, `LinkReputationService.*`
reads, and the new `StaffAccountService.invitations`. Two are read-write on purpose and stay on the
primary: `ApprovalService.list` expires lapsed requests as it lists, and `AccountRiskService.view`
computes and stores an assessment on first view.

The post, profile and comment read services (`PostService`, the profile services, `CommentService`,
`MessageService.search`, `DataRequestAdminService.list`) were checked the same way and are already
`readOnly`; they belong to other modules and were not changed. Recheck them, and any new `GET`, before
setting `NEXORA_DB_REPLICA_URL`.
