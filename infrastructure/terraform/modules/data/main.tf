##############################################################################
# Data tier — RDS PostgreSQL and ElastiCache Redis.
#
# Both live in the isolated subnets, which have no route to the internet in
# either direction. See the network module for why that tier exists.
#
# Phase 1 of brief §60: one primary, one standby, no read replicas. Read replicas
# are added when a measurement says reads are the constraint, not before — a
# replica nothing routes to is cost plus a false sense of capacity. The routing
# and read-your-writes pinning now exist in the application (NEXORA_DB_REPLICA_URL,
# docs/operations/DATABASE_ACCESS.md §3); adding the replica here is the remaining
# Phase 2 step.
##############################################################################

terraform {
  required_version = ">= 1.9.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

locals {
  tags = merge(var.tags, { Module = "data" })
}

##############################################################################
# PostgreSQL
##############################################################################

resource "aws_db_subnet_group" "main" {
  name        = "${var.name_prefix}-db"
  description = "Isolated subnets. No internet route."
  subnet_ids  = var.isolated_subnet_ids
  tags        = local.tags
}

# The master password is generated here and stored in Secrets Manager, never
# passed in as a variable.
#
# A password in a variable is a password in the plan output, in the state file and
# in whatever CI log printed the plan. Generating it keeps it out of two of those
# three: it exists in state (unavoidable, and state is encrypted) and in Secrets
# Manager, and nowhere a human reads.
resource "random_password" "database" {
  length = 40

  # RDS rejects '/', '@', '"' and space in a master password, and the failure is a
  # mid-apply error rather than a validation one. Enumerated rather than setting
  # `special = false`, which would cut entropy for no reason.
  override_special = "!#$%&*()-_=+[]{}<>:?"
}

resource "aws_db_parameter_group" "main" {
  # name_prefix, not name: a parameter change that forces replacement cannot reuse
  # the name while the old group still exists, and the resulting "already exists"
  # error arrives partway through an apply.
  name_prefix = "${var.name_prefix}-pg17-"
  family      = "postgres17"
  description = "Nexora PostgreSQL parameters."

  # Force TLS. The application connects with sslmode=require; this makes it the
  # server's rule too, so a misconfigured client cannot silently fall back to
  # plaintext inside the VPC.
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }

  # Log any statement over a second. Chosen rather than log_statement=all, which
  # on a social feed's read volume produces more log than data and costs more to
  # store than the queries cost to run.
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }

  # Autovacuum aggressively. The tables that matter here are append-heavy with
  # frequent updates to counters and read markers, and the default thresholds let
  # a hot table bloat for a long time before it is touched.
  parameter {
    name  = "autovacuum_vacuum_scale_factor"
    value = "0.05"
  }
  parameter {
    name  = "autovacuum_analyze_scale_factor"
    value = "0.02"
  }

  # pg_stat_statements is how a slow query is found at all. Static, so it needs a
  # reboot — which is why it is set from the start rather than added later.
  parameter {
    name         = "shared_preload_libraries"
    value        = "pg_stat_statements"
    apply_method = "pending-reboot"
  }

  lifecycle {
    create_before_destroy = true
  }

  tags = local.tags
}

resource "aws_db_instance" "main" {
  identifier     = "${var.name_prefix}-postgres"
  engine         = "postgres"
  engine_version = var.engine_version
  instance_class = var.instance_class

  db_name  = var.database_name
  username = var.database_username
  password = random_password.database.result
  port     = 5432

  # gp3, not gp2: gp3's baseline IOPS is independent of volume size, so capacity
  # does not have to be over-provisioned to buy throughput.
  storage_type          = "gp3"
  allocated_storage     = var.allocated_storage
  max_allocated_storage = var.max_allocated_storage
  storage_encrypted     = true
  kms_key_id            = var.kms_key_arn

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [var.database_security_group_id]
  parameter_group_name   = aws_db_parameter_group.main.name

  # Explicit. The subnet group has no public route, so this would fail anyway —
  # stated so that the guarantee is visible here rather than inferred.
  publicly_accessible = false

  multi_az = var.multi_az

  # ---- backups
  #
  # DISASTER_RECOVERY.md §6 sets RPO at 5 minutes and RTO at 1 hour. Automated
  # backups plus a 5-minute transaction-log interval is what makes point-in-time
  # recovery meet that RPO; the retention window is how far back a restore can go.
  backup_retention_period = var.backup_retention_days
  backup_window           = "17:30-18:00" # 23:00-23:30 IST, the daily traffic trough
  maintenance_window      = "sun:18:30-sun:19:30"
  copy_tags_to_snapshot   = true

  # Keep the automated backups (and so the PITR window) if the instance itself is
  # deleted. The default deletes them with the instance, which turns "somebody
  # deleted the database" into "somebody deleted the database and every
  # point-in-time restore of it" — exactly the incident backups exist for.
  delete_automated_backups = false

  # A final snapshot on destroy, always. `skip_final_snapshot = true` is how a
  # mistyped `terraform destroy` becomes unrecoverable, and the cost of one
  # snapshot is trivial against that.
  skip_final_snapshot       = false
  final_snapshot_identifier = "${var.name_prefix}-postgres-final-${formatdate("YYYYMMDDhhmmss", timestamp())}"

  deletion_protection = var.deletion_protection

  # ---- observability
  performance_insights_enabled          = true
  performance_insights_retention_period = 7
  performance_insights_kms_key_id       = var.kms_key_arn
  enabled_cloudwatch_logs_exports       = ["postgresql", "upgrade"]
  monitoring_interval                   = 60
  monitoring_role_arn                   = aws_iam_role.rds_monitoring.arn

  # ---- upgrades
  #
  # Minor versions apply automatically in the maintenance window; a major version
  # never does. A major upgrade can change query plans and break extensions, so it
  # is a deliberate, tested change rather than something that happens on a Sunday.
  auto_minor_version_upgrade  = true
  allow_major_version_upgrade = false
  apply_immediately           = false

  lifecycle {
    ignore_changes = [
      # Recomputed on every plan by formatdate(timestamp()), which would otherwise
      # show a diff on an unchanged instance forever.
      final_snapshot_identifier,
    ]
  }

  tags = merge(local.tags, { Name = "${var.name_prefix}-postgres" })
}

