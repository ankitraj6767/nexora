##############################################################################
# Backup — AWS Backup vault, daily plan, cross-region copy.
#
# What this adds on top of what already exists:
#
#   RDS automated backups (data module)  point-in-time recovery, in-region, up to
#                                        backup_retention_days back. The RPO
#                                        control for "somebody ran a bad UPDATE".
#   this plan                            a daily recovery point kept 35 days, and
#                                        a copy of it in a second region. The
#                                        control for "the region, or the account's
#                                        in-region backups, are gone".
#
# The media and exports buckets are selected too. S3 has no automated backup of
# its own, and AWS Backup refuses an unversioned bucket — which is why the storage
# module now versions both (with short noncurrent expiry).
#
# Privacy consequence, stated rather than buried: a recovery point is outside the
# reach of account erasure. An account deleted today is still present in the
# database and exports recovery points until they age out, i.e. for up to
# retention_days. docs/operations/DISASTER_RECOVERY.md records this and the
# re-erasure step a restore must run.
##############################################################################

terraform {
  required_version = ">= 1.9.0"
  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 5.70"
      configuration_aliases = [aws.dr]
    }
  }
}

data "aws_caller_identity" "current" {}
data "aws_region" "dr" {
  provider = aws.dr
}

locals {
  tags = merge(var.tags, { Module = "backup" })
}

##############################################################################
# Vaults
##############################################################################

resource "aws_backup_vault" "primary" {
  name        = "${var.name_prefix}-primary"
  kms_key_arn = var.kms_key_arn

  # Refuse to delete a vault that still holds recovery points. The default is
  # already to refuse; stated so a later `force_destroy = true` is a visible diff.
  force_destroy = false

  tags = local.tags
}

# The DR region needs its own key: a KMS key never leaves its region, so a copy is
# re-encrypted under a key that lives where the copy does.
resource "aws_kms_key" "dr" {
  provider = aws.dr

  description             = "${var.name_prefix} — backup copies in ${data.aws_region.dr.name}."
  enable_key_rotation     = true
  deletion_window_in_days = 30

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "EnableIAMPolicies"
      Effect    = "Allow"
      Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
      Action    = "kms:*"
      Resource  = "*"
    }]
  })

  tags = local.tags
}

resource "aws_kms_alias" "dr" {
  provider = aws.dr

  name          = "alias/${var.name_prefix}-backup-dr"
  target_key_id = aws_kms_key.dr.key_id
}

resource "aws_backup_vault" "dr" {
  provider = aws.dr

  name          = "${var.name_prefix}-dr"
  kms_key_arn   = aws_kms_key.dr.arn
  force_destroy = false

  tags = local.tags
}

# Vault Lock (DISASTER_RECOVERY.md §2, §7). Governance mode when
# changeable_for_days is null: recovery points cannot be deleted early or have
# their retention shortened except by a principal holding
# backup:DeleteBackupVaultLockConfiguration. Compliance mode when it is set: after
# that many days the lock becomes immutable — nobody, including the account root
# and AWS support, can remove it or delete a recovery point before
# min_retention_days. That is the ransomware control, and also irreversible, so
# it is a deliberate per-environment choice rather than a default.
resource "aws_backup_vault_lock_configuration" "primary" {
  count = var.vault_lock.enabled ? 1 : 0

  backup_vault_name   = aws_backup_vault.primary.name
  min_retention_days  = var.vault_lock.min_retention_days
  max_retention_days  = var.vault_lock.max_retention_days
  changeable_for_days = var.vault_lock.changeable_for_days

  lifecycle {
    # A plan rule outside the lock's range is refused by AWS at the next backup,
    # which would surface as a failed job rather than at plan time.
    precondition {
      condition = (var.retention_days >= var.vault_lock.min_retention_days
      && var.retention_days <= var.vault_lock.max_retention_days)
      error_message = "retention_days must lie within vault_lock min/max_retention_days."
    }
  }
}

