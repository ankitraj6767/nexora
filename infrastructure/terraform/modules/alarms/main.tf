##############################################################################
# Alarms — CloudWatch alarms on the AWS-side signals, to one SNS topic.
#
# What this covers and what it does not:
#
#   here (CloudWatch)        the load balancer, the database, the cache and the
#                            ECS scheduler — signals AWS measures and the
#                            application cannot report on its own behalf. An API
#                            that is down does not export "I am down".
#   Prometheus (alerts.yml)  the application's own metrics: outbox lag, auth
#                            failures, per-route latency. See
#                            docs/operations/OBSERVABILITY.md.
#
# Overlap is deliberate for latency: the ALB's TargetResponseTime is the view from
# outside the task, and it is the one that still reports when the task's metrics
# pipeline is what broke.
#
# Every alarm pages through the same topic with both ALARM and OK actions, so a
# recovered alarm closes itself in the inbox instead of leaving somebody to check.
##############################################################################

terraform {
  required_version = ">= 1.9.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
  }
}

data "aws_caller_identity" "current" {}

locals {
  tags = merge(var.tags, { Module = "alarms" })

  actions = [aws_sns_topic.alarms.arn]
}

##############################################################################
# Topic
#
# Its own KMS key rather than the environment key. CloudWatch publishes to an
# encrypted topic as the cloudwatch.amazonaws.com principal, which needs
# GenerateDataKey and Decrypt on the key — granting that on the key that also
# protects the database and every secret would widen that key's policy for the
# sake of alarm messages, which contain nothing sensitive.
##############################################################################

resource "aws_kms_key" "alarms" {
  description             = "${var.name_prefix} — alarm notifications."
  enable_key_rotation     = true
  deletion_window_in_days = 30

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "EnableIAMPolicies"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "AllowCloudWatchToPublish"
        Effect    = "Allow"
        Principal = { Service = "cloudwatch.amazonaws.com" }
        Action    = ["kms:GenerateDataKey*", "kms:Decrypt"]
        Resource  = "*"
        Condition = {
          StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        }
      },
      {
        # EventBridge delivers the AWS Backup job-failure events (backup.tf) to this
        # encrypted topic, and needs the key to do it. Without this statement the
        # rule's invocations fail silently — FailedInvocations climbs and nobody is paged.
        Sid       = "AllowEventBridgeToPublish"
        Effect    = "Allow"
        Principal = { Service = "events.amazonaws.com" }
        Action    = ["kms:GenerateDataKey*", "kms:Decrypt"]
        Resource  = "*"
      },
    ]
  })

  tags = local.tags
}

resource "aws_kms_alias" "alarms" {
  name          = "alias/${var.name_prefix}-alarms"
  target_key_id = aws_kms_key.alarms.key_id
}

resource "aws_sns_topic" "alarms" {
  name              = "${var.name_prefix}-alarms"
  kms_master_key_id = aws_kms_key.alarms.arn
  tags              = local.tags
}

data "aws_iam_policy_document" "topic" {
  # The default topic policy, restated: aws_sns_topic_policy replaces the whole
  # document, so leaving this out would lock the account out of its own topic.
  statement {
    sid    = "OwnerManages"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
    actions = [
      "sns:GetTopicAttributes",
      "sns:SetTopicAttributes",
      "sns:AddPermission",
      "sns:RemovePermission",
      "sns:DeleteTopic",
      "sns:Subscribe",
      "sns:ListSubscriptionsByTopic",
      "sns:Publish",
    ]
    resources = [aws_sns_topic.alarms.arn]
  }

  statement {
    sid    = "CloudWatchPublishes"
    effect = "Allow"
    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.alarms.arn]
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }

  statement {
    sid    = "EventBridgePublishes"
    effect = "Allow"
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com"]
    }
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.alarms.arn]
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_sns_topic_policy" "alarms" {
  arn    = aws_sns_topic.alarms.arn
  policy = data.aws_iam_policy_document.topic.json
}

# Email subscriptions stay "PendingConfirmation" until somebody clicks the link AWS
# sends, and an unconfirmed subscription receives nothing. The README's apply order
# includes confirming them; an alarm topic nobody is subscribed to is the most
# common way alerting turns out not to exist.
resource "aws_sns_topic_subscription" "email" {
  for_each = toset(var.alarm_email_addresses)

  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = each.value
}

##############################################################################
# Load balancer
##############################################################################

