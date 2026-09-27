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
