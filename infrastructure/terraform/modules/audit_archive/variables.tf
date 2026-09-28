variable "name_prefix" {
  description = "Prefixes every resource name."
  type        = string
}

variable "bucket_name" {
  description = "The archive bucket's name. Defaults to <name_prefix>-audit-archive. Globally unique, like every S3 name."
  type        = string
  default     = null
}

variable "prefix" {
  description = "Key prefix the writer may put under. Must match nexora.audit.archive.prefix (NEXORA_AUDIT_ARCHIVE_PREFIX)."
  type        = string
  default     = "audit-seals/v1"
}

variable "writer_role_arns" {
  description = <<-EOT
    The application roles allowed to s3:PutObject seals — the ECS task role of the workers service
    (compute.task_role_arn). They may do nothing else in this bucket.
  EOT
  type        = list(string)

  validation {
    condition     = length(var.writer_role_arns) > 0
    error_message = "An archive nobody can write to seals nothing."
  }
}

variable "reader_role_arns" {
  description = <<-EOT
    Roles allowed to GetObject: an auditor role in the archive account, and optionally the application role if
    nexora.audit.archive.verify-against-archive is enabled (without read access the verifier checks the tip against
    the seal ledger only and reports archiveCrossChecked=false). Empty by default.
  EOT
  type        = list(string)
  default     = []
}

variable "retention_days" {
  description = <<-EOT
    Object Lock COMPLIANCE-mode default retention for every sealed object. 400 days per DISASTER_RECOVERY.md §2.
    Cannot be shortened for an object once written — by anyone.
  EOT
  type        = number
  default     = 400

  validation {
    condition     = var.retention_days >= 1 && var.retention_days <= 36500
    error_message = "retention_days must be 1-36500."
  }
}

variable "expire_after_days" {
  description = "Expire object versions after this many days (must be >= retention_days). Null keeps them indefinitely."
  type        = number
  default     = null
}

variable "allow_same_account" {
  description = "Permit the archive provider to resolve to the application's own account. Non-production experiments only."
  type        = bool
  default     = false
}

variable "tags" {
  description = "Tags applied to every resource in this module."
  type        = map(string)
  default     = {}
}
