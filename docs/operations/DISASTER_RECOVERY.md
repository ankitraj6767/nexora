# Nexora — Backup and Disaster Recovery

> **A backup that has never been restored is a hypothesis, not a backup.**
> Quarterly restore drills are a release gate, and the measured restore time replaces the estimate
> in §1 every time we run one.

---

## 0. Status: what exists and what is still a target

Nothing below has been applied to an AWS account yet (`infrastructure/terraform/README.md`), so every
RTO in §1 is an estimate until a measured cloud service recovery drill in §4 replaces it. A local
logical restore is separately evidenced below; it does not establish AWS recovery timing. What the Terraform actually builds:

| Control                                                | Where                         | State                                                                      |
| ------------------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------- |
| RDS automated backups + PITR                           | `modules/data`                | Written. 7 days staging, 30 days production                                |
| Multi-AZ RDS, ElastiCache replica with failover        | `modules/data`                | Written. Production only for RDS                                           |
| AWS Backup: daily, 35 days, copy to `dr_region`        | `modules/backup`              | Written. RDS + media + exports buckets. Same account, no Vault Lock        |
| S3 versioning on media and exports                     | `modules/storage`             | Written. Noncurrent versions expire after 7 days (media) / 1 day (exports) |
| ECR, immutable tags, last 15/30 releases               | `modules/registry`            | Written. No cross-region replication                                       |
| Restore drill                                          | `scripts/dr/restore-drill.sh` | AWS dry-run tested; local logical restore separately proved (§4.3)         |
| Cross-account vault, Object Lock audit archive, S3 CRR | —                             | **Target, not built.** Listed in §1/§2 as the design; see §7               |

## 1. Objectives

| Scenario                        | RPO (data loss)        | RTO (time to serve) | Mechanism                                                                  |
| ------------------------------- | ---------------------- | ------------------- | -------------------------------------------------------------------------- |
| Single pod failure              | 0                      | < 30 s              | ALB health check, ≥ 2 tasks across AZs                                     |
| Single AZ failure               | 0                      | < 3 min             | Multi-AZ RDS failover, tasks in 2 AZs, ElastiCache replica promotion       |
| Accidental row/table deletion   | < 5 min                | < 90 min            | PITR restore to a parallel cluster, then targeted repair                   |
| Database corruption             | < 5 min                | < 4 h               | PITR to just before the corruption                                         |
| Full region loss                | < 24 h                 | < 12 h              | AWS Backup cross-region copies + Terraform apply in the DR region          |
| Object storage object loss      | 0 (< 7 d old) / < 24 h | < 15 min            | S3 versioning (7 days of noncurrent versions), then AWS Backup (daily)     |
| Complete account compromise     | < 24 h                 | < 24 h              | Cross-account backup vault, immutable audit archive                        |
| Ransomware / malicious deletion | < 24 h                 | < 12 h              | Cross-account vault with Object Lock; the production role cannot delete it |

RPO for the region-loss case is 24 h rather than 5 min because the cross-region copies (AWS Backup,
`modules/backup`) are daily. Continuous cross-region WAL shipping would bring it to minutes and is a Phase 3 decision with a
cost attached — stated here rather than implied.

## 2. What is backed up

