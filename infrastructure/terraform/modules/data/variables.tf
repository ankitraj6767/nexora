variable "name_prefix" {
  description = "Prefixes every resource name, e.g. nexora-staging."
  type        = string
}

variable "isolated_subnet_ids" {
  description = "Subnets with no internet route, from the network module."
  type        = list(string)

  validation {
    # RDS Multi-AZ and an ElastiCache replication group both need at least two AZs,
    # and the failure is a mid-apply error rather than a plan one.
    condition     = length(var.isolated_subnet_ids) >= 2
    error_message = "At least two isolated subnets are required for Multi-AZ."
  }
}

variable "database_security_group_id" {
  description = "From the network module. Ingress from the task tier only, no egress."
  type        = string
}

variable "cache_security_group_id" {
  description = "From the network module. Ingress from the task tier only."
  type        = string
}

variable "kms_key_arn" {
  description = "Customer-managed KMS key for storage, snapshots and secrets."
  type        = string
}

variable "cache_log_group_name" {
  description = "CloudWatch log group for the Redis slow log."
  type        = string
}

# ---------------------------------------------------------------------------- PostgreSQL

variable "engine_version" {
  description = <<-EOT
    PostgreSQL major.minor.

    Pinned to a major version deliberately. allow_major_version_upgrade is false, so this is the one
    place a major upgrade can be initiated — which makes it a reviewed change rather than something
    that happens during a maintenance window.
  EOT
  type        = string
  default     = "17.2"
}

variable "instance_class" {
  description = <<-EOT
    RDS instance class.

    Graviton (m7g/r7g) rather than Intel: roughly 20% better price-performance for PostgreSQL, and
    nothing in the stack is architecture-dependent — the application never touches the database host.
  EOT
  type        = string
  default     = "db.m7g.large"
}

variable "allocated_storage" {
  description = "Initial storage, GiB."
  type        = number
  default     = 100
}

variable "max_allocated_storage" {
  description = <<-EOT
    Storage autoscaling ceiling, GiB.

    A ceiling and not merely a limit: without one, a runaway write — a fan-out loop, a partition that
    was never dropped — scales storage silently until the bill is the first symptom. With one, the
    database refuses writes, which pages somebody.
  EOT
  type        = number
  default     = 500
}

variable "database_name" {
  description = "Initial database name."
  type        = string
  default     = "nexora"
}

variable "database_username" {
  description = <<-EOT
    Master username.

    Not `postgres` and not `admin`: both are the first guesses in a credential-stuffing attempt against
    a database that has somehow become reachable. This is the schema *owner*: Flyway runs as it
    (NEXORA_DB_MIGRATION_USER). The application connects as `database_app_username` instead, once the
    environment enables `use_dedicated_database_role` — an owner cannot be revoked from, so that split
    is what puts the audit log's grant layer in force.
  EOT
  type        = string
  default     = "nexora_admin"
}

variable "database_app_username" {
  description = <<-EOT
    The application's login: a LOGIN role, member of the `nexora_app` group role, that owns nothing.
    V1050 grants `nexora_app` its privileges; the bootstrap step in docs/operations/DATABASE_ACCESS.md
    §2.3 creates this login with the password from the `<prefix>/database/app` secret.
  EOT
  type        = string
  default     = "nexora_api"
}

variable "multi_az" {
  description = "Synchronous standby in a second AZ. False in staging, true in production."
  type        = bool
  default     = true
}

variable "backup_retention_days" {
  description = <<-EOT
    Automated backup retention, days.

    7 in staging, 35 in production (DISASTER_RECOVERY.md §2 and the §6 check "PITR window covers the full 35
    days"). The RPO of 5 minutes comes from the transaction-log interval rather than from this — this sets how
    far back a point-in-time restore can reach. Any value >= 1 enables PITR; 35 is the RDS maximum.
  EOT
  type        = number
  default     = 30

  validation {
    condition     = var.backup_retention_days >= 1 && var.backup_retention_days <= 35
    error_message = "backup_retention_days must be 1-35. Zero disables point-in-time recovery entirely; RDS allows at most 35."
  }
}

variable "deletion_protection" {
  description = "Refuse a delete API call. True in production, and true in staging too — a staging database still holds a week of test data somebody is mid-way through using."
  type        = bool
  default     = true
}

# ---------------------------------------------------------------------------- Redis

variable "redis_engine_version" {
  description = "Redis version. 7.1 for the parameter group family redis7."
  type        = string
  default     = "7.1"
}

variable "cache_node_type" {
  description = "ElastiCache node type. Graviton, for the same reason as RDS."
  type        = string
  default     = "cache.m7g.large"
}

variable "cache_replica_count" {
  description = <<-EOT
    Read replicas in the replication group.

    Must be at least 1 in production. Rate limiting on the login path and the whole idempotency
    subsystem fail CLOSED, so a Redis node loss with no failover target does not degrade the product —
    it stops accepting logins. Zero is acceptable only in staging.
  EOT
  type        = number
  default     = 1
}

variable "cache_snapshot_retention_days" {
  description = <<-EOT
    Redis snapshot retention, days.

    Non-zero even though everything in Redis is reconstructible from PostgreSQL. The reason is not
    durability, it is the thundering herd: a cold cache after a total loss puts the entire read load on
    the database at once, and restoring a snapshot avoids finding out whether it survives that.
  EOT
  type        = number
  default     = 1
}

variable "tags" {
  description = "Tags applied to every resource in this module."
  type        = map(string)
  default     = {}
}
