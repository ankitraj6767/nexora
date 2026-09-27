variable "name_prefix" {
  description = "Prefixes every resource name."
  type        = string
}

variable "domain_name" {
  description = "The environment's apex domain, e.g. nexora.app or staging.nexora.app."
  type        = string

  validation {
    condition     = can(regex("^([a-z0-9-]+\\.)+[a-z]{2,}$", var.domain_name))
    error_message = "domain_name must be a lowercase DNS name without a trailing dot."
  }
}

variable "create_hosted_zone" {
  description = <<-EOT
    Create a Route53 hosted zone for domain_name (true), or adopt an existing one by hosted_zone_id.

    A created zone answers nothing until its name servers are delegated from the parent (the registrar,
    or the parent zone for a subdomain), and certificate validation waits on that — see the apply order
    in infrastructure/terraform/README.md.
  EOT
  type        = bool
  default     = false
}

variable "hosted_zone_id" {
  description = "Existing Route53 zone id for domain_name. Required when create_hosted_zone is false."
  type        = string
  default     = null
}

variable "alb_dns_name" {
  description = "From the compute module."
  type        = string
}

variable "alb_zone_id" {
  description = "From the compute module."
  type        = string
}

variable "media_distribution_domain_name" {
  description = "The media distribution's *.cloudfront.net name, from the storage module."
  type        = string
}

variable "media_distribution_zone_id" {
  description = "CloudFront's hosted zone id, from the storage module."
  type        = string
}

variable "cdn_waf_ip_rate_limit" {
  description = <<-EOT
    CloudFront WAF per-IP requests per five minutes. Higher than the ALB's: one feed page loads dozens
    of media objects, so a real user's request rate here is an order of magnitude above the API's.
  EOT
  type        = number
  default     = 20000
}

variable "tags" {
  description = "Tags applied to every resource in this module."
  type        = map(string)
  default     = {}
}
