output "vpc_id" {
  description = "VPC id."
  value       = aws_vpc.main.id
}

output "vpc_cidr" {
  description = "VPC CIDR, for callers that need to scope a rule to in-VPC traffic."
  value       = aws_vpc.main.cidr_block
}

output "public_subnet_ids" {
  description = "Public subnets. The ALB only."
  value       = aws_subnet.public[*].id
}

output "private_subnet_ids" {
  description = "Private subnets. ECS tasks."
  value       = aws_subnet.private[*].id
}

output "isolated_subnet_ids" {
  description = "Isolated subnets with no internet route. RDS and ElastiCache."
  value       = aws_subnet.isolated[*].id
}

output "availability_zones" {
  description = "The AZs actually used, so the data module places subnet groups consistently."
  value       = local.azs
}

# Security groups are exported as ids rather than as whole objects so that a consumer cannot add an
# inline rule to one. Rules belong next to their group, in this module — see the note in main.tf about
# inline blocks silently reverting rules added elsewhere.
output "alb_security_group_id" {
  description = "The only internet-facing security group."
  value       = aws_security_group.alb.id
}

output "tasks_security_group_id" {
  description = "ECS tasks. Enumerated egress; no inbound except from the ALB."
  value       = aws_security_group.tasks.id
}

output "web_tasks_security_group_id" {
  description = "Next.js web tier tasks. Inbound from the ALB on 3000; outbound to the API tier and VPC endpoints only."
  value       = aws_security_group.web_tasks.id
}

output "database_security_group_id" {
  description = "RDS. Ingress from the task tier only, and deliberately no egress rule at all."
  value       = aws_security_group.database.id
}

output "cache_security_group_id" {
  description = "ElastiCache. Ingress from the task tier only."
  value       = aws_security_group.cache.id
}
