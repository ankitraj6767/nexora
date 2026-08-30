output "alb_dns_name" {
  description = "Point a Route53 alias at this."
  value       = module.compute.alb_dns_name
}

output "alb_zone_id" {
  description = "Required for an alias record."
  value       = module.compute.alb_zone_id
}

output "media_cdn_domain_name" {
  description = "CloudFront domain serving media."
  value       = module.storage.media_cdn_domain_name
}

output "ecs_cluster_name" {
  description = "For a deploy pipeline's update-service call."
  value       = module.compute.cluster_name
}

output "database_endpoint" {
  description = "RDS address. Reachable only from the task tier."
  value       = module.data.database_endpoint
}

# No credential outputs. The secrets exist in Secrets Manager and in state; exporting them would put
# them in every `terraform output` anybody runs and in any CI log that captured one. The ARNs are the
# interface.
output "database_secret_arn" {
  description = "Where the master credentials and JDBC URL live."
  value       = module.data.database_secret_arn
}

output "application_secret_arn" {
  description = "Where the JWT secret, cursor signing key, data encryption key and peppers live."
  value       = aws_secretsmanager_secret.application.arn
}

output "kms_key_arn" {
  description = "The environment's customer-managed key."
  value       = aws_kms_key.main.arn
}
