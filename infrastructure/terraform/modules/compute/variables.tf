variable "name_prefix" {
  description = "Prefixes every resource name."
  type        = string
}

variable "account_id" {
  description = "AWS account id, for the confused-deputy conditions on the task roles."
  type        = string
}

# ---------------------------------------------------------------------------- network

variable "vpc_id" {
  type        = string
  description = "From the network module."
}

variable "public_subnet_ids" {
  type        = list(string)
  description = "ALB subnets."
}

variable "private_subnet_ids" {
  type        = list(string)
  description = "Task subnets. No inbound route from the internet."
}

variable "alb_security_group_id" {
  type        = string
  description = "From the network module."
}

variable "tasks_security_group_id" {
  type        = string
  description = "From the network module. Enumerated egress."
}

variable "web_tasks_security_group_id" {
  type        = string
  description = "From the network module. The Next.js tier: inbound from the ALB on 3000, outbound to the API tier only."
}

# ---------------------------------------------------------------------------- names

variable "domain_name" {
  description = <<-EOT
    The environment's apex domain. The listener routes <domain> and www.<domain> to web, studio.<domain>
    to creator-studio, admin.<domain> to admin, and everything else (api.<domain>) to the API.
  EOT
  type        = string
}

variable "admin_allowed_cidrs" {
  description = <<-EOT
    IPv4 CIDRs allowed to reach admin.<domain>, enforced by the ALB's WAF before the request reaches the
    console. Empty blocks the console entirely, which is the default on purpose: the staff console
    exposes moderation, account and audit tooling, and "reachable from anywhere until someone
    remembers" is not an acceptable starting state. The console still requires staff sign-in with TOTP;
    this is the layer in front of it.
  EOT
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for c in var.admin_allowed_cidrs : can(cidrnetmask(c)) && c != "0.0.0.0/0"])
    error_message = "admin_allowed_cidrs must be IPv4 CIDRs, and 0.0.0.0/0 defeats the point."
  }
}

# ---------------------------------------------------------------------------- image

variable "image_repository" {
  description = "ECR registry and namespace, e.g. 123456789012.dkr.ecr.ap-south-1.amazonaws.com/nexora."
  type        = string
}

variable "image_tag" {
  description = <<-EOT
    Image tag to deploy.

    A commit SHA, never `latest`. `latest` makes a deployment unreproducible and a rollback impossible —
    there is no earlier tag to go back to, because the name has already moved.
  EOT
  type        = string

  validation {
    condition     = var.image_tag != "latest"
    error_message = "Refusing `latest`. Use a commit SHA so a rollback has something to roll back to."
  }
}

# ---------------------------------------------------------------------------- sizing

variable "api_cpu" {
  type        = number
  default     = 1024
  description = "Fargate CPU units. 1024 = 1 vCPU."
}

variable "api_memory" {
  type        = number
  default     = 2048
  description = "MiB. The Dockerfile sets MaxRAMPercentage=75, so the heap is ~1.5 GiB of this."
}

variable "api_desired_count" {
  type    = number
  default = 2

  validation {
    # Two is the minimum that survives one task dying, and also the minimum that
    # makes a rolling deployment possible without a gap in service.
    condition     = var.api_desired_count >= 2
    error_message = "At least two API tasks — one cannot be deployed without downtime."
  }
}

variable "realtime_cpu" {
  type    = number
  default = 1024
}

variable "realtime_memory" {
  type        = number
  default     = 2048
  description = "MiB. MaxRAMPercentage is 70 for this deployable, because per-connection memory is off-heap."
}

variable "realtime_desired_count" {
  type    = number
  default = 2
}

variable "workers_cpu" {
  type    = number
  default = 1024
}

variable "workers_memory" {
  type        = number
  default     = 4096
  description = "MiB, larger than the others: the export and media paths move large objects through native memory."
}

variable "workers_desired_count" {
  description = <<-EOT
    Worker task count.

    Note that `OutboxDrainWorker` uses FOR UPDATE SKIP LOCKED, so more than one instance is safe —
    they will not process the same row twice. Not autoscaled, because queue depth is the right signal
    and no metric publishes it yet.
  EOT
  type        = number
  default     = 2
}

variable "web_sizing" {
  description = <<-EOT
    Fargate sizing per Next.js app. The standalone server is small — well under 512 MiB resident — so
    the defaults are the smallest Fargate shape that leaves headroom for the fetch cache.
  EOT
  type = map(object({
    cpu           = number
    memory        = number
    desired_count = number
  }))
  default = {
    web              = { cpu = 512, memory = 1024, desired_count = 2 }
    admin            = { cpu = 256, memory = 512, desired_count = 2 }
    "creator-studio" = { cpu = 256, memory = 512, desired_count = 2 }
  }

  validation {
    condition     = length(setsubtract(["web", "admin", "creator-studio"], keys(var.web_sizing))) == 0
    error_message = "web_sizing must have entries for web, admin and creator-studio."
  }

  validation {
    # Same reason as api_desired_count: one task cannot be deployed without a gap.
    condition     = alltrue([for s in values(var.web_sizing) : s.desired_count >= 2])
    error_message = "Every web app needs at least two tasks."
  }
}

variable "max_scale_factor" {
  description = "Autoscaling ceiling as a multiple of desired_count."
  type        = number
  default     = 5
}

