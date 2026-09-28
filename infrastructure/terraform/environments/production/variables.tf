variable "region" {
  description = "AWS region. ap-south-1 (Mumbai) — the first market is India."
  type        = string
  default     = "ap-south-1"
}

variable "dr_region" {
  description = "Region for AWS Backup's cross-region copies. Must differ from region. See staging/variables.tf."
  type        = string
  default     = "ap-southeast-1"

  validation {
    condition     = var.dr_region != var.region
    error_message = "dr_region must differ from region, or the cross-region copy protects against nothing."
  }
}

variable "vpc_cidr" {
  description = "Production VPC CIDR. Distinct from staging's so the two can be peered later without renumbering."
  type        = string
  default     = "10.20.0.0/16"
}

variable "image_tag" {
  description = "Commit SHA for the initial task definitions. Never `latest`. The deploy workflow owns it after the first apply."
  type        = string
}

# ---------------------------------------------------------------------------- names

variable "domain_name" {
  description = "Production's apex domain. Every hostname is derived from it: www, api, studio, admin, media."
  type        = string
  default     = "nexora.app"
}

variable "create_hosted_zone" {
  description = "Create the Route53 zone for domain_name (true), or adopt hosted_zone_id. See the README's apply order."
  type        = bool
  default     = false
}

variable "hosted_zone_id" {
  description = "Existing Route53 zone for domain_name. Required when create_hosted_zone is false."
  type        = string
  default     = null
}

variable "admin_allowed_cidrs" {
  description = "IPv4 CIDRs allowed to reach admin.<domain>. Empty blocks the staff console entirely."
  type        = list(string)
  default     = []
}

variable "alarm_email_addresses" {
  description = "Subscribed to the alarm topic. Each must confirm the email AWS sends before it receives anything."
  type        = list(string)
  default     = []
}

variable "allowed_upload_origins" {
  description = "Origins permitted to PUT to the uploads bucket."
  type        = list(string)
  default     = ["https://nexora.app", "https://www.nexora.app"]
}

variable "otlp_endpoint" {
  description = "OTLP collector endpoint for traces and metrics."
  type        = string
  default     = "http://localhost:4318"
}
variable "use_dedicated_database_role" {
  description = <<-EOT
    Connect the services as the non-owner application login (nexora_api, member of nexora_app) and
    keep the master for Flyway. Turn on only after the bootstrap step in
    docs/operations/DATABASE_ACCESS.md §2.3 has created the role in this environment's database;
    the login does not exist before it, and every task would fail to start.
  EOT
  type        = bool
  default     = false
}

variable "backup_vault_lock" {
  description = <<-EOT
    AWS Backup Vault Lock (modules/backup). Governance mode unless changeable_for_days is set; compliance mode is
    irreversible after that many days. See DISASTER_RECOVERY.md §2.
  EOT
  type = object({
    enabled             = bool
    min_retention_days  = optional(number, 7)
    max_retention_days  = optional(number, 35)
    changeable_for_days = optional(number)
  })
  default = { enabled = true, min_retention_days = 7, max_retention_days = 35 }
}

variable "rds_pitr_replication" {
  description = "Replicate RDS automated backups (PITR) to dr_region. Off: DISASTER_RECOVERY.md §1 prices it as a Phase 3 decision."
  type = object({
    enabled        = bool
    retention_days = optional(number, 7)
  })
  default = { enabled = false }
}

variable "audit_archive_enabled" {
  description = "Create the off-account Object Lock audit archive and point the services at it (nexora.audit.archive)."
  type        = bool
  default     = false
}

variable "audit_archive_role_arn" {
  description = "Role to assume in the SEPARATE archive account. Required in practice when audit_archive_enabled; never hardcoded."
  type        = string
  default     = null
}

variable "audit_archive_session_suffix" {
  description = "Suffix of the assume-role session name, for the archive account's CloudTrail."
  type        = string
  default     = "production"
}

variable "audit_archive_region" {
  description = "Region of the archive bucket. Defaults to region."
  type        = string
  default     = null
}

variable "audit_archive_bucket_name" {
  description = "Archive bucket name. Defaults to <name_prefix>-audit-archive."
  type        = string
  default     = null
}

variable "audit_archive_retention_days" {
  description = "Object Lock COMPLIANCE retention for sealed audit batches (DISASTER_RECOVERY.md §2: 400 days)."
  type        = number
  default     = 400
}

variable "audit_archive_reader_role_arns" {
  description = "Roles (e.g. an auditor role in the archive account) allowed GetObject on sealed batches."
  type        = list(string)
  default     = []
}

variable "audit_archive_app_can_read" {
  description = <<-EOT
    Also let the application role GetObject, so POST /admin/audit/verify cross-checks the seal ledger against the
    archive (headProtected=true). Off keeps the app PutObject-only; the cross-check is then an auditor's job.
  EOT
  type        = bool
  default     = false
}

variable "audit_archive_allow_same_account" {
  description = "Let the archive live in this account. Non-production experiments only."
  type        = bool
  default     = false
}

variable "migrate_task_enabled" {
  description = <<-EOT
    Run migrations as the one-off `<prefix>-migrate` ECS task (workers image, --nexora.migrate-only) and
    stop running Flyway in the services, which then receive only the application login. Turn on together
    with the repository variable MIGRATE_TASK_ENABLED=true, which makes the deploy workflow run the task
    before any service is updated. Needs use_dedicated_database_role = true to take the master out of the
    services entirely (docs/operations/DATABASE_ACCESS.md §2.5).
  EOT
  type        = bool
  default     = false
}
