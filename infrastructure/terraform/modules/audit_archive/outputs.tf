output "bucket" {
  description = "The archive bucket name, for NEXORA_AUDIT_ARCHIVE_BUCKET."
  value       = aws_s3_bucket.archive.bucket
}

output "bucket_arn" {
  description = "The archive bucket ARN, for the writer role's identity policy."
  value       = aws_s3_bucket.archive.arn
}

output "region" {
  description = "The archive bucket's region, for NEXORA_AUDIT_ARCHIVE_REGION."
  value       = data.aws_region.archive.name
}

output "kms_key_arn" {
  description = "The archive account's key. The writer's identity policy needs kms:GenerateDataKey on it."
  value       = aws_kms_key.archive.arn
}

output "prefix" {
  description = "The key prefix writers may use."
  value       = local.prefix
}

output "retention" {
  description = "Object Lock default retention applied to every sealed object."
  value       = { mode = "COMPLIANCE", days = var.retention_days }
}
