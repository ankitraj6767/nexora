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
  description = "The three service names."
  value       = [for s in aws_ecs_service.service : s.name]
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
  description = "One log group per service."
  value       = { for k, g in aws_cloudwatch_log_group.services : k => g.name }
}