# 5xx as a rate, not a count. A count threshold is wrong at every traffic level
# but one: too sensitive at peak, blind at night. Both target and ELB 5xx, because
# a 502/503 from the ALB itself (no healthy target, a task dying mid-response) is
# the outage case and is not counted in the target metric at all.
#
# The volume floor stops three errors out of five requests at 04:00 paging anyone.
resource "aws_cloudwatch_metric_alarm" "alb_5xx_rate" {
  alarm_name          = "${var.name_prefix}-alb-5xx-rate"
  alarm_description   = "ALB 5xx (target + ELB) above ${var.alb_5xx_rate_percent}% of requests over 5 minutes, with at least ${var.alb_5xx_min_requests} requests."
  comparison_operator = "GreaterThanThreshold"
  threshold           = var.alb_5xx_rate_percent
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions

  metric_query {
    id          = "rate"
    label       = "5xx percent"
    return_data = true
    expression  = "IF(FILL(requests, 0) >= ${var.alb_5xx_min_requests}, 100 * (FILL(target5xx, 0) + FILL(elb5xx, 0)) / FILL(requests, 1), 0)"
  }

  metric_query {
    id = "target5xx"
    metric {
      namespace   = "AWS/ApplicationELB"
      metric_name = "HTTPCode_Target_5XX_Count"
      dimensions  = { LoadBalancer = var.alb_arn_suffix }
      period      = 300
      stat        = "Sum"
    }
  }

  metric_query {
    id = "elb5xx"
    metric {
      namespace   = "AWS/ApplicationELB"
      metric_name = "HTTPCode_ELB_5XX_Count"
      dimensions  = { LoadBalancer = var.alb_arn_suffix }
      period      = 300
      stat        = "Sum"
    }
  }

  metric_query {
    id = "requests"
    metric {
      namespace   = "AWS/ApplicationELB"
      metric_name = "RequestCount"
      dimensions  = { LoadBalancer = var.alb_arn_suffix }
      period      = 300
      stat        = "Sum"
    }
  }

  tags = local.tags
}

# p95 and p99 per target group. Per target group rather than per load balancer:
# the API and the web tier have different normal latencies, and an average across
# them hides a regression in either behind the other's volume.
locals {
  latency_alarms = merge([
    for service, suffix in var.latency_target_groups : {
      for pct, threshold in { p95 = var.latency_p95_seconds, p99 = var.latency_p99_seconds } :
      "${service}-${pct}" => { service = service, suffix = suffix, stat = pct, threshold = threshold }
    }
  ]...)
}

resource "aws_cloudwatch_metric_alarm" "latency" {
  for_each = local.latency_alarms

  alarm_name          = "${var.name_prefix}-${each.value.service}-latency-${each.value.stat}"
  alarm_description   = "${each.value.service} TargetResponseTime ${each.value.stat} above ${each.value.threshold}s for 10 of 15 minutes."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "TargetResponseTime"
  extended_statistic  = each.value.stat
  period              = 300
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  comparison_operator = "GreaterThanThreshold"
  threshold           = each.value.threshold
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions

  dimensions = {
    LoadBalancer = var.alb_arn_suffix
    TargetGroup  = each.value.suffix
  }

  tags = local.tags
}

##############################################################################
# Database
##############################################################################

resource "aws_cloudwatch_metric_alarm" "rds_cpu" {
  alarm_name          = "${var.name_prefix}-rds-cpu"
  alarm_description   = "RDS CPU above ${var.rds_cpu_percent}% for 15 minutes."
  namespace           = "AWS/RDS"
  metric_name         = "CPUUtilization"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  comparison_operator = "GreaterThanThreshold"
  threshold           = var.rds_cpu_percent
  treat_missing_data  = "breaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
  dimensions          = { DBInstanceIdentifier = var.rds_instance_identifier }
  tags                = local.tags
}

# Storage autoscaling (max_allocated_storage) grows the volume, but only in steps
# and at most once every six hours. A runaway write — an outbox that stopped
# draining, a log table without retention — can outpace it, and a full volume puts
# the instance into storage-full, which is a write outage.
resource "aws_cloudwatch_metric_alarm" "rds_free_storage" {
  alarm_name          = "${var.name_prefix}-rds-free-storage"
  alarm_description   = "RDS free storage below ${floor(var.rds_free_storage_bytes / 1073741824)} GiB."
  namespace           = "AWS/RDS"
  metric_name         = "FreeStorageSpace"
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "LessThanThreshold"
  threshold           = var.rds_free_storage_bytes
  treat_missing_data  = "breaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
  dimensions          = { DBInstanceIdentifier = var.rds_instance_identifier }
  tags                = local.tags
}