resource "aws_backup_vault_lock_configuration" "dr" {
  provider = aws.dr
  count    = var.vault_lock.enabled ? 1 : 0

  backup_vault_name   = aws_backup_vault.dr.name
  min_retention_days  = var.vault_lock.min_retention_days
  max_retention_days  = var.vault_lock.max_retention_days
  changeable_for_days = var.vault_lock.changeable_for_days
}

##############################################################################
# RDS automated-backup replication to the DR region (optional)
#
# Continuous: snapshots AND transaction logs are replicated, so a point-in-time
# restore in the DR region reaches minutes before the loss instead of the last
# daily copy. DISASTER_RECOVERY.md §1 records this as the Phase 3 decision that
# takes the region-loss RPO from 24 h to minutes, with a cost attached — so it is
# a variable, off by default, and the §1 table is what changes when it is turned
# on. Encrypted under the DR-region key above.
##############################################################################

resource "aws_db_instance_automated_backups_replication" "dr" {
  provider = aws.dr
  count    = var.rds_pitr_replication.enabled ? 1 : 0

  source_db_instance_arn = var.rds_instance_arn
  retention_period       = var.rds_pitr_replication.retention_days
  kms_key_id             = aws_kms_key.dr.arn

  lifecycle {
    precondition {
      condition     = var.rds_instance_arn != null
      error_message = "rds_pitr_replication.enabled needs rds_instance_arn."
    }
  }
}

##############################################################################
# Plan
##############################################################################

resource "aws_backup_plan" "main" {
  name = "${var.name_prefix}-daily"

  rule {
    rule_name         = "daily"
    target_vault_name = aws_backup_vault.primary.name

    # 18:00 UTC = 23:30 IST, after the RDS automated backup window (17:30-18:00) so
    # the two do not contend for I/O on the instance.
    schedule                 = "cron(0 18 * * ? *)"
    start_window             = 60
    completion_window        = 360
    enable_continuous_backup = false

    lifecycle {
      delete_after = var.retention_days
    }

    copy_action {
      destination_vault_arn = aws_backup_vault.dr.arn
      lifecycle {
        delete_after = var.retention_days
      }
    }

    recovery_point_tags = local.tags
  }

  tags = local.tags
}

##############################################################################
# IAM
##############################################################################

resource "aws_iam_role" "backup" {
  name = "${var.name_prefix}-backup"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "backup.amazonaws.com" }
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
      }
    }]
  })

  tags = local.tags
}

resource "aws_iam_role_policy_attachment" "backup" {
  for_each = toset([
    "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup",
    "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores",
    "arn:aws:iam::aws:policy/AWSBackupServiceRolePolicyForS3Backup",
    "arn:aws:iam::aws:policy/AWSBackupServiceRolePolicyForS3Restore",
  ])

  role       = aws_iam_role.backup.name
  policy_arn = each.value
}

# The buckets are SSE-KMS under the environment's customer-managed key, and the
# managed S3 backup policy grants no KMS permissions on a customer key. Without
# this the S3 backup job fails with AccessDenied on the first object.
data "aws_iam_policy_document" "backup_kms" {
  statement {
    sid    = "UseEnvironmentAndDrKeys"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:Encrypt",
      "kms:GenerateDataKey*",
      "kms:ReEncrypt*",
      "kms:DescribeKey",
      "kms:CreateGrant",
    ]
    resources = [var.kms_key_arn, aws_kms_key.dr.arn]
  }
}

resource "aws_iam_role_policy" "backup_kms" {
  name   = "kms"
  role   = aws_iam_role.backup.id
  policy = data.aws_iam_policy_document.backup_kms.json
}

##############################################################################
# Selection
##############################################################################

resource "aws_backup_selection" "main" {
  name         = "${var.name_prefix}-data"
  plan_id      = aws_backup_plan.main.id
  iam_role_arn = aws_iam_role.backup.arn

  # By ARN rather than by tag. A tag-based selection is one mistagged resource away
  # from silently backing up nothing, and the job reports success either way.
  resources = var.resource_arns
}
