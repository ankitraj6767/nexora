variable "region" {
  description = "AWS region. ap-south-1 (Mumbai) — the first market is India, so this is where latency matters."
  type        = string
  default     = "ap-south-1"
}

variable "dr_region" {
  description = <<-EOT
    Region for AWS Backup's cross-region copies. ap-southeast-1 (Singapore): the nearest region outside
    India, so a restore there serves Indian users at tolerable latency. Must differ from region.
  EOT
  type        = string
  default     = "ap-southeast-1"

  validation {
    condition     = var.dr_region != var.region
    error_message = "dr_region must differ from region, or the cross-region copy protects against nothing."
  }
}

variable "vpc_cidr" {
  description = "Staging VPC CIDR. Distinct from production's so the two can be peered later without renumbering."
  type        = string
  default     = "10.30.0.0/16"
}

variable "image_tag" {
  description = <<-EOT
    Commit SHA the task definitions Terraform creates point at. Never `latest` — the compute module
    refuses it. After the first apply the deploy workflow owns the running image (the services ignore
    task_definition changes), so this only matters for the initial revision.
  EOT
  type        = string
}

# ---------------------------------------------------------------------------- names

variable "domain_name" {
  description = "Staging's apex domain. Every hostname is derived from it: www, api, studio, admin, media."
  type        = string
  default     = "staging.nexora.app"
}

variable "create_hosted_zone" {
  description = <<-EOT
    Create the Route53 zone for domain_name here (true), or adopt the one named by hosted_zone_id. A
    created zone must be delegated from its parent before certificate validation can finish — see the
    apply order in infrastructure/terraform/README.md.
  EOT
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
  default     = ["https://staging.nexora.app"]
}

variable "otlp_endpoint" {
  description = "OTLP collector endpoint for traces and metrics."
  type        = string
  default     = "http://localhost:4318"
}
