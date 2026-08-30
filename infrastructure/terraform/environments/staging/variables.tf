variable "region" {
  description = "AWS region. ap-south-1 (Mumbai) — the first market is India, so this is where latency matters."
  type        = string
  default     = "ap-south-1"
}

variable "vpc_cidr" {
  description = "Staging VPC CIDR. Distinct from production's so the two can be peered later without renumbering."
  type        = string
  default     = "10.30.0.0/16"
}

variable "image_repository" {
  description = "ECR registry and namespace."
  type        = string
}

variable "image_tag" {
  description = "Commit SHA to deploy. Never `latest` — the compute module refuses it."
  type        = string
}

variable "certificate_arn" {
  description = <<-EOT
    ACM certificate for the HTTPS listener, in this region.

    TODO(infra): account-specific, so there is no sensible default. Until a hosted zone exists this has
    to be supplied on the command line, which is why there is no *.tfvars committed with a placeholder —
    a placeholder ARN fails at apply with a message about certificate validation rather than about
    configuration.
  EOT
  type        = string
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
