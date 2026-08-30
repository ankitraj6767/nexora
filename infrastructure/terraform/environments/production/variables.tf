variable "region" {
  description = "AWS region. ap-south-1 (Mumbai) — the first market is India."
  type        = string
  default     = "ap-south-1"
}

variable "vpc_cidr" {
  description = "Production VPC CIDR. Distinct from staging's so the two can be peered later without renumbering."
  type        = string
  default     = "10.20.0.0/16"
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
  description = "ACM certificate for the HTTPS listener, in this region. TODO(infra): account-specific."
  type        = string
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
