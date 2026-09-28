variable "name_prefix" {
  description = "Prefixes every alarm and the topic."
  type        = string
}

variable "alarm_email_addresses" {
  description = <<-EOT
    Addresses subscribed to the alarm topic. Each receives a confirmation email from AWS and gets nothing
    until the link in it is clicked. Empty is allowed so a first apply does not need a real address, but
    then alarms fire into a topic nobody reads — the README's apply order treats confirming at least one
    subscription as a step, not an afterthought.
  EOT
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for a in var.alarm_email_addresses : can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", a))])
    error_message = "alarm_email_addresses must be email addresses."
  }
}

# ---------------------------------------------------------------------------- load balancer

variable "alb_arn_suffix" {
  description = "The ALB's arn_suffix (app/<name>/<id>), from the compute module."
  type        = string
}

variable "latency_target_groups" {
  description = <<-EOT
    Target group arn_suffix per service to alarm on latency. Not realtime: a WebSocket's response time is
    the upgrade handshake, which says nothing about message latency.
  EOT
  type        = map(string)
}

variable "alb_5xx_rate_percent" {
  description = "5xx as a percentage of requests, per 5-minute period."
  type        = number
  default     = 2
}

variable "alb_5xx_min_requests" {
  description = "Requests per 5 minutes below which the 5xx rate is not evaluated."
  type        = number
  default     = 100
}

variable "latency_p95_seconds" {
  description = <<-EOT
    TargetResponseTime p95 threshold. Placeholder until docs/operations/load-results produces a measured
    baseline on the deployed instance sizes; the same caveat as requests_per_target in the compute module.
  EOT
  type        = number
  default     = 1
}

variable "latency_p99_seconds" {
  description = "TargetResponseTime p99 threshold. See latency_p95_seconds."
  type        = number
  default     = 2.5
}

# ---------------------------------------------------------------------------- database

variable "rds_instance_identifier" {
  description = "From the data module."
  type        = string
}

variable "rds_cpu_percent" {
  type    = number
  default = 80
}

variable "rds_free_storage_bytes" {
  description = "Alarm when free storage falls below this. Default 10 GiB."
  type        = number
  default     = 10737418240
}

variable "rds_max_connections" {
  description = <<-EOT
    Connection count to alarm above. Set to ~80% of the instance's max_connections, which RDS derives
    from instance memory — so it changes with instance_class and has to be restated when that does.
  EOT
  type        = number
}

# ---------------------------------------------------------------------------- cache

variable "cache_replication_group_id" {
  description = "From the data module."
  type        = string
}

variable "cache_node_count" {
  description = "Nodes in the replication group (primary plus replicas), from the data module."
  type        = number
}

variable "cache_memory_percent" {
  type    = number
  default = 80
}

variable "cache_evictions_threshold" {
  description = "Evictions per 5 minutes per node. Zero: any eviction is worth knowing about."
  type        = number
  default     = 0
}

# ---------------------------------------------------------------------------- ecs

variable "ecs_cluster_name" {
  description = "From the compute module."
  type        = string
}

variable "ecs_service_names" {
  description = "Every service to alarm on running < desired, from the compute module."
  type        = list(string)
}

variable "tags" {
  description = "Tags applied to every resource in this module."
  type        = map(string)
  default     = {}
}

variable "backup_monitoring" {
  description = <<-EOT
    AWS Backup monitoring (backup.tf). Null disables it.

      vault_name                - the primary vault the daily plan writes to
      copy_vault_name           - the cross-region copy vault (destination), or null
      resource_types            - AWS Backup resource types to require a daily success for, e.g. ["RDS", "S3"]
      max_hours_without_success - alarm after this many consecutive hours with no completed job (26: a daily plan
                                  plus its start window and slack)

    The vault-change rule reads CloudTrail management events through EventBridge, so it needs a trail recording
    management events in the region.
  EOT
  type = object({
    vault_name                = string
    copy_vault_name           = optional(string)
    resource_types            = optional(list(string), ["RDS", "S3"])
    max_hours_without_success = optional(number, 26)
  })
  default = null

  validation {
    condition = var.backup_monitoring == null || (
      try(var.backup_monitoring.max_hours_without_success, 26) >= 25
      && try(var.backup_monitoring.max_hours_without_success, 26) <= 150
    )
    # At most 150 so the copy alarm's window (+6 h) stays inside CloudWatch's 7-day evaluation range.
    error_message = "max_hours_without_success must be 25-150 for a daily plan."
  }
}