variable "requests_per_target" {
  description = <<-EOT
    Target requests per task per minute for the autoscaler.

    A placeholder until the load tests in brief §73 produce a number. It must not be presented as tuned:
    the correct value is whatever request rate keeps p99 inside the SLO on this instance size, and that
    is measured, not chosen.
  EOT
  type        = number
  default     = 3000
}

variable "baseline_on_demand_tasks" {
  description = <<-EOT
    Tasks always placed on on-demand Fargate before Spot is used.

    Spot capacity can be reclaimed with two minutes' notice. Keeping a baseline on-demand means a
    reclamation event degrades capacity instead of removing the service.
  EOT
  type        = number
  default     = 2
}

# ---------------------------------------------------------------------------- wiring

variable "certificate_arn" {
  description = <<-EOT
    Validated regional ACM certificate for the HTTPS listener, covering <domain>, www, api, studio and
    admin. The edge module issues it; pass its alb_certificate_arn output, which waits for validation.
  EOT
  type        = string
}

variable "database_secret_arn" {
  type        = string
  description = "From the data module. The master (owner) credentials and the JDBC URL."
}

variable "database_app_secret_arn" {
  description = <<-EOT
    From the data module's database_app_secret_arn: the non-owner application login. When set, the
    services connect as it and Flyway uses the master through NEXORA_DB_MIGRATION_USER/PASSWORD. Null
    (the default) keeps the master for both. Set it only after the role exists in the database
    (docs/operations/DATABASE_ACCESS.md §2.3) — before that, every task fails to start on login.
  EOT
  type        = string
  default     = null
}

variable "cache_secret_arn" {
  type        = string
  description = "From the data module."
}

variable "application_secret_arn" {
  description = <<-EOT
    Secret holding the JWT secret, cursor signing key, data encryption key and peppers, plus the web
    tier's keys: edge_bff_shared_secret (api and all three web apps), web_session_secret and
    admin_session_secret. A key missing from the secret fails the task at launch with
    ResourceInitializationError, not at runtime.
  EOT
  type        = string
}

variable "secret_arns" {
  description = "Every secret ARN the execution role may read. Scoped exactly, never secretsmanager:*."
  type        = list(string)
}

variable "bucket_arns" {
  type        = list(string)
  description = "From the storage module."
}

variable "uploads_bucket" {
  type = string
}

variable "media_bucket" {
  type = string
}

variable "exports_bucket" {
  type = string
}

variable "media_cdn_domain_name" {
  type        = string
  description = "CloudFront domain serving media."
}

variable "kms_key_arn" {
  type        = string
  description = "Customer-managed key for secrets and objects."
}

variable "alb_log_bucket" {
  type        = string
  description = "Bucket for ALB access logs."
}

variable "otlp_endpoint" {
  description = "Where traces and metrics are exported. The collector's in-cluster address."
  type        = string
}

variable "spring_profile" {
  type = string

  validation {
    condition     = contains(["staging", "production"], var.spring_profile)
    error_message = "Must be staging or production. `local` and `test` disable safety checks that StartupSafetyValidator enforces."
  }
}

# ---------------------------------------------------------------------------- operations

variable "log_retention_days" {
  type        = number
  default     = 30
  description = "CloudWatch retention. Brief §90 asks for controlled log cost."
}

variable "log_kms_key_arn" {
  type    = string
  default = null
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "enable_execute_command" {
  description = <<-EOT
    ECS Exec — a shell into a running task.

    False in production. The images are distroless and have no shell, so this would fail anyway; it is
    set false so that the intent is recorded rather than resting on the base image. Debugging
    production happens through logs, metrics and traces.
  EOT
  type        = bool
  default     = false
}

variable "waf_ip_rate_limit" {
  description = "WAF per-IP requests per five minutes. Coarse; platform.ratelimit is the real control."
  type        = number
  default     = 2000
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "audit_archive" {
  description = <<-EOT
    The off-account audit archive (modules/audit_archive), or null to leave nexora.audit.archive disabled.
    bucket/bucket_arn/region/kms_key_arn/prefix come from that module's outputs; verify_against_archive also grants
    GetObject/Decrypt so the verifier can cross-check the ledger against the archive (the archive's
    reader_role_arns must then include this task role).
  EOT
  type = object({
    bucket                 = string
    bucket_arn             = string
    region                 = string
    kms_key_arn            = string
    prefix                 = optional(string, "audit-seals/v1")
    verify_against_archive = optional(bool, false)
  })
  default = null
}

variable "migrate_task_enabled" {
  description = <<-EOT
    Run Flyway as a one-off ECS task per deploy instead of inside every service
    (docs/operations/DATABASE_ACCESS.md §2.5). When true: a `<prefix>-migrate` task definition is
    created (workers image, --nexora.migrate-only, the master credential), and api/realtime/workers get
    NEXORA_FLYWAY_ENABLED=false and no NEXORA_DB_MIGRATION_* at all — only the application login.
    The deploy workflow must then run the task before updating services (vars.MIGRATE_TASK_ENABLED).
    Requires use_dedicated_database_role for the services to stop holding the master entirely.
  EOT
  type        = bool
  default     = false
}

variable "migrate_cpu" {
  type    = number
  default = 512
}

variable "migrate_memory" {
  type    = number
  default = 1024
}