| Asset                           | Method                                                                            | Frequency                     | Retention              | Encrypted                | Restore tested                                                                                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------- | ----------------------------- | ---------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL                      | RDS automated backup + PITR (WAL)                                                 | Continuous, 5-min granularity | 7 d staging, 30 d prod | KMS (environment key)    | Quarterly — `scripts/dr/restore-drill.sh --mode pitr`                                                                                             |
| PostgreSQL                      | AWS Backup daily recovery point (`modules/backup`)                                | Daily 18:00 UTC               | 35 days                | KMS (environment key)    | Quarterly — `scripts/dr/restore-drill.sh --mode snapshot` restores the newest automated snapshot; a vault recovery point is restored by hand (§4) |
| PostgreSQL                      | AWS Backup copy to `dr_region` (ap-southeast-1)                                   | Daily, after the backup       | 35 days                | KMS key in the DR region | Semi-annually                                                                                                                                     |
| PostgreSQL                      | Manual snapshot before every migration release                                    | Per release                   | 30 days                | KMS                      | On demand                                                                                                                                         |
| PostgreSQL                      | _Target:_ AWS Backup vault in a **separate account**, Vault Lock                  | Daily                         | 90 days                | KMS                      | Not built                                                                                                                                         |
| S3 media                        | Versioning + AWS Backup daily, copied to `dr_region`                              | Daily                         | 35 days                | SSE-KMS                  | Quarterly (spot restore)                                                                                                                          |
| S3 uploads                      | None (transient, 24 h lifecycle)                                                  | —                             | —                      | SSE-KMS                  | N/A — deliberately not backed up                                                                                                                  |
| S3 exports                      | Versioning + AWS Backup daily (required for AWS Backup to accept the bucket)      | Daily                         | 35 days                | SSE-KMS                  | N/A — see the privacy note below                                                                                                                  |
| Audit archive                   | Sealed hourly batches → S3 in a separate account, **Object Lock compliance mode** | Hourly                        | 400 days               | KMS                      | Quarterly chain verification                                                                                                                      |
| Redis                           | None                                                                              | —                             | —                      | —                        | **Deliberately not backed up.** It is a cache (`adr/0003`); the two authoritative exceptions (presence, rate limits) are acceptable to lose       |
| Secrets Manager / SSM           | AWS-managed versioning + a documented recovery window                             | Continuous                    | 30-day recovery window | KMS                      | Annually                                                                                                                                          |
| Terraform state                 | S3 versioning + native lockfile (`use_lockfile`)                                  | Per apply                     | 90 versions            | SSE-KMS                  | Annually                                                                                                                                          |
| Container images                | ECR, immutable tags, lifecycle keeps the last 15 (staging) / 30 (production)      | Per build                     | 15 / 30 releases       | KMS                      | Continuously (deploys and rollbacks)                                                                                                              |
| Source                          | GitHub + a mirrored clone                                                         | Continuous                    | Indefinite             | —                        | Annually                                                                                                                                          |
| Grafana dashboards, alert rules | Committed as code in `infrastructure/`                                            | Per change                    | Indefinite             | —                        | With every environment rebuild                                                                                                                    |

**Privacy note on exports.** An export is a complete copy of one account, and the exports bucket is in
the AWS Backup selection only because versioning plus a backup is the price of the bucket being
restorable at all. The consequence: an export that expired after 14 days, or was erased, survives in
recovery points for up to 35 days. That is the same horizon as the database's own backups (§7), and a
restore of the exports bucket must be followed by the same erasure replay as a database restore.

**Not backed up, on purpose:** Redis, the uploads bucket, CloudFront cache, derived
feed timelines, search index (rebuildable from `posts_post`), recommendation features. Each is either
transient, regenerable, or a cache — and each is listed here so nobody discovers the gap during an
incident.

## 3. Restore procedures

### 3.1 PITR to a point in time (accidental deletion, corruption)

```bash
# 1. STOP THE BLEEDING FIRST. Do not restore over a live cluster.
#    Determine the last-good timestamp from the audit log and application logs.

# 2. Restore to a NEW cluster. The original is untouched and remains the live system.
#    scripts/dr/restore-drill.sh does exactly this (with --keep, so it is not deleted):
#      scripts/dr/restore-drill.sh --source-instance nexora-production-postgres \
#        --restore-time 2026-08-27T09:10:00Z --keep --skip-sql --execute
#    or by hand:
aws rds restore-db-instance-to-point-in-time \
  --source-db-instance-identifier nexora-production-postgres \
  --target-db-instance-identifier nexora-restore-$(date +%Y%m%d%H%M) \
  --restore-time 2026-08-27T09:10:00Z \
  --db-subnet-group-name nexora-production-db \
  --db-parameter-group-name <the source's parameter group> \
  --vpc-security-group-ids <the source's database security group> \
  --no-publicly-accessible

# 3. Verify BEFORE cutting over:
#      - flyway_schema_history is at the expected head
#      - row counts on the affected tables are sane
#      - a sample of known-good records is present
#      - audit chain verifies (AuditChainVerifier against the restored data)

# 4. REQUIRED before the restored data serves traffic:
#      run DeletionReplayWorker. It replays every completed account deletion whose
#      request date precedes the restore point (PRIVACY_MODEL.md §6.2 step 9).
#      Skipping this resurrects deleted personal data and is a SEV2 incident.

# 5. Choose one:
#    (a) targeted repair - copy only the affected rows back into production
#        (preferred: no downtime, smallest blast radius)
#    (b) full cutover - repoint the application, requires a maintenance window
```

