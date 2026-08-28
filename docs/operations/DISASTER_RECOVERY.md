# Nexora — Backup and Disaster Recovery

> **A backup that has never been restored is a hypothesis, not a backup.**
> Quarterly restore drills are a release gate, and the measured restore time replaces the estimate
> in §2 every time we run one.

---

## 1. Objectives

| Scenario                        | RPO (data loss) | RTO (time to serve) | Mechanism                                                                  |
| ------------------------------- | --------------- | ------------------- | -------------------------------------------------------------------------- |
| Single pod failure              | 0               | < 30 s              | ALB health check, ≥ 2 tasks across AZs                                     |
| Single AZ failure               | 0               | < 3 min             | Multi-AZ RDS failover, tasks in 3 AZs, ElastiCache replica promotion       |
| Accidental row/table deletion   | < 5 min         | < 90 min            | PITR restore to a parallel cluster, then targeted repair                   |
| Database corruption             | < 5 min         | < 4 h               | PITR to just before the corruption                                         |
| Full region loss                | < 24 h          | < 12 h              | Cross-region snapshot copies + Terraform apply in the DR region            |
| Object storage object loss      | 0               | < 15 min            | S3 versioning + Cross-Region Replication                                   |
| Complete account compromise     | < 24 h          | < 24 h              | Cross-account backup vault, immutable audit archive                        |
| Ransomware / malicious deletion | < 24 h          | < 12 h              | Cross-account vault with Object Lock; the production role cannot delete it |

RPO for the region-loss case is 24 h rather than 5 min because cross-region **snapshot copies** are
daily. Continuous cross-region WAL shipping would bring it to minutes and is a Phase 3 decision with a
cost attached — stated here rather than implied.

## 2. What is backed up

| Asset                           | Method                                                                            | Frequency                     | Retention              | Encrypted            | Restore tested                                                                                                                              |
| ------------------------------- | --------------------------------------------------------------------------------- | ----------------------------- | ---------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL                      | RDS automated backup + PITR (WAL)                                                 | Continuous, 5-min granularity | 35 days                | KMS CMK `rds`        | Quarterly                                                                                                                                   |
| PostgreSQL                      | Manual snapshot before every migration release                                    | Per release                   | 30 days                | KMS                  | On demand                                                                                                                                   |
| PostgreSQL                      | Monthly snapshot copy, cross-region                                               | Monthly                       | 12 months              | KMS multi-region key | Semi-annually                                                                                                                               |
| PostgreSQL                      | AWS Backup vault in a **separate account**, Vault Lock                            | Daily                         | 90 days                | KMS                  | Semi-annually                                                                                                                               |
| S3 `nexora-media`               | Versioning + CRR to the DR region                                                 | Continuous                    | Versions 90 days       | SSE-KMS              | Quarterly (spot restore)                                                                                                                    |
| S3 `nexora-uploads`             | None (transient, 24 h lifecycle)                                                  | —                             | —                      | SSE-KMS              | N/A — deliberately not backed up                                                                                                            |
| S3 `nexora-exports`             | None (regenerable, 7 day lifecycle)                                               | —                             | —                      | SSE-KMS              | N/A                                                                                                                                         |
| Audit archive                   | Sealed hourly batches → S3 in a separate account, **Object Lock compliance mode** | Hourly                        | 400 days               | KMS                  | Quarterly chain verification                                                                                                                |
| Redis                           | None                                                                              | —                             | —                      | —                    | **Deliberately not backed up.** It is a cache (`adr/0003`); the two authoritative exceptions (presence, rate limits) are acceptable to lose |
| Secrets Manager / SSM           | AWS-managed versioning + a documented recovery window                             | Continuous                    | 30-day recovery window | KMS                  | Annually                                                                                                                                    |
| Terraform state                 | S3 versioning + DynamoDB lock                                                     | Per apply                     | 90 versions            | SSE-KMS              | Annually                                                                                                                                    |
| Container images                | ECR with immutable tags, cross-region replication                                 | Per build                     | 90 days                | —                    | Continuously (deploys)                                                                                                                      |
| Source                          | GitHub + a mirrored clone                                                         | Continuous                    | Indefinite             | —                    | Annually                                                                                                                                    |
| Grafana dashboards, alert rules | Committed as code in `infrastructure/`                                            | Per change                    | Indefinite             | —                    | With every environment rebuild                                                                                                              |