# Connections near max_connections means the next scale-out cannot connect: every
# new task opens its Hikari pool at startup, fails, and the circuit breaker rolls
# the deployment back — or a scale-out under load simply adds crash-looping tasks.
resource "aws_cloudwatch_metric_alarm" "rds_connections" {
  alarm_name          = "${var.name_prefix}-rds-connections"
  alarm_description   = "RDS connections above ${var.rds_max_connections} for 10 minutes."
  namespace           = "AWS/RDS"
  metric_name         = "DatabaseConnections"
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "GreaterThanThreshold"
  threshold           = var.rds_max_connections
  treat_missing_data  = "breaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
  dimensions          = { DBInstanceIdentifier = var.rds_instance_identifier }
  tags                = local.tags
}

##############################################################################
# Cache
#
# Per node. ElastiCache names the members of a cluster-mode-disabled replication
# group <replication_group_id>-001, -002, …, so the ids are derived from values
# known at plan time. for_each over the resource's member_clusters attribute would
# not plan on a fresh environment, because that attribute is unknown until apply.
##############################################################################

locals {
  cache_nodes = toset([for i in range(1, var.cache_node_count + 1) : format("%s-%03d", var.cache_replication_group_id, i)])
}

resource "aws_cloudwatch_metric_alarm" "cache_memory" {
  for_each = local.cache_nodes

  alarm_name          = "${each.key}-memory"
  alarm_description   = "Redis node ${each.key} memory above ${var.cache_memory_percent}% of maxmemory."
  namespace           = "AWS/ElastiCache"
  metric_name         = "DatabaseMemoryUsagePercentage"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "GreaterThanThreshold"
  threshold           = var.cache_memory_percent
  treat_missing_data  = "breaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
  dimensions          = { CacheClusterId = each.key }
  tags                = local.tags
}

# Evictions mean Redis is discarding keys to stay under maxmemory. For a cache that
# is only an inconvenience; this Redis also holds rate-limit buckets and realtime
# subscriptions, and an evicted rate-limit bucket is a limit that silently reset.
resource "aws_cloudwatch_metric_alarm" "cache_evictions" {
  for_each = local.cache_nodes

  alarm_name          = "${each.key}-evictions"
  alarm_description   = "Redis node ${each.key} evicted more than ${var.cache_evictions_threshold} keys in 5 minutes."
  namespace           = "AWS/ElastiCache"
  metric_name         = "Evictions"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = var.cache_evictions_threshold
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.actions
  ok_actions          = local.actions
  dimensions          = { CacheClusterId = each.key }
  tags                = local.tags
}

##############################################################################
# ECS — running below desired
#
# From Container Insights (enabled on the cluster). Sustained for five minutes so
# a normal task replacement does not page; a crash loop, a failed image pull or
# exhausted Fargate capacity does.
#
# Missing running-count data is treated as zero running tasks: a service whose
# tasks have all stopped reports nothing, and that is the case this exists for.
##############################################################################

resource "aws_cloudwatch_metric_alarm" "ecs_running_below_desired" {
  for_each = toset(var.ecs_service_names)

  alarm_name          = "${var.name_prefix}-${each.key}-running-below-desired"
  alarm_description   = "ECS service ${each.key}: fewer tasks running than desired for 5 minutes."
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  treat_missing_data  = "missing"
  alarm_actions       = local.actions
  ok_actions          = local.actions

  metric_query {
    id          = "shortfall"
    label       = "desired minus running"
    return_data = true
    expression  = "desired - FILL(running, 0)"
  }

  metric_query {
    id = "desired"
    metric {
      namespace   = "ECS/ContainerInsights"
      metric_name = "DesiredTaskCount"
      dimensions  = { ClusterName = var.ecs_cluster_name, ServiceName = each.key }
      period      = 60
      stat        = "Minimum"
    }
  }

  metric_query {
    id = "running"
    metric {
      namespace   = "ECS/ContainerInsights"
      metric_name = "RunningTaskCount"
      dimensions  = { ClusterName = var.ecs_cluster_name, ServiceName = each.key }
      period      = 60
      # Maximum against desired's Minimum: a minute counts as short only if the
      # service was short for all of it, so a task swap inside the minute does not.
      stat = "Maximum"
    }
  }

  tags = local.tags
}
