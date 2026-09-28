# Endpoints are exported; credentials are not.
#
# The password and the AUTH token exist in Secrets Manager and in state, and a task reads them at
# startup by ARN. Exporting them as module outputs would additionally put them in the root module's
# state and in any `terraform output` a person runs — so the ARNs are the output and the values are not.

output "database_endpoint" {
  description = "RDS address, without the port."
  value       = aws_db_instance.main.address
}

output "database_port" {
  description = "RDS port."
  value       = aws_db_instance.main.port
}

output "database_name" {
  description = "Initial database name."
  value       = aws_db_instance.main.db_name
}

output "database_secret_arn" {
  description = <<-EOT
    Secrets Manager ARN holding the master credentials and a ready-made JDBC URL.

    The task definition references this ARN; the secret's value never passes through Terraform's
    outputs or a CI log.
  EOT
  value       = aws_secretsmanager_secret.database.arn
}

output "database_app_secret_arn" {
  description = <<-EOT
    Secrets Manager ARN holding the non-owner application login (username, password, jdbc_url).
    Consumed by the compute module only when the environment sets use_dedicated_database_role, i.e.
    after the role has been created in the database (docs/operations/DATABASE_ACCESS.md §2.3).
  EOT
  value       = aws_secretsmanager_secret.database_app.arn
}

output "cache_primary_endpoint" {
  description = "Redis primary. Writes and, in Phase 1, reads too."
  value       = aws_elasticache_replication_group.main.primary_endpoint_address
}

output "cache_reader_endpoint" {
  description = <<-EOT
    Redis reader endpoint.

    Exported and deliberately unused: nothing routes reads to it yet, because splitting reads needs the
    read-your-writes handling that TODO.md still lists as open. Exported now so wiring it later is a
    one-line change rather than a module change.
  EOT
  value       = aws_elasticache_replication_group.main.reader_endpoint_address
}

output "cache_secret_arn" {
  description = "Secrets Manager ARN holding the Redis AUTH token and endpoints."
  value       = aws_secretsmanager_secret.redis.arn
}

output "secret_arns" {
  description = "Every secret this module owns, for the task role's read policy."
  value = [
    aws_secretsmanager_secret.database.arn,
    aws_secretsmanager_secret.database_app.arn,
    aws_secretsmanager_secret.redis.arn,
  ]
}

# ---- for the backup and alarms modules

output "database_arn" {
  description = "RDS instance ARN, for the AWS Backup selection."
  value       = aws_db_instance.main.arn
}

output "database_identifier" {
  description = "RDS instance identifier, the DBInstanceIdentifier dimension of its CloudWatch metrics."
  value       = aws_db_instance.main.identifier
}

output "cache_member_clusters" {
  description = "ElastiCache node ids, the CacheClusterId dimension of the per-node CloudWatch metrics. Unknown until apply."
  value       = aws_elasticache_replication_group.main.member_clusters
}

# The two values the alarms module derives node ids from. Both are known at plan time, unlike
# member_clusters, so a for_each over the result plans on an environment that does not exist yet.
output "cache_replication_group_id" {
  description = "Replication group id. Its nodes are <id>-001, <id>-002, …"
  value       = aws_elasticache_replication_group.main.replication_group_id
}

output "cache_node_count" {
  description = "Nodes in the replication group: the primary plus cache_replica_count."
  value       = var.cache_replica_count + 1
}