Step 4 is not optional and is not a nicety. It is the difference between a restore and a privacy
incident.

### 3.2 Full region loss

```
T+0     Declare SEV1. Incident Commander assigned (THREAT_MODEL.md §10.2).
T+5     Confirm the region is genuinely lost, not a partial failure.
        A partial failure is handled by failover, not by DR - getting this wrong doubles the outage.
T+10    Comms Lead publishes to the status page. Honest, no ETA guesses.
T+15    There is no environments/dr yet. Copy environments/production, set region = dr_region
        (ap-southeast-1) and a new state key, and tofu apply
        (VPC, subnets, security groups, ALB, ECS cluster, ECR - roughly 12 min).
        Push the running image tags into the new ECR (deploy.yml workflow_dispatch).
T+30    Restore the newest recovery point from the "<prefix>-dr" AWS Backup vault in the DR region
        (aws backup start-restore-job; 30-90 min for our size).
T+45    Provision ElastiCache (empty - it is a cache, it warms itself).
T+60    Deploy the current image tags to DR ECS. Readiness requires migrations at head.
T+75    Verify: migrations at head, audit chain verifies, smoke suite green,
        DeletionReplayWorker complete.
T+90    Repoint Route 53 (60 s TTL on the API record exists for exactly this).
T+120   Media: restore the media bucket's newest recovery point from the DR vault into the new
        environment's media bucket. There is no live replica (no CRR yet), so this is a
        restore, not a failover.
T+240   Monitor. Communicate the RPO honestly: transactions in the window between the
        last snapshot and the loss are gone, and we say so rather than hoping nobody notices.
```

### 3.3 Media object recovery

Versioning means a delete is a delete marker. Recovery is removing the marker:

```bash
aws s3api list-object-versions --bucket nexora-media --prefix "$OWNER_ID/$MEDIA_ID/"
aws s3api delete-object --bucket nexora-media --key "$KEY" --version-id "$DELETE_MARKER_ID"
aws cloudfront create-invalidation --distribution-id "$DIST" --paths "/$KEY"
```

Noncurrent versions of media are kept 7 days, so this works for a delete noticed within a week. For
anything older or a mass loss, restore from the AWS Backup recovery point (daily, 35 days, also in the
DR region), then `MediaReconciliationWorker` walks `media_asset` against bucket contents and re-derives
missing variants from the original.

### 3.4 Search index rebuild

The index is derived, so it is never restored — it is rebuilt.
`SearchReindexWorker --from=<timestamp>` replays `posts_post`, `identity_user`, `profiles_profile`,
`communities_community`, `pages_page` and `events_event` through the same indexing path the live
events use. Throughput ~2 000 documents/s. Search returns `503 SEARCH_UNAVAILABLE` with a friendly
empty state while it rebuilds; feed and messaging are unaffected (`SYSTEM_ARCHITECTURE.md` §6).

## 4. Restore drills

### 4.1 The automated database drill

`scripts/dr/restore-drill.sh` restores the newest recovery point into a throwaway instance, waits for
it, counts rows in the core tables over TLS, and requests deletion of the instance, including after
a failed check. A snapshot or explicit point-in-time restore reports the selected timestamp's age,
not verified data loss. With `--mode pitr` and no explicit time, RDS chooses the actual point;
`observedLatestRestorableTime` is only the pre-restore observation. In both modes
`achievedRpoSeconds` stays null until recovered transactions are independently verified outside
this script. Do not use timestamps alone to pass the RPO gate. The report separates request time,
submission-to-database-available time, and elapsed database check time, none of which establish
application recovery time. Without `--execute`, the script prints its plan and reports no
achieved RPO or measured durations.

```bash
# 1. Plan (safe anywhere with read-only credentials):
scripts/dr/restore-drill.sh --source-instance nexora-staging-postgres --mode pitr

# 2. Run it, from inside the VPC (the restored instance is in the isolated subnets and admits
#    PostgreSQL from the task tier only — an SSM session on a host with the tasks security group, or
#    CloudShell in VPC mode on the private subnets):
scripts/dr/restore-drill.sh --source-instance nexora-staging-postgres --mode pitr \
  --db-secret-arn "$(tofu -chdir=infrastructure/terraform/environments/staging output -raw database_secret_arn)" \
  --report "drill-$(date +%F).json" --execute

# Snapshot mode restores the newest automated snapshot instead (RPO up to a day):
scripts/dr/restore-drill.sh --source-instance nexora-production-postgres --mode snapshot --execute ...
```

