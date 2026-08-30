variable "name_prefix" {
  description = "Prefixes every resource name, e.g. nexora-staging."
  type        = string

  validation {
    # Length matters: several AWS names derived from this have a 32-character ceiling, and the failure
    # arrives partway through an apply rather than at plan time.
    condition     = can(regex("^[a-z][a-z0-9-]{2,20}$", var.name_prefix))
    error_message = "name_prefix must be 3-21 lowercase alphanumeric or hyphen characters, starting with a letter."
  }
}

variable "account_id" {
  description = "AWS account id. Used in the confused-deputy conditions on the flow-log role."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "account_id must be exactly 12 digits."
  }
}

variable "vpc_cidr" {
  description = "VPC CIDR. Needs room for six /20 subnets, so /16 is the practical minimum."
  type        = string
  default     = "10.20.0.0/16"

  validation {
    condition     = can(cidrsubnet(var.vpc_cidr, 4, 5))
    error_message = "vpc_cidr must be large enough to carve six /20 subnets — use a /16."
  }
}

variable "single_nat_gateway" {
  description = <<-EOT
    One NAT gateway for the whole VPC instead of one per availability zone.

    True in staging: ~$32/month instead of ~$64, and an AZ failure taking out staging egress is an
    acceptable outcome. Must be false in production, where it would be a single point of failure for
    all outbound traffic — including the media pipeline's writes and every notification delivery.
  EOT
  type        = bool
  default     = false
}

variable "log_kms_key_arn" {
  description = <<-EOT
    KMS key for the flow-log group. Null uses the CloudWatch service key.

    Flow logs record which addresses talked to which, which is operational metadata rather than user
    content — so the service key is defensible. Production passes a customer-managed key anyway,
    because the same log group is the one an incident responder reads and key-level access control is
    the cheapest way to keep that audience narrow.
  EOT
  type        = string
  default     = null
}

variable "tags" {
  description = "Tags applied to every resource in this module."
  type        = map(string)
  default     = {}
}
