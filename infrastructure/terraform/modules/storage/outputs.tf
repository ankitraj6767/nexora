output "uploads_bucket" {
  description = "Where a signed PUT lands. Never public."
  value       = aws_s3_bucket.main["uploads"].id
}

output "media_bucket" {
  description = "Processed derivatives, served through CloudFront."
  value       = aws_s3_bucket.main["media"].id
}

output "exports_bucket" {
  description = "Account data exports."
  value       = aws_s3_bucket.main["exports"].id
}

output "bucket_arns" {
  description = "Every bucket ARN, for the task role's object-access policy."
  value       = [for b in aws_s3_bucket.main : b.arn]
}

output "media_cdn_domain_name" {
  description = <<-EOT
    The hostname serving media: media_domain_name when set, otherwise the *.cloudfront.net name.

    The application reads this as its media base URL (NEXORA_MEDIA_CDN_BASE_URL), so moving between
    the two is a variable change rather than a code change.
  EOT
  value       = coalesce(var.media_domain_name, aws_cloudfront_distribution.media.domain_name)
}

output "media_cdn_distribution_domain_name" {
  description = "The distribution's own *.cloudfront.net name — the target of the media alias record."
  value       = aws_cloudfront_distribution.media.domain_name
}

output "media_cdn_distribution_id" {
  description = "Distribution id, for cache invalidation from a deploy pipeline."
  value       = aws_cloudfront_distribution.media.id
}

output "media_bucket_arn" {
  description = "Media bucket ARN, for the AWS Backup selection."
  value       = aws_s3_bucket.main["media"].arn
}

output "exports_bucket_arn" {
  description = "Exports bucket ARN, for the AWS Backup selection."
  value       = aws_s3_bucket.main["exports"].arn
}

output "media_cdn_hosted_zone_id" {
  description = "CloudFront's fixed hosted zone id, for the media alias record."
  value       = aws_cloudfront_distribution.media.hosted_zone_id
}
