variable "name_prefix" {
  description = "Prefixes bucket and distribution names."
  type        = string

  validation {
    # S3 bucket names are globally unique and DNS-constrained. A name that is valid as a Terraform
    # prefix but invalid as a bucket name fails partway through an apply.
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,30}$", var.name_prefix))
    error_message = "name_prefix must be lowercase alphanumeric or hyphen, suitable for an S3 bucket name."
  }
}

variable "kms_key_arn" {
  description = "Customer-managed KMS key for bucket encryption."
  type        = string
}

variable "allowed_upload_origins" {
  description = <<-EOT
    Origins permitted to PUT to the uploads bucket, e.g. ["https://nexora.app"].

    Enumerated rather than "*" deliberately. A wildcard would let any site that somehow obtained a
    signed URL use it from a page it controls.
  EOT
  type        = list(string)

  validation {
    condition     = length(var.allowed_upload_origins) > 0 && !contains(var.allowed_upload_origins, "*")
    error_message = "At least one origin is required, and '*' is refused — see the CORS note in main.tf."
  }
}

variable "cloudfront_price_class" {
  description = <<-EOT
    Which edge locations serve traffic.

    PriceClass_200 covers North America, Europe, Asia, the Middle East and Africa — including India,
    which is the first market. PriceClass_All adds South America and Oceania for a materially higher
    price, and PriceClass_100 excludes Asia entirely, which would put every Indian request across an
    ocean.
  EOT
  type        = string
  default     = "PriceClass_200"

  validation {
    condition     = contains(["PriceClass_100", "PriceClass_200", "PriceClass_All"], var.cloudfront_price_class)
    error_message = "Must be PriceClass_100, PriceClass_200 or PriceClass_All."
  }
}

variable "cloudfront_log_bucket_domain_name" {
  description = "Bucket domain name for CloudFront access logs. Managed outside this module so log retention is not coupled to media."
  type        = string
}

variable "web_acl_arn" {
  description = <<-EOT
    WAF web ACL for the distribution. Null to attach none.

    Must be a CLOUDFRONT-scope ACL created in us-east-1 — a REGIONAL ACL is silently unattachable and
    the error names neither the scope nor the region. The edge module builds the right one.
  EOT
  type        = string
  default     = null
}

variable "media_domain_name" {
  description = "Custom hostname for the media distribution, e.g. media.nexora.app. Null serves the cloudfront.net name."
  type        = string
  default     = null
}

variable "media_certificate_arn" {
  description = <<-EOT
    ACM certificate for media_domain_name. Null uses the default *.cloudfront.net certificate.

    Must be issued in us-east-1 — CloudFront reads certificates from nowhere else — and must already be
    validated: pass the aws_acm_certificate_validation's certificate_arn, not the certificate's own, so
    the distribution waits for validation instead of failing on a pending certificate.
  EOT
  type        = string
  default     = null

  validation {
    condition     = var.media_certificate_arn == null || can(regex("^arn:aws:acm:us-east-1:", var.media_certificate_arn))
    error_message = "The CloudFront certificate must be an ACM certificate in us-east-1."
  }
}

variable "tags" {
  description = "Tags applied to every resource in this module."
  type        = map(string)
  default     = {}
}