| Step                                             | Automated by the script | Manual                                                                   |
| ------------------------------------------------ | ----------------------- | ------------------------------------------------------------------------ |
| Pick the recovery point, start the restore, wait | ✓                       |                                                                          |
| Row counts on core tables, Flyway head           | ✓                       | Judging the counts plausible against the source                          |
| Database timing and selected point age           | ✓ (printed, `--report`) | Verify recovered transactions before recording achieved RPO              |
| Delete the drill instance                        | ✓ (trap, also on error) | Checking nothing tagged `Purpose=restore-drill` is left running          |
| Audit chain verification, deletion replay        |                         | ✓ — needs the application against the restored data                      |
| Restore from an AWS Backup vault recovery point  |                         | ✓ — `aws backup start-restore-job` with `backup_role_arn` from Terraform |
| Media spot restore, cross-region bring-up        |                         | ✓ — §3.2, §3.3                                                           |

**Cadence and owner.** Monthly against staging and quarterly against production, owned by the
DevOps/SRE engineer (§5), with the on-call SRE as executor. The production run is scheduled, announced
and done in business hours; the restored copy holds real personal data, so it is deleted as soon as the
checks finish (no `--keep`) and nobody queries it beyond the counts.

**Targets** (§1): PITR RPO < 5 min and service recovery within 90 min. Verify recovered
transactions and application readiness separately. The daily snapshot path has a 24-hour design
target; the script reports snapshot age, not a verified loss window.

### 4.2 Drill schedule

| Drill                                        | Cadence                               | Success criteria                                                                                                                          | Owner          |
| -------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Database restore drill (`restore-drill.sh`)  | Monthly staging, quarterly production | Restore completes, row counts non-zero, achieved RPO within target, instance deleted, **measured RTO recorded and this document updated** | SRE            |
| PITR to an isolated account                  | Quarterly                             | Restore completes, integrity checks pass, audit chain verifies, deletion replay runs                                                      | SRE            |
| Cross-region snapshot restore                | Semi-annually                         | Full DR bring-up under the 12 h RTO                                                                                                       | SRE            |
| Cross-region vault restore                   | Semi-annually                         | A recovery point from the `dr_region` vault restores into the DR region                                                                   | SRE            |
| Cross-account vault restore (once built)     | Semi-annually                         | Restorable **without** production-account credentials — the ransomware scenario                                                           | Security + SRE |
| Media spot restore                           | Quarterly                             | 10 random objects recovered from a version, CDN invalidated                                                                               | Backend        |
| Audit chain verification against the archive | Quarterly                             | Database reconciles with sealed batches, chain intact                                                                                     | Security       |
| Secret recovery                              | Annually                              | A deleted secret recovered within its window                                                                                              | Security       |
| Full tabletop (region loss)                  | Semi-annually                         | Runbook followed end to end; every gap becomes a ticket                                                                                   | IC rota        |

**The drill result replaces the estimate.** If a quarterly PITR drill measures 2 h 40 m, the RTO in
§1 becomes 2 h 40 m — we do not keep a flattering number that no drill supports.

A failed drill is a **SEV3 incident** with a post-mortem, not a retry-next-quarter.

### 4.3 Local synthetic logical restore — 28 December 2026, 01:00 IST

This is evidence of logical recoverability for a disposable PostgreSQL fixture, not a cloud
snapshot or PITR drill. A PostgreSQL 16.16 source copy with all 89 successful migrations through
V1096 and verified synthetic-only identities was used; the original source was untouched. A
representative post and an other-author orphan preserved by V1093 were seeded only in that copy.
The matching PostgreSQL 16.16 client was checksum-verified against the PGDG signed release
metadata.

- A custom logical archive (1,010,166 bytes; SHA-256
  `dc1c270df0b9adfc87281ac99b9cf6aa4bd110b19baa83b795974d862d4ddad4`) and role definitions
  without password hashes were exported and restored into a separate fresh disposable cluster.
  The observed local dump and restore durations were 1 s and 11 s respectively.
