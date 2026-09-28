variable "name_prefix" {
  description = "Prefixes every resource name."
  type        = string
}

variable "kms_key_arn" {
  description = <<-EOT
    The environment's customer-managed key, in the primary region. Encrypts the primary vault, and is the
    key the backup role needs to read the SSE-KMS buckets it copies.
  EOT
  type        = string
}

variable "resource_arns" {
  description = <<-EOT
    What is backed up, by ARN: the RDS instance and the media and exports buckets.

    Not the uploads bucket. It holds unvalidated inbound objects for minutes, and anything worth keeping
    has already been processed into media — backing it up would keep, for 35 days, exactly the content
    the pipeline rejected.
  EOT
  type        = list(string)

  validation {
    condition     = length(var.resource_arns) > 0
    error_message = "A backup selection with nothing in it reports success and protects nothing."
  }
}

variable "retention_days" {
  description = "How long each recovery point, and its cross-region copy, is kept."
  type        = number
  default     = 35

  validation {
    # AWS Backup requires delete_after to be at least 1; below 7 a weekly restore drill can find
    # nothing older than the incident it is rehearsing.
    condition     = var.retention_days >= 7
    error_message = "retention_days must be at least 7."
  }
}

variable "tags" {
  description = "Tags applied to every resource in this module."
  type        = map(string)
  default     = {}
}

variable "vault_lock" {
  description = <<-EOT
    AWS Backup Vault Lock on the primary and DR vaults.

      enabled             - off leaves the vaults deletable by anyone with backup:DeleteRecoveryPoint.
      min_retention_days  - recovery points cannot be deleted, or given a shorter lifecycle, before this.
      max_retention_days  - a plan rule may not keep recovery points longer than this.
      changeable_for_days - null = governance mode (removable by a privileged principal). A number >= 3 =
                            compliance mode, which becomes IMMUTABLE after that many days: the lock can then
                            never be removed and recovery points never deleted early, by anyone. Irreversible.
  EOT
  type = object({
    enabled             = bool
    min_retention_days  = optional(number, 7)
    max_retention_days  = optional(number, 35)
    changeable_for_days = optional(number)
  })
  default = { enabled = false }

  validation {
    condition = !var.vault_lock.enabled || (
      var.vault_lock.min_retention_days >= 1
      && var.vault_lock.min_retention_days <= var.vault_lock.max_retention_days
    )
    error_message = "vault_lock needs 1 <= min_retention_days <= max_retention_days."
  }

  validation {
    condition     = var.vault_lock.changeable_for_days == null || coalesce(var.vault_lock.changeable_for_days, 3) >= 3
    error_message = "AWS requires changeable_for_days >= 3 (compliance mode); use null for governance mode."
  }
}

variable "rds_instance_arn" {
  description = "The RDS instance whose automated backups are replicated when rds_pitr_replication is enabled."
  type        = string
  default     = null
}

variable "rds_pitr_replication" {
  description = <<-EOT
    Cross-region replication of RDS automated backups (snapshots + transaction logs) into the DR region, for
    point-in-time restore there. Off by default: DISASTER_RECOVERY.md §1 prices it as the Phase 3 decision that
    takes the region-loss RPO from 24 h to minutes.
  EOT
  type = object({
    enabled        = bool
    retention_days = optional(number, 7)
  })
  default = { enabled = false }

  validation {
    condition     = var.rds_pitr_replication.retention_days >= 1 && var.rds_pitr_replication.retention_days <= 35
    error_message = "RDS allows 1-35 days of replicated automated-backup retention."
  }
}