resource "aws_iam_role" "rds_monitoring" {
  name = "${var.name_prefix}-rds-monitoring"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "monitoring.rds.amazonaws.com" }
    }]
  })
  tags = local.tags
}

resource "aws_iam_role_policy_attachment" "rds_monitoring" {
  role       = aws_iam_role.rds_monitoring.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonRDSEnhancedMonitoringRole"
}

resource "aws_secretsmanager_secret" "database" {
  name        = "${var.name_prefix}/database/master"
  description = "RDS master credentials for ${var.name_prefix}."
  kms_key_id  = var.kms_key_arn

  # Zero, and only defensible because Terraform owns this secret. The default
  # 30-day window means a destroy-then-create leaves the old secret holding the
  # name, and the create fails with "already scheduled for deletion" — a
  # confusing way to discover a recovery window.
  recovery_window_in_days = 0

  tags = local.tags
}

resource "aws_secretsmanager_secret_version" "database" {
  secret_id = aws_secretsmanager_secret.database.id
  secret_string = jsonencode({
    username = var.database_username
    password = random_password.database.result
    engine   = "postgres"
    host     = aws_db_instance.main.address
    port     = aws_db_instance.main.port
    dbname   = aws_db_instance.main.db_name

    # The JDBC URL assembled here rather than in the application, so the
    # sslmode parameter cannot be dropped by a config edit. `require` and not
    # `verify-full` because RDS presents a regional CA the task would need bundled;
    # tightening that is TODO(infra) once the CA bundle is baked into the image.
    jdbc_url = "jdbc:postgresql://${aws_db_instance.main.address}:${aws_db_instance.main.port}/${aws_db_instance.main.db_name}?sslmode=require"
  })
}

##############################################################################
# Application login — a non-owner member of nexora_app
#
# The master user owns every table, and an owner cannot be revoked from, so an
# application connecting as the master is not bound by the audit log's
# REVOKE UPDATE/DELETE (V1011, V1050). The application therefore gets its own
# login, and the master is kept for Flyway (NEXORA_DB_MIGRATION_USER) and
# break-glass.
#
# Terraform owns the credential; it does NOT create the role inside PostgreSQL.
# That is a SQL statement against a database in isolated subnets with no route
# from wherever `terraform apply` runs, and a `postgresql` provider here would make
# every plan depend on reaching it. The role is created once per database by the
# bootstrap step in docs/operations/DATABASE_ACCESS.md §2.3 (an ECS one-off task in
# the private subnets, reading both secrets). The compute module switches the
# services to this login only when the environment sets
# `use_dedicated_database_role = true`, which is done after that step.
##############################################################################

resource "random_password" "database_app" {
  length           = 40
  override_special = "!#$%&*()-_=+[]{}<>:?"
}

resource "aws_secretsmanager_secret" "database_app" {
  name        = "${var.name_prefix}/database/app"
  description = "Non-owner application login (${var.database_app_username}, member of nexora_app) for ${var.name_prefix}."
  kms_key_id  = var.kms_key_arn

  # Same reasoning as the master secret: Terraform owns it.
  recovery_window_in_days = 0

  tags = local.tags
}

