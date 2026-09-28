##############################################################################
# Audit archive — the off-account, write-once home of sealed audit batches.
#
# AuditArchiveSealer (backend security module) seals security_audit_event per
# shard into manifest + batch objects here, hourly. The bucket exists so that
# the chain head is known somewhere the production database — and the
# production account — cannot rewrite (TODO.md, "no off-account archive";
# DISASTER_RECOVERY.md §2 "Audit archive").
#
# Every resource uses the aws.archive provider, which the environment points at
# a SEPARATE AWS account (an assume-role into it; no account id is written
# here). A precondition refuses the same account unless allow_same_account is
# set, so pointing the alias at production by mistake fails at plan time.
#
#   Object Lock, COMPLIANCE mode, default retention on every object: nobody —
#     including the archive account's root — can delete or overwrite a sealed
#     object version before retention_days.
#   Bucket policy: the application role may s3:PutObject under the prefix and do
#     nothing else. No Get, no List, no Delete. Readers (an auditor role, or the
#     app role if the verifier's archive cross-check is wanted) are a separate,
#     empty-by-default list with GetObject only.
#   SSE-KMS under a key in the archive account; the writer may only encrypt.
##############################################################################

terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 5.70"
      configuration_aliases = [aws.archive]
    }
  }
}

data "aws_caller_identity" "archive" {
  provider = aws.archive
}

# The account the application runs in, from the default provider. Used only for
# the separate-account check.
data "aws_caller_identity" "application" {}

data "aws_region" "archive" {
  provider = aws.archive
}

locals {
  tags         = merge(var.tags, { Module = "audit_archive" })
  bucket_name  = coalesce(var.bucket_name, "${var.name_prefix}-audit-archive")
  prefix       = trim(var.prefix, "/")
  object_arns  = "arn:aws:s3:::${local.bucket_name}/${local.prefix}/*"
  archive_root = "arn:aws:iam::${data.aws_caller_identity.archive.account_id}:root"
}

##############################################################################
# KMS (archive account)
##############################################################################

resource "aws_kms_key" "archive" {
  provider = aws.archive

  description             = "${var.name_prefix} — sealed audit archive."
  enable_key_rotation     = true
  deletion_window_in_days = 30

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat(
      [
        {
          Sid       = "ArchiveAccountAdministers"
          Effect    = "Allow"
          Principal = { AWS = local.archive_root }
          Action    = "kms:*"
          Resource  = "*"
        },
        {
          # Encrypt only. The writer never needs to decrypt what it wrote.
          Sid       = "WriterEncryptsThroughS3"
          Effect    = "Allow"
          Principal = { AWS = var.writer_role_arns }
          Action    = ["kms:GenerateDataKey", "kms:Encrypt"]
          Resource  = "*"
          Condition = {
            StringEquals = { "kms:ViaService" = "s3.${data.aws_region.archive.name}.amazonaws.com" }
          }
        },
      ],
      length(var.reader_role_arns) == 0 ? [] : [
        {
          Sid       = "ReaderDecryptsThroughS3"
          Effect    = "Allow"
          Principal = { AWS = var.reader_role_arns }
          Action    = ["kms:Decrypt"]
          Resource  = "*"
          Condition = {
            StringEquals = { "kms:ViaService" = "s3.${data.aws_region.archive.name}.amazonaws.com" }
          }
        },
      ],
    )
  })

  tags = local.tags
}

resource "aws_kms_alias" "archive" {
  provider = aws.archive

  name          = "alias/${var.name_prefix}-audit-archive"
  target_key_id = aws_kms_key.archive.key_id
}

##############################################################################
# Bucket
##############################################################################

resource "aws_s3_bucket" "archive" {
  provider = aws.archive

  bucket = local.bucket_name

  # Object Lock can only be switched on at creation, and never off.
  object_lock_enabled = true

  # A bucket full of compliance-locked objects cannot be emptied anyway; this
  # stops a destroy from even trying.
  force_destroy = false

  tags = local.tags

  lifecycle {
    prevent_destroy = true

    precondition {
      condition = (var.allow_same_account
      || data.aws_caller_identity.archive.account_id != data.aws_caller_identity.application.account_id)
      error_message = <<-EOT
        The aws.archive provider resolves to the application's own account. The archive exists to be out of
        reach of that account; point the alias at the separate archive account (audit_archive_role_arn), or
        set allow_same_account = true for a non-production experiment.
      EOT
    }
  }
}

resource "aws_s3_bucket_versioning" "archive" {
  provider = aws.archive

  bucket = aws_s3_bucket.archive.id
  versioning_configuration {
    # Required by Object Lock, and cannot be suspended once it is on.
    status = "Enabled"
  }
}

