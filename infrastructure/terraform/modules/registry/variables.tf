variable "namespace" {
  description = "Repository name prefix, e.g. nexora-staging. Repositories are <namespace>/<deployable>."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,40}$", var.namespace))
    error_message = "namespace must be lowercase alphanumeric or hyphen."
  }
}

variable "repositories" {
  description = "One repository per deployable. Must match the compute module's service names."
  type        = list(string)
  default     = ["api", "realtime", "workers", "web", "admin", "creator-studio"]
}

variable "kms_key_arn" {
  description = "Customer-managed key for image layer encryption at rest."
  type        = string
}

variable "keep_releases" {
  description = <<-EOT
    Release images kept per repository. This is the rollback horizon: an older task definition whose
    image has been expired cannot be rolled back to, and cannot even launch a replacement task.
  EOT
  type        = number
  default     = 30

  validation {
    condition     = var.keep_releases >= 5
    error_message = "Keep at least 5 releases, or a rollback two deploys back has nothing to pull."
  }
}

variable "pull_principal_arns" {
  description = "Extra principals (e.g. another account's deploy role) allowed to pull. Empty = same-account IAM only."
  type        = list(string)
  default     = []
}

variable "tags" {
  description = "Tags applied to every resource in this module."
  type        = map(string)
  default     = {}
}
