output "alb_dns_name" {
  description = "ALB hostname. A Route53 alias target points at this."
  value       = aws_lb.main.dns_name
}

output "alb_zone_id" {
  description = "Hosted zone id of the ALB, required for an alias record."
  value       = aws_lb.main.zone_id
}

output "cluster_name" {
  description = "ECS cluster name, for a deploy pipeline's update-service call."
  value       = aws_ecs_cluster.main.name
}

output "service_names" {
  description = "All six ECS service names. Each is also its container name and its ECR repository name."
  value       = concat([for s in aws_ecs_service.service : s.name], [for s in aws_ecs_service.web : s.name])
}

output "task_definition_families" {
  description = "Task definition family per service, for the deploy workflow's register-task-definition."
  value = merge(
    { for k, t in aws_ecs_task_definition.service : k => t.family },
    { for k, t in aws_ecs_task_definition.web : k => t.family },
  )
}

output "alb_arn_suffix" {
  description = "The LoadBalancer dimension of the ALB's CloudWatch metrics."
  value       = aws_lb.main.arn_suffix
}

output "target_group_arn_suffixes" {
  description = "The TargetGroup dimension per load-balanced service."
  value = merge(
    {
      api      = aws_lb_target_group.api.arn_suffix
      realtime = aws_lb_target_group.realtime.arn_suffix
    },
    { for k, tg in aws_lb_target_group.web : k => tg.arn_suffix },
  )
}

output "internal_api_url" {
  description = "The API's in-VPC address, as the web tier's NEXORA_API_URL."
  value       = "http://api.${local.internal_domain}:8080"
}

output "task_role_arn" {
  description = "What the application runs as. Object access only."
  value       = aws_iam_role.task.arn
}

output "execution_role_arn" {
  description = "What the ECS agent uses to pull images and inject secrets. Never used by application code."
  value       = aws_iam_role.execution.arn
}

output "web_acl_arn" {
  description = "The regional WAF ACL attached to the ALB. Not usable for CloudFront, which needs a CLOUDFRONT-scope ACL in us-east-1."
  value       = aws_wafv2_web_acl.alb.arn
}

output "log_group_names" {
  description = "One log group per service, all six."
  value       = { for k, g in aws_cloudwatch_log_group.services : k => g.name }
}

output "migrate_task" {
  description = <<-EOT
    What the deploy workflow needs to run the one-off migrate task: its family, and the network
    configuration the services use. Null when migrate_task_enabled is false.
  EOT
  value = var.migrate_task_enabled ? {
    family          = aws_ecs_task_definition.migrate[0].family
    subnets         = var.private_subnet_ids
    security_groups = [var.tasks_security_group_id]
  } : null
}