**Not backed up, on purpose:** Redis, `nexora-uploads`, `nexora-exports`, CloudFront cache, derived
feed timelines, search index (rebuildable from `posts_post`), recommendation features. Each is either
transient, regenerable, or a cache — and each is listed here so nobody discovers the gap during an
incident.

## 3. Restore procedures

### 3.1 PITR to a point in time (accidental deletion, corruption)

```bash
# 1. STOP THE BLEEDING FIRST. Do not restore over a live cluster.
#    Determine the last-good timestamp from the audit log and application logs.

# 2. Restore to a NEW cluster. The original is untouched and remains the live system.
aws rds restore-db-instance-to-point-in-time \
  --source-db-instance-identifier nexora-prod \
  --target-db-instance-identifier nexora-restore-$(date +%Y%m%d%H%M) \
  --restore-time 2026-08-27T09:10:00Z \
  --db-subnet-group-name nexora-private \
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
T+15    cd infrastructure/terraform/environments/dr && terraform apply
        (VPC, subnets, security groups, ALB, ECS cluster - roughly 12 min)
T+30    Restore the latest cross-region snapshot into the DR region (30-90 min for our size).
T+45    Provision ElastiCache (empty - it is a cache, it warms itself).
T+60    Deploy the current image tags to DR ECS. Readiness requires migrations at head.
T+75    Verify: migrations at head, audit chain verifies, smoke suite green,
        DeletionReplayWorker complete.
T+90    Repoint Route 53 (60 s TTL on the API record exists for exactly this).
T+120   Media serves from the CRR replica bucket via the DR CloudFront origin.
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

For a mass loss, CRR gives a second copy in the DR region and `MediaReconciliationWorker` walks
`media_asset` against bucket contents and re-derives missing variants from the original.

### 3.4 Search index rebuild

The index is derived, so it is never restored — it is rebuilt.
`SearchReindexWorker --from=<timestamp>` replays `posts_post`, `identity_user`, `profiles_profile`,
`communities_community`, `pages_page` and `events_event` through the same indexing path the live
events use. Throughput ~2 000 documents/s. Search returns `503 SEARCH_UNAVAILABLE` with a friendly
empty state while it rebuilds; feed and messaging are unaffected (`SYSTEM_ARCHITECTURE.md` §6).

## 4. Restore drills

| Drill                                        | Cadence       | Success criteria                                                                                                                          | Owner          |
| -------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| PITR to an isolated account                  | Quarterly     | Restore completes, integrity checks pass, audit chain verifies, deletion replay runs, **measured RTO recorded and this document updated** | SRE            |
| Cross-region snapshot restore                | Semi-annually | Full DR bring-up under the 12 h RTO                                                                                                       | SRE            |
| Cross-account vault restore                  | Semi-annually | Restorable **without** production-account credentials — the ransomware scenario                                                           | Security + SRE |
| Media spot restore                           | Quarterly     | 10 random objects recovered from a version, CDN invalidated                                                                               | Backend        |
| Audit chain verification against the archive | Quarterly     | Database reconciles with sealed batches, chain intact                                                                                     | Security       |
| Secret recovery                              | Annually      | A deleted secret recovered within its window                                                                                              | Security       |
| Full tabletop (region loss)                  | Semi-annually | Runbook followed end to end; every gap becomes a ticket                                                                                   | IC rota        |

**The drill result replaces the estimate.** If a quarterly PITR drill measures 2 h 40 m, the RTO in
§1 becomes 2 h 40 m — we do not keep a flattering number that no drill supports.

A failed drill is a **SEV3 incident** with a post-mortem, not a retry-next-quarter.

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
| Backups are not selectively editable  | Deleted personal data persists in backups until the horizon (35 days; up to 12 months in monthly copies) | Physics of snapshots. Mitigated by mandatory deletion replay on any restore, and disclosed to users in the deletion confirmation (`PRIVACY_MODEL.md` §7.1) |
| Redis is not backed up                | Presence resets; rate-limit budgets reset                                                                | It is a cache by design; the two authoritative exceptions are cheap to lose                                                                                |
| No hot standby in a second region     | DR is a cold bring-up measured in hours                                                                  | A warm standby is roughly +60 % infrastructure cost for a scenario we have never had. Revisit when revenue or a contractual SLA justifies it               |
| Search index is not backed up         | Search degrades during a rebuild                                                                         | It is fully derivable, and rebuilding is faster than restoring                                                                                             |

Stating these here is the point: a DR document that lists only strengths is a marketing document.
