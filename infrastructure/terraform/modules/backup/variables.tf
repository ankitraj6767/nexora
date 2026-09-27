variable "name_prefix" {
  description = "Prefixes every resource name."
  type        = string
}

variable "kms_key_arn" {
  description = <<-EOT
    The environment's customer-managed key, in the primary region. Encrypts the primary vault, and is the
    key the backup role needs to read the SSE-KMS buckets it copies.
  EOT
  type        = string
}

variable "resource_arns" {
  description = <<-EOT
    What is backed up, by ARN: the RDS instance and the media and exports buckets.

    Not the uploads bucket. It holds unvalidated inbound objects for minutes, and anything worth keeping
    has already been processed into media — backing it up would keep, for 35 days, exactly the content
    the pipeline rejected.
  EOT
  type        = list(string)

  validation {
    condition     = length(var.resource_arns) > 0
    error_message = "A backup selection with nothing in it reports success and protects nothing."
  }
}

variable "retention_days" {
  description = "How long each recovery point, and its cross-region copy, is kept."
  type        = number
  default     = 35

  validation {
    # AWS Backup requires delete_after to be at least 1; below 7 a weekly restore drill can find
    # nothing older than the incident it is rehearsing.
    condition     = var.retention_days >= 7
    error_message = "retention_days must be at least 7."
  }
}

variable "tags" {
  description = "Tags applied to every resource in this module."
  type        = map(string)
  default     = {}
}
