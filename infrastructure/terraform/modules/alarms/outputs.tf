output "topic_arn" {
  description = "The alarm topic. Subscribe a pager integration here as well as the email addresses."
  value       = aws_sns_topic.alarms.arn
}

output "alarm_names" {
  description = "Every alarm this module created."
  value = concat(
    [
      aws_cloudwatch_metric_alarm.alb_5xx_rate.alarm_name,
      aws_cloudwatch_metric_alarm.rds_cpu.alarm_name,
      aws_cloudwatch_metric_alarm.rds_free_storage.alarm_name,
      aws_cloudwatch_metric_alarm.rds_connections.alarm_name,
    ],
    [for a in aws_cloudwatch_metric_alarm.latency : a.alarm_name],
    [for a in aws_cloudwatch_metric_alarm.cache_memory : a.alarm_name],
    [for a in aws_cloudwatch_metric_alarm.cache_evictions : a.alarm_name],
    [for a in aws_cloudwatch_metric_alarm.ecs_running_below_desired : a.alarm_name],
  )
}

output "backup_alarm_names" {
  description = "The backup no-success alarms and EventBridge rules (backup.tf), empty when backup_monitoring is null."
  value = concat(
    [for alarm in aws_cloudwatch_metric_alarm.backup_no_success : alarm.alarm_name],
    aws_cloudwatch_metric_alarm.backup_copy_no_success[*].alarm_name,
    aws_cloudwatch_event_rule.backup_job_failed[*].name,
    aws_cloudwatch_event_rule.backup_vault_changed[*].name,
  )
}
