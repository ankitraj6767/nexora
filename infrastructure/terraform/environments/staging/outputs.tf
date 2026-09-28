output "alb_dns_name" {
  description = "The ALB's own name. The edge module's alias records point every ALB hostname at it."
  value       = module.compute.alb_dns_name
}

output "alb_zone_id" {
  description = "Required for an alias record."
  value       = module.compute.alb_zone_id
}

output "hostnames" {
  description = "Every public hostname: web, www, api, studio, admin, media."
  value       = module.edge.hostnames
}

output "name_servers" {
  description = "Delegate domain_name to these from the parent zone when create_hosted_zone is true."
  value       = module.edge.name_servers
}

output "media_cdn_domain_name" {
  description = "The hostname serving media (media.<domain>)."
  value       = module.storage.media_cdn_domain_name
}

output "ecs_cluster_name" {
  description = "For the deploy workflow's update-service call."
  value       = module.compute.cluster_name
}

output "ecs_service_names" {
  description = "All six services. Each is also its container name and its ECR repository name."
  value       = module.compute.service_names
}

output "task_definition_families" {
  description = "Task definition family per service."
  value       = module.compute.task_definition_families
}

output "ecr_repository_urls" {
  description = "Where the deploy workflow pushes each image."
  value       = module.registry.repository_urls
}

output "internal_api_url" {
  description = "The API's in-VPC address, the web tier's NEXORA_API_URL."
  value       = module.compute.internal_api_url
}

output "database_endpoint" {
  description = "RDS address. Reachable only from the task tier."
  value       = module.data.database_endpoint
}

output "database_identifier" {
  description = "RDS instance identifier, for scripts/dr/restore-drill.sh --source-instance."
  value       = module.data.database_identifier
}

output "backup_vault_name" {
  description = "The in-region AWS Backup vault."
  value       = module.backup.primary_vault_name
}

output "alarm_topic_arn" {
  description = "Every CloudWatch alarm notifies this topic."
  value       = module.alarms.topic_arn
}

# No credential outputs. The secrets exist in Secrets Manager and in state; exporting them would put
# them in every `terraform output` anybody runs and in any CI log that captured one. The ARNs are the
# interface.
output "database_secret_arn" {
  description = "Where the master credentials and JDBC URL live."
  value       = module.data.database_secret_arn
}

output "application_secret_arn" {
  description = "Where the JWT secret, signing and encryption keys, peppers and web tier secrets live."
  value       = aws_secretsmanager_secret.application.arn
}

output "kms_key_arn" {
  description = "The environment's customer-managed key."
  value       = aws_kms_key.main.arn
}

output "migrate_task" {
  description = "Family and network configuration of the one-off migrate task; null unless migrate_task_enabled."
  value       = module.compute.migrate_task
}