resource "aws_secretsmanager_secret_version" "database_app" {
  secret_id = aws_secretsmanager_secret.database_app.id
  secret_string = jsonencode({
    username   = var.database_app_username
    password   = random_password.database_app.result
    group_role = "nexora_app"
    engine     = "postgres"
    host       = aws_db_instance.main.address
    port       = aws_db_instance.main.port
    dbname     = aws_db_instance.main.db_name
    jdbc_url   = "jdbc:postgresql://${aws_db_instance.main.address}:${aws_db_instance.main.port}/${aws_db_instance.main.db_name}?sslmode=require"
  })
}

##############################################################################
# Redis
#
# What Redis holds here, from brief §33: session metadata, the principal cache,
# rate-limit buckets, feed pages, unread counters, presence, idempotency records.
#
# Two of those change the failure analysis. Rate limiting fails CLOSED on the login
# path, and idempotency fails closed everywhere — so a Redis outage is not purely a
# latency event, it makes some requests refuse. That is why this is a replication
# group with automatic failover rather than a single node.
##############################################################################

resource "aws_elasticache_subnet_group" "main" {
  name        = "${var.name_prefix}-cache"
  description = "Isolated subnets. No internet route."
  subnet_ids  = var.isolated_subnet_ids
  tags        = local.tags
}

resource "aws_elasticache_parameter_group" "main" {
  # `name`, not `name_prefix`. Unlike aws_db_parameter_group, this resource does not support
  # name_prefix — and there is no create_before_destroy below for the same reason: without a generated
  # name the replacement would collide with the existing group. In practice ElastiCache applies
  # parameter changes in place, so replacement is rare.
  name        = "${var.name_prefix}-redis7"
  family      = "redis7"
  description = "Nexora Redis parameters."

  # allkeys-lru, and this is the load-bearing choice in the file.
  #
  # The default `volatile-lru` evicts only keys that carry a TTL. Every cache key
  # here has one, so that would appear to work — but idempotency reservations and
  # rate-limit buckets also carry TTLs, so under memory pressure Redis would be
  # free to evict a reservation that is currently protecting an in-flight payment
  # or a login limiter that is currently holding off a credential-stuffing run.
  #
  # `noeviction` is the other candidate and is worse: writes start failing, and
  # both of those subsystems fail closed, so the product stops accepting logins.
  # allkeys-lru keeps the system serving and loses the coldest data, which for a
  # cache whose source of truth is PostgreSQL is the correct trade.
  parameter {
    name  = "maxmemory-policy"
    value = "allkeys-lru"
  }

  tags = local.tags
}

resource "random_password" "redis_auth" {
  length = 64
  # ElastiCache AUTH tokens permit only printable characters excluding a handful.
  # Alphanumeric is simplest and 64 characters is ample entropy.
  special = false
}

resource "aws_elasticache_replication_group" "main" {
  replication_group_id = "${var.name_prefix}-redis"
  description          = "Nexora cache, sessions, rate limits and idempotency."

  engine         = "redis"
  engine_version = var.redis_engine_version
  node_type      = var.cache_node_type
  port           = 6379

  subnet_group_name    = aws_elasticache_subnet_group.main.name
  security_group_ids   = [var.cache_security_group_id]
  parameter_group_name = aws_elasticache_parameter_group.main.name

  # One primary plus one replica. automatic_failover requires at least two nodes,
  # and without failover a node loss means logins stop (see the note above).
  num_cache_clusters         = var.cache_replica_count + 1
  automatic_failover_enabled = var.cache_replica_count > 0
  multi_az_enabled           = var.cache_replica_count > 0

  # ---- encryption
  at_rest_encryption_enabled = true
  kms_key_id                 = var.kms_key_arn
  transit_encryption_enabled = true
  auth_token                 = random_password.redis_auth.result

  # ---- maintenance
  snapshot_retention_limit = var.cache_snapshot_retention_days
  snapshot_window          = "16:30-17:30"
  maintenance_window       = "sun:19:30-sun:20:30"

  auto_minor_version_upgrade = true
  apply_immediately          = false

  log_delivery_configuration {
    destination      = var.cache_log_group_name
    destination_type = "cloudwatch-logs"
    log_format       = "json"
    log_type         = "slow-log"
  }

  tags = merge(local.tags, { Name = "${var.name_prefix}-redis" })
}

resource "aws_secretsmanager_secret" "redis" {
  name                    = "${var.name_prefix}/cache/auth"
  description             = "ElastiCache AUTH token for ${var.name_prefix}."
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = 0
  tags                    = local.tags
}

resource "aws_secretsmanager_secret_version" "redis" {
  secret_id = aws_secretsmanager_secret.redis.id
  secret_string = jsonencode({
    # The primary endpoint, not the configuration endpoint: this is a
    # non-clustered replication group, so Lettuce connects to the primary and
    # follows a failover through DNS.
    host        = aws_elasticache_replication_group.main.primary_endpoint_address
    reader_host = aws_elasticache_replication_group.main.reader_endpoint_address
    port        = aws_elasticache_replication_group.main.port
    auth_token  = random_password.redis_auth.result
    ssl         = true
  })
}