- All 250 physical tables (443 rows) matched exact row-count and SHA-256 content signatures;
  7,679 logical catalog, ACL, role, function, partition and sequence records matched. The
  comparison used visible column order (logical restore does not preserve a dropped physical
  slot), and normalized only equivalent constant varchar-array to text-array cast forms. No
  other differences were accepted. The restored migration ledger contained 89 successful versions.
- The restored non-owner application role could read and write its intended tables, could not read
  Flyway history, and could not update or delete append-only audit records. A rolled-back
  transactional fixture verified the V1093 orphan foreign-key behavior and V1083 open-deletion
  partial uniqueness and status checks. All restored row signatures remained unchanged afterward.
- Both isolated clusters stopped; the private archive, role file and copied data directories were
  removed. No production or staging records, provider credentials, AWS resources or live
  configuration were accessed.

The timings are for this small local fixture only, not achieved RPO or application recovery RTO.
Cloud RDS snapshot/PITR, backup encryption and access controls, media and cross-region recovery,
audit-chain verification and deletion replay against an authorized restored environment, application
readiness and recovered-transaction evidence remain separate operator gates.

## 5. Ownership

| Role                    | Responsibility                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------- |
| Backup owner            | DevOps/SRE Engineer — configuration, monitoring, drill scheduling                       |
| Restore executor        | On-call SRE, from this runbook                                                          |
| Incident Commander      | Per `THREAT_MODEL.md` §10.2                                                             |
| Data-integrity verifier | Database Architect — validates a restore before cutover                                 |
| Privacy verifier        | Privacy Engineer — confirms deletion replay ran before the restored data serves traffic |
| Comms                   | Communications Lead — status page and user notice                                       |
| Escalation              | Primary 5 min → secondary 10 min → lead 15 min → exec 30 min                            |

## 6. Monitoring the backups themselves

None of these is wired yet. `modules/alarms` covers the serving path (ALB, RDS, Redis, ECS) and not
AWS Backup jobs; until an EventBridge rule on failed backup and copy jobs feeds the same SNS topic, the
first row below is a weekly manual check of the AWS Backup console.

| Check                                       | Alert                                                                                            | Runbook |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------- |
| Automated backup completed in the last 24 h | Page on failure                                                                                  | `RB-18` |
| PITR window covers the full 35 days         | Ticket                                                                                           | `RB-19` |
| Cross-region copy completed this month      | Ticket                                                                                           | `RB-20` |
| Cross-account vault copy completed today    | Page after two consecutive failures                                                              | `RB-21` |
| Snapshot storage growth                     | Ticket on > 20 % month over month                                                                | `RB-22` |
| Audit archive batch sealed in the last 2 h  | Page                                                                                             | `RB-23` |
| Object Lock retention intact                | Page on any change                                                                               | `RB-24` |
| KMS key deletion scheduled                  | **Page immediately** — a scheduled key deletion silently destroys every backup encrypted with it | `RB-25` |
| Last successful drill age                   | Ticket at 100 days, page at 120                                                                  | `RB-26` |

## 7. Deliberate limitations

| Limitation                            | Consequence                                                                                              | Why we accept it now                                                                                                                                       |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cross-region RPO is 24 h, not minutes | Up to a day of transactions lost in a region-loss scenario                                               | Continuous cross-region WAL shipping roughly doubles database cost. Revisited at Phase 3, and the tradeoff is stated rather than hidden                    |
| Backups live in the same account      | An account compromise can delete the vaults along with the data                                          | The cross-account vault with Vault Lock is designed (§2) but not built; it needs a second account, which does not exist yet                                |
| Backups are not selectively editable  | Deleted personal data persists in backups until the horizon (35 days; up to 12 months in monthly copies) | Physics of snapshots. Mitigated by mandatory deletion replay on any restore, and disclosed to users in the deletion confirmation (`PRIVACY_MODEL.md` §7.1) |
| Redis is not backed up                | Presence resets; rate-limit budgets reset                                                                | It is a cache by design; the two authoritative exceptions are cheap to lose                                                                                |
| No hot standby in a second region     | DR is a cold bring-up measured in hours                                                                  | A warm standby is roughly +60 % infrastructure cost for a scenario we have never had. Revisit when revenue or a contractual SLA justifies it               |
| Search index is not backed up         | Search degrades during a rebuild                                                                         | It is fully derivable, and rebuilding is faster than restoring                                                                                             |

Stating these here is the point: a DR document that lists only strengths is a marketing document.
