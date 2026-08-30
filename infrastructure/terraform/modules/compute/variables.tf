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
  description = "ACM certificate for the HTTPS listener. Account-specific; TODO(infra) until a hosted zone exists."
  type        = string
}

variable "database_secret_arn" {
  type        = string
  description = "From the data module."
}

variable "cache_secret_arn" {
  type        = string
  description = "From the data module."
}

variable "application_secret_arn" {
  description = "Secret holding the JWT secret, cursor signing key, data encryption key and peppers."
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