resource "aws_s3_bucket_object_lock_configuration" "archive" {
  provider = aws.archive

  bucket = aws_s3_bucket.archive.id

  rule {
    default_retention {
      mode = "COMPLIANCE"
      days = var.retention_days
    }
  }

  depends_on = [aws_s3_bucket_versioning.archive]
}

resource "aws_s3_bucket_ownership_controls" "archive" {
  provider = aws.archive

  bucket = aws_s3_bucket.archive.id
  rule {
    # ACLs off: objects written cross-account belong to the archive account, not
    # to the writer, so the writer's account cannot later change their ACL.
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "archive" {
  provider = aws.archive

  bucket                  = aws_s3_bucket.archive.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "archive" {
  provider = aws.archive

  bucket = aws_s3_bucket.archive.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.archive.arn
    }
    bucket_key_enabled = true
  }
}

# Expire object versions once their compliance retention has passed, so the
# bucket does not grow for ever. S3 refuses to expire a locked version early, so
# this cannot shorten retention; null keeps everything indefinitely.
resource "aws_s3_bucket_lifecycle_configuration" "archive" {
  provider = aws.archive
  count    = var.expire_after_days == null ? 0 : 1

  bucket = aws_s3_bucket.archive.id

  rule {
    id     = "expire-after-retention"
    status = "Enabled"
    filter {}

    expiration {
      days = var.expire_after_days
    }
    noncurrent_version_expiration {
      noncurrent_days = var.expire_after_days
    }
  }

  depends_on = [aws_s3_bucket_versioning.archive]

  lifecycle {
    precondition {
      condition     = var.expire_after_days == null || coalesce(var.expire_after_days, 0) >= var.retention_days
      error_message = "expire_after_days must be at least retention_days; S3 would refuse the early expiry anyway."
    }
  }
}

##############################################################################
# Bucket policy
##############################################################################

data "aws_iam_policy_document" "archive" {
  statement {
    sid    = "WriterPutsSealsOnly"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = var.writer_role_arns
    }
    actions   = ["s3:PutObject"]
    resources = [local.object_arns]
  }

  dynamic "statement" {
    for_each = length(var.reader_role_arns) == 0 ? [] : [1]
    content {
      sid    = "ReadersGetSeals"
      effect = "Allow"
      principals {
        type        = "AWS"
        identifiers = var.reader_role_arns
      }
      actions   = ["s3:GetObject", "s3:GetObjectVersion", "s3:GetObjectRetention"]
      resources = [local.object_arns]
    }
  }

  # The writers may do nothing but PutObject, even if a later statement or an
  # identity policy in their own account says otherwise.
  statement {
    sid    = "WritersNothingElse"
    effect = "Deny"
    principals {
      type        = "AWS"
      identifiers = var.writer_role_arns
    }
    # A writer that is also listed as a reader (the app, when the verifier's
    # archive cross-check is enabled) keeps the read actions the reader
    # statement grants; every other action stays denied.
    not_actions = concat(["s3:PutObject"],
      length(setintersection(var.writer_role_arns, var.reader_role_arns)) > 0
      ? ["s3:GetObject", "s3:GetObjectVersion", "s3:GetObjectRetention"]
    : [])
    resources = [
      "arn:aws:s3:::${local.bucket_name}",
      "arn:aws:s3:::${local.bucket_name}/*",
    ]
  }

  # Nobody changes retention or removes a version through this bucket's policy
  # surface. Compliance mode already refuses these for locked versions; the deny
  # also covers delete markers, which Object Lock does not prevent.
  statement {
    sid    = "NoDeletesNoRetentionChanges"
    effect = "Deny"
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    actions = [
      "s3:DeleteObject",
      "s3:DeleteObjectVersion",
      "s3:PutObjectRetention",
      "s3:PutObjectLegalHold",
      "s3:BypassGovernanceRetention",
    ]
    # Not s3:PutBucketObjectLockConfiguration: denying it would also block this
    # module from ever changing retention_days. A change to the default retention
    # is alerted on instead (DISASTER_RECOVERY.md §6, RB-24); in compliance mode it
    # can only affect objects written after it, never ones already sealed.
    resources = [
      "arn:aws:s3:::${local.bucket_name}",
      "arn:aws:s3:::${local.bucket_name}/*",
    ]
  }

  statement {
    sid    = "TlsOnly"
    effect = "Deny"
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    actions = ["s3:*"]
    resources = [
      "arn:aws:s3:::${local.bucket_name}",
      "arn:aws:s3:::${local.bucket_name}/*",
    ]
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "archive" {
  provider = aws.archive

  bucket = aws_s3_bucket.archive.id
  policy = data.aws_iam_policy_document.archive.json

  depends_on = [
    aws_s3_bucket_public_access_block.archive,
    aws_s3_bucket_object_lock_configuration.archive,
    aws_s3_bucket_server_side_encryption_configuration.archive,
  ]
}
