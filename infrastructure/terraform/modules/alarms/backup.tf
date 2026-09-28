##############################################################################
# Backup monitoring — DISASTER_RECOVERY.md §6.
#
# Two independent signals, because each misses what the other catches:
#
#   EventBridge rules   fire on a job that ran and FAILED / ABORTED / EXPIRED
#                       (backup) or FAILED (copy). Fast, specific, and silent
#                       when no job runs at all.
#   "no success" alarms fire when no backup job COMPLETED for a resource type in
#                       the last N hours (26 by default: the daily 18:00 UTC
#                       plan plus its 60-minute start window and slack). They
#                       catch the job that never started — a deleted plan, a
#                       selection that matches nothing, a broken backup role —
#                       which produces no failure event at all.
#
# AWS Backup publishes job metrics only when non-zero, so an hour with no
# completed job has NO datapoint. treat_missing_data = "breaching" is therefore
# what makes a silent day alarm. Dimensions are ResourceType + BackupVaultName
# as the AWS Backup CloudWatch documentation lists them; this has not been
# checked against a live account (README "Status") — an alarm whose dimensions
# match nothing sits in ALARM, which fails loud, not quiet.
##############################################################################

locals {
  backup_monitoring = var.backup_monitoring != null
}

resource "aws_cloudwatch_event_rule" "backup_job_failed" {
  count = local.backup_monitoring ? 1 : 0

  name        = "${var.name_prefix}-backup-job-failed"
  description = "AWS Backup job or copy job failed, aborted or expired (RB-18)."

  event_pattern = jsonencode({
    source = ["aws.backup"]
    "detail-type" = [
      "Backup Job State Change",
      "Copy Job State Change",
    ]
    detail = {
      state = ["FAILED", "ABORTED", "EXPIRED"]
    }
  })

  tags = local.tags
}

resource "aws_cloudwatch_event_target" "backup_job_failed" {
  count = local.backup_monitoring ? 1 : 0

  rule      = aws_cloudwatch_event_rule.backup_job_failed[0].name
  target_id = "alarm-topic"
  arn       = aws_sns_topic.alarms.arn
}

# A vault whose recovery points are being deleted is either the lifecycle doing
# its job or somebody destroying the backups. Only the second is interesting, and
# only a human can tell them apart, so a deletion outside the lifecycle is paged.
resource "aws_cloudwatch_event_rule" "backup_vault_changed" {
  count = local.backup_monitoring ? 1 : 0

  name        = "${var.name_prefix}-backup-vault-changed"
  description = "Backup vault lock, access policy or vault deleted (RB-24)."

  event_pattern = jsonencode({
    source        = ["aws.backup"]
    "detail-type" = ["AWS API Call via CloudTrail"]
    detail = {
      eventSource = ["backup.amazonaws.com"]
      eventName = [
        "DeleteBackupVault",
        "DeleteBackupVaultLockConfiguration",
        "PutBackupVaultLockConfiguration",
        "DeleteBackupVaultAccessPolicy",
        "PutBackupVaultAccessPolicy",
        "DeleteBackupPlan",
        "DeleteBackupSelection",
      ]
    }
  })

  tags = local.tags
}

resource "aws_cloudwatch_event_target" "backup_vault_changed" {
  count = local.backup_monitoring ? 1 : 0

  rule      = aws_cloudwatch_event_rule.backup_vault_changed[0].name
  target_id = "alarm-topic"
  arn       = aws_sns_topic.alarms.arn
}

resource "aws_cloudwatch_metric_alarm" "backup_no_success" {
  for_each = local.backup_monitoring ? toset(var.backup_monitoring.resource_types) : toset([])

  alarm_name        = "${var.name_prefix}-backup-no-success-${lower(each.value)}"
  alarm_description = "No ${each.value} backup job completed in ${var.backup_monitoring.max_hours_without_success} h in vault ${var.backup_monitoring.vault_name} (RB-18)."

  namespace   = "AWS/Backup"
  metric_name = "NumberOfBackupJobsCompleted"
  dimensions = {
    ResourceType    = each.value
    BackupVaultName = var.backup_monitoring.vault_name
  }
  statistic = "Sum"
  period    = 3600

  # Every hour of the window empty. With a daily plan, 26 consecutive empty hours
  # means the 18:00 run did not complete.
  evaluation_periods  = var.backup_monitoring.max_hours_without_success
  datapoints_to_alarm = var.backup_monitoring.max_hours_without_success
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"

  alarm_actions = local.actions
  ok_actions    = local.actions

  tags = local.tags
}

# The cross-region copy. The metric's vault dimension is the DESTINATION vault.
resource "aws_cloudwatch_metric_alarm" "backup_copy_no_success" {
  count = local.backup_monitoring && try(var.backup_monitoring.copy_vault_name, null) != null ? 1 : 0

  alarm_name        = "${var.name_prefix}-backup-copy-no-success"
  alarm_description = "No cross-region backup copy completed into ${var.backup_monitoring.copy_vault_name} in ${var.backup_monitoring.max_hours_without_success} h (RB-20)."

  namespace   = "AWS/Backup"
  metric_name = "NumberOfCopyJobsCompleted"
  dimensions = {
    BackupVaultName = var.backup_monitoring.copy_vault_name
  }
  statistic = "Sum"
  period    = 3600

  # The copy follows the backup, so it gets the backup's window plus its own
  # 6-hour completion window.
  evaluation_periods  = var.backup_monitoring.max_hours_without_success + 6
  datapoints_to_alarm = var.backup_monitoring.max_hours_without_success + 6
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  treat_missing_data  = "breaching"

  alarm_actions = local.actions
  ok_actions    = local.actions

  tags = local.tags
}
