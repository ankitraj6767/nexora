output "zone_id" {
  description = "The hosted zone in use, created or adopted."
  value       = local.zone_id
}

output "name_servers" {
  description = "Delegate the domain to these when the zone was created here. Empty for an adopted zone."
  value       = var.create_hosted_zone ? aws_route53_zone.main[0].name_servers : []
}

output "hostnames" {
  description = "Every public hostname, keyed web/www/api/studio/admin/media."
  value       = local.hostnames
}

output "alb_certificate_arn" {
  description = "Validated regional certificate for the ALB's HTTPS listener."
  value       = aws_acm_certificate_validation.alb.certificate_arn
}

output "media_certificate_arn" {
  description = "Validated us-east-1 certificate for the media distribution."
  value       = aws_acm_certificate_validation.media.certificate_arn
}

output "cloudfront_web_acl_arn" {
  description = "CLOUDFRONT-scope WAF ACL (us-east-1) for the media distribution."
  value       = aws_wafv2_web_acl.cloudfront.arn
}
