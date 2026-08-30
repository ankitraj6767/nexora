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
    The CloudFront domain serving media.

    Currently a *.cloudfront.net name, because the distribution uses the default certificate — see the
    TODO(infra) in main.tf. The application reads this as its media base URL, so pointing a real domain
    at the distribution later is a variable change rather than a code change.
  EOT
  value       = aws_cloudfront_distribution.media.domain_name
}

output "media_cdn_distribution_id" {
  description = "Distribution id, for cache invalidation from a deploy pipeline."
  value       = aws_cloudfront_distribution.media.id
}
