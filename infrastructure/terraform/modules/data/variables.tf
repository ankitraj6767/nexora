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
    a database that has somehow become reachable. Also note this is the *owner*, and TODO.md records
    that the application connecting as the owner is why the append-only grant layer on
    security_audit_event is not yet in force — a non-owner application role is the fix and is a
    separate change.
  EOT
  type        = string
  default     = "nexora_admin"
}

variable "multi_az" {
  description = "Synchronous standby in a second AZ. False in staging, true in production."
  type        = bool
  default     = true
}

variable "backup_retention_days" {
  description = <<-EOT
    Automated backup retention, days.

    7 in staging, 30 in production. DISASTER_RECOVERY.md §6 sets RPO at 5 minutes, which comes from the
    transaction-log interval rather than from this — this sets how far back a point-in-time restore can
    reach.
  EOT
  type        = number
  default     = 30

  validation {
    condition     = var.backup_retention_days >= 1
    error_message = "Backups must be retained for at least one day. Zero disables point-in-time recovery entirely."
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
