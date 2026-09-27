output "registry_url" {
  description = "The account's ECR registry host, e.g. 123456789012.dkr.ecr.ap-south-1.amazonaws.com."
  value       = "${data.aws_caller_identity.current.account_id}.dkr.ecr.${data.aws_region.current.name}.amazonaws.com"
}

output "image_repository" {
  description = "Registry plus namespace — the compute module's image_repository input."
  value       = "${data.aws_caller_identity.current.account_id}.dkr.ecr.${data.aws_region.current.name}.amazonaws.com/${var.namespace}"
}

output "repository_urls" {
  description = "Full repository URL per deployable."
  value       = { for k, r in aws_ecr_repository.main : k => r.repository_url }
}

output "repository_arns" {
  description = "Repository ARN per deployable, for a deploy role's push policy."
  value       = { for k, r in aws_ecr_repository.main : k => r.arn }
}
