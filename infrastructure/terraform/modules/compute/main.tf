##############################################################################
# Compute — ALB, ECS Fargate cluster, three services, IAM, WAF.
#
# ECS Fargate and not EKS. adr/0001 keeps the system a modular monolith and brief
# §98 says not to run Kubernetes without a need; Fargate removes node management
# entirely, which for a team at Phase 1 is the difference between operating a
# product and operating a cluster. The Kubernetes manifests in
# infrastructure/kubernetes exist for Phase 4 and are validated in CI without being
# deployed.
#
# Three services from one image set:
#   api       behind the ALB, autoscaled on request count
#   realtime  behind the ALB on a separate target group, sticky
#   workers   no load balancer at all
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

data "aws_region" "current" {}

locals {
  tags = merge(var.tags, { Module = "compute" })
}

##############################################################################
# Logs
##############################################################################

resource "aws_cloudwatch_log_group" "services" {
  for_each = toset(["api", "realtime", "workers"])

  name              = "/nexora/${var.name_prefix}/${each.key}"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.log_kms_key_arn
  tags              = local.tags
}

##############################################################################
# IAM
#
# Two roles per task, and the split is the whole point of this section.
#
#   execution role  used by the ECS agent, before the container starts: pull the
#                   image, fetch secrets, create log streams.
#   task role       used by the application code at runtime.
#
# Collapsing them into one is the common shortcut and it gives application code the
# ability to read every secret in the account, because that is what the agent needs
# to inject them. Keeping them apart means a compromised request thread can reach
# S3 and nothing else.
##############################################################################

resource "aws_iam_role" "execution" {
  name = "${var.name_prefix}-ecs-execution"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Condition = {
        # Confused-deputy protection: without this, any account's ECS could assume
        # this role.
        StringEquals = { "aws:SourceAccount" = var.account_id }
      }
    }]
  })

  tags = local.tags
}

resource "aws_iam_role_policy_attachment" "execution_managed" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

# Secret reads are scoped to the exact ARNs this deployment owns, not to
# `secretsmanager:*`. The managed policy above deliberately does not grant this.
data "aws_iam_policy_document" "execution_secrets" {
  statement {
    sid       = "ReadOwnSecrets"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = var.secret_arns
  }

  statement {
    sid    = "DecryptSecrets"
    effect = "Allow"
    # KMS decrypt cannot be scoped to a secret, so it is scoped to the key and then
    # conditioned on the calling service — which is what stops this role decrypting
    # anything else the key protects.
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["secretsmanager.${data.aws_region.current.name}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "execution_secrets" {
  name   = "secrets"
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.execution_secrets.json
}

resource "aws_iam_role" "task" {
  name = "${var.name_prefix}-ecs-task"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Condition = {
        StringEquals = { "aws:SourceAccount" = var.account_id }
      }
    }]
  })

  tags = local.tags
}

# What the application may actually do: object operations on its own buckets, and
# nothing else. No secretsmanager, no ecr, no iam.
data "aws_iam_policy_document" "task" {
  statement {
    sid    = "ObjectAccess"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      # Needed by the export worker's "verify the prefix is empty" step after
      # deletion, and by the media reaper.
      "s3:ListBucket",
      # The media pipeline copies an original into a derivative key rather than
      # re-uploading it.
      "s3:CopyObject",
    ]
    resources = concat(var.bucket_arns, [for arn in var.bucket_arns : "${arn}/*"])
  }

  statement {
    sid    = "EncryptObjects"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:GenerateDataKey",
    ]
    resources = [var.kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["s3.${data.aws_region.current.name}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "task" {
  name   = "object-access"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task.json
}

##############################################################################
# Load balancer
##############################################################################

resource "aws_lb" "main" {
  name               = "${var.name_prefix}-alb"
  load_balancer_type = "application"
  internal           = false
  subnets            = var.public_subnet_ids
  security_groups    = [var.alb_security_group_id]

  # Refuse a delete API call. An ALB deletion means an outage plus a DNS change, and
  # it is trivially easy to target the wrong one.
  enable_deletion_protection = var.deletion_protection

  # Drops malformed requests rather than normalising them. The attack this prevents
  # is request smuggling: two different components disagreeing about where one
  # request ends, so a header the ALB ignored becomes a second request to the
  # application.
  drop_invalid_header_fields = true

  # Longer than the default 60s because a WebSocket connection is idle by nature
  # between messages, and 60 seconds would tear one down constantly. The realtime
  # gateway sends a heartbeat well inside this.
  idle_timeout = 300

  enable_http2 = true

  access_logs {
    bucket  = var.alb_log_bucket
    prefix  = "alb/${var.name_prefix}"
    enabled = true
  }

  tags = merge(local.tags, { Name = "${var.name_prefix}-alb" })
}

resource "aws_lb_target_group" "api" {
  name        = "${var.name_prefix}-api"
  port        = 8080
  protocol    = "HTTP"
  vpc_id      = var.vpc_id
  target_type = "ip" # Fargate awsvpc mode gives each task its own ENI.

  health_check {
    path = "/actuator/health/readiness"
    # Readiness, not liveness, and not /actuator/health. Plain /health reports UP
    # while Flyway is still applying migrations, so the ALB would route to a task
    # that cannot serve a query yet. Readiness is false until the context is fully
    # up.
    matcher             = "200"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }

  # Time to finish in-flight requests before the target is closed. Must exceed the
  # slowest ordinary request; a media signing call plus a database round trip is
  # comfortably inside 30 seconds.
  deregistration_delay = 30

  tags = local.tags
}

resource "aws_lb_target_group" "realtime" {
  name        = "${var.name_prefix}-realtime"
  port        = 8081
  protocol    = "HTTP"
  vpc_id      = var.vpc_id
  target_type = "ip"

  health_check {
    path                = "/actuator/health/readiness"
    matcher             = "200"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }

  # A WebSocket is a long-lived connection to one task, so a graceful deployment has
  # to let those connections finish rather than cutting them. Five minutes; clients
  # reconnect with backoff, so this bounds the disruption rather than eliminating it.
  deregistration_delay = 300

  stickiness {
    # Not for correctness — the gateway keeps no per-connection state that another
    # task could not serve, because subscriptions live in Redis. It is for the
    # handshake: a client that reconnects to the same task reuses a warm path, and
    # without stickiness a reconnect storm spreads across every task at once.
    type            = "lb_cookie"
    cookie_duration = 3600
    enabled         = true
  }

  tags = local.tags
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.main.arn
  port              = 443
  protocol          = "HTTPS"

  # TLS 1.2 minimum, forward secrecy only. TLS 1.0 and 1.1 are not offered at all.
  ssl_policy      = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn = var.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

# The realtime gateway is routed by path rather than by hostname, so it needs no
# second certificate and no second DNS record.
resource "aws_lb_listener_rule" "realtime" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 100

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.realtime.arn
  }

  condition {
    path_pattern {
      values = ["/ws", "/ws/*"]
    }
  }
}

resource "aws_lb_listener" "http_redirect" {
  load_balancer_arn = aws_lb.main.arn
  port              = 80
  protocol          = "HTTP"

  # Redirects and forwards nothing, so port 80 is not a plaintext exposure — but
  # somebody typing http:// still has to arrive somewhere rather than time out.
  default_action {
    type = "redirect"
    redirect {
      protocol    = "HTTPS"
      port        = "443"
      status_code = "HTTP_301"
    }
  }
}

##############################################################################
# WAF
#
# Regional, attached to the ALB. The CloudFront distribution needs a separate
# CLOUDFRONT-scope ACL in us-east-1 — a regional one is silently unattachable
# there, which is why the storage module takes an ARN rather than building one.
##############################################################################

resource "aws_wafv2_web_acl" "alb" {
  name        = "${var.name_prefix}-alb"
  description = "Baseline protection for the Nexora API."
  scope       = "REGIONAL"

  default_action {
    allow {}
  }

  # Rate limiting here is per-IP and coarse, and it is not a substitute for
  # platform.ratelimit — that one is per-account, per-endpoint and risk-aware, and it
  # is the control the product depends on. This exists to absorb volumetric floods
  # before they reach a task at all, which application-layer limiting cannot do
  # because it has already paid for the request by the time it decides.
  rule {
    name     = "volumetric-ip-rate-limit"
    priority = 1

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit              = var.waf_ip_rate_limit
        aggregate_key_type = "IP"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name_prefix}-ip-rate"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "aws-common-rules"
    priority = 2

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesCommonRuleSet"

        rule_action_override {
          # This rule caps the inspected body at 8 KB and blocks larger ones. A post
          # with alt text and mentions, or a moderation rationale, legitimately
          # exceeds that — so left enabled it blocks real content. Counted instead,
          # so the signal is kept without the false positives.
          name = "SizeRestrictions_BODY"
          action_to_use {
            count {}
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name_prefix}-common"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "aws-known-bad-inputs"
    priority = 3

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesKnownBadInputsRuleSet"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name_prefix}-bad-inputs"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name_prefix}-alb-waf"
    sampled_requests_enabled   = true
  }

  tags = local.tags
}

resource "aws_wafv2_web_acl_association" "alb" {
  resource_arn = aws_lb.main.arn
  web_acl_arn  = aws_wafv2_web_acl.alb.arn
}

##############################################################################
# ECS cluster and services
##############################################################################

resource "aws_ecs_cluster" "main" {
  name = var.name_prefix

  setting {
    name  = "containerInsights"
    value = "enabled"
  }

  tags = local.tags
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name = aws_ecs_cluster.main.name

  capacity_providers = ["FARGATE", "FARGATE_SPOT"]

  default_capacity_provider_strategy {
    capacity_provider = "FARGATE"
    weight            = 1
    base              = var.baseline_on_demand_tasks
  }
}

# Task definitions and services are generated from one map, because the three
# deployables differ only in image, port, sizing and whether a load balancer is
# attached. Three hand-written copies is three places to forget a security setting.
locals {
  services = {
    api = {
      port             = 8080
      cpu              = var.api_cpu
      memory           = var.api_memory
      desired_count    = var.api_desired_count
      target_group_arn = aws_lb_target_group.api.arn
      writable_paths   = ["/tmp", "/var/export"]
    }
    realtime = {
      port             = 8081
      cpu              = var.realtime_cpu
      memory           = var.realtime_memory
      desired_count    = var.realtime_desired_count
      target_group_arn = aws_lb_target_group.realtime.arn
      writable_paths   = ["/tmp"]
    }
    workers = {
      port             = 8090
      cpu              = var.workers_cpu
      memory           = var.workers_memory
      desired_count    = var.workers_desired_count
      target_group_arn = null
      writable_paths   = ["/tmp", "/var/export"]
    }
  }
}

resource "aws_ecs_task_definition" "service" {
  for_each = local.services

  family                   = "${var.name_prefix}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.value.cpu
  memory                   = each.value.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    # ARM64, matching the Graviton choice in the data module. The images are built
    # multi-arch; if a build ever produces amd64 only, the task fails to start with
    # an exec-format error that names neither the architecture nor the image.
    cpu_architecture = "ARM64"
  }

  # One writable volume per path the container needs. Everything else is read-only,
  # enforced below.
  dynamic "volume" {
    for_each = each.value.writable_paths
    content {
      name = replace(trimprefix(volume.value, "/"), "/", "-")
    }
  }

  container_definitions = jsonencode([{
    name      = each.key
    image     = "${var.image_repository}/${each.key}:${var.image_tag}"
    essential = true

    portMappings = [{
      containerPort = each.value.port
      protocol      = "tcp"
    }]

    # The control the Dockerfiles document and cannot enforce themselves.
    readonlyRootFilesystem = true
    user                   = "65532:65532"

    linuxParameters = {
      # No new privileges, and every capability dropped. A JVM serving HTTP needs
      # none of them, so this costs nothing and removes most of what a container
      # escape would use.
      capabilities = {
        drop = ["ALL"]
      }
      initProcessEnabled = true
    }

    mountPoints = [
      for path in each.value.writable_paths : {
        sourceVolume  = replace(trimprefix(path, "/"), "/", "-")
        containerPath = path
        readOnly      = false
      }
    ]

    environment = [
      { name = "SPRING_PROFILES_ACTIVE", value = var.spring_profile },
      { name = "NEXORA_ENV", value = upper(var.spring_profile) },
      { name = "SPRING_APPLICATION_NAME", value = each.key },
      { name = "NEXORA_S3_BUCKET_UPLOADS", value = var.uploads_bucket },
      { name = "NEXORA_S3_BUCKET_MEDIA", value = var.media_bucket },
      { name = "NEXORA_S3_BUCKET_EXPORTS", value = var.exports_bucket },
      { name = "NEXORA_MEDIA_CDN_BASE_URL", value = "https://${var.media_cdn_domain_name}" },
      { name = "NEXORA_STORAGE_PROVIDER", value = "s3" },
      { name = "AWS_REGION", value = data.aws_region.current.name },
      { name = "OTEL_EXPORTER_OTLP_ENDPOINT", value = var.otlp_endpoint },
      { name = "OTEL_SERVICE_NAME", value = "nexora-${each.key}" },

      # Only the workers process runs the scheduled jobs. Running them in api too
      # would double every fan-out and every media pass.
      { name = "NEXORA_OUTBOX_DRAIN_ENABLED", value = each.key == "workers" ? "true" : "false" },
      { name = "NEXORA_MEDIA_PROCESSING_ENABLED", value = each.key == "workers" ? "true" : "false" },
    ]

    # Injected by the agent from Secrets Manager, so no secret is ever an
    # environment variable in a task definition — a task definition is readable by
    # anybody with ecs:DescribeTaskDefinition.
    secrets = [
      { name = "SPRING_DATASOURCE_URL", valueFrom = "${var.database_secret_arn}:jdbc_url::" },
      { name = "SPRING_DATASOURCE_USERNAME", valueFrom = "${var.database_secret_arn}:username::" },
      { name = "SPRING_DATASOURCE_PASSWORD", valueFrom = "${var.database_secret_arn}:password::" },
      { name = "REDIS_HOST", valueFrom = "${var.cache_secret_arn}:host::" },
      { name = "REDIS_PORT", valueFrom = "${var.cache_secret_arn}:port::" },
      { name = "REDIS_PASSWORD", valueFrom = "${var.cache_secret_arn}:auth_token::" },
      { name = "NEXORA_JWT_SECRET", valueFrom = "${var.application_secret_arn}:jwt_secret::" },
      { name = "NEXORA_CURSOR_SIGNING_KEY", valueFrom = "${var.application_secret_arn}:cursor_signing_key::" },
      { name = "NEXORA_DATA_ENCRYPTION_KEY", valueFrom = "${var.application_secret_arn}:data_encryption_key::" },
      { name = "NEXORA_CONTACT_LOOKUP_PEPPER", valueFrom = "${var.application_secret_arn}:contact_lookup_pepper::" },
      { name = "NEXORA_PSEUDONYMISATION_KEY", valueFrom = "${var.application_secret_arn}:pseudonymisation_key::" },
      { name = "NEXORA_ANALYTICS_SALT", valueFrom = "${var.application_secret_arn}:analytics_salt::" },
    ]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.services[each.key].name
        "awslogs-region"        = data.aws_region.current.name
        "awslogs-stream-prefix" = each.key
        # The application already emits JSON, so this stops CloudWatch treating the
        # whole line as an opaque message and makes the fields queryable.
        "mode" = "non-blocking"
        # A blocking log driver applies backpressure to the application when
        # CloudWatch is slow, so a logging problem becomes a latency problem. This
        # buffers and drops instead, which is the correct trade for logs.
        "max-buffer-size" = "4m"
      }
    }
  }])

  tags = local.tags
}

resource "aws_ecs_service" "service" {
  for_each = local.services

  name            = each.key
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.service[each.key].arn
  desired_count   = each.value.desired_count
  launch_type     = null # Uses the cluster capacity provider strategy.

  # Rolling deployment with a circuit breaker. Without the breaker, a task that
  # crashes on startup is retried indefinitely and the deployment neither completes
  # nor fails — it just sits there while the old tasks drain.
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  deployment_maximum_percent         = 200
  deployment_minimum_healthy_percent = 100

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [var.tasks_security_group_id]
    assign_public_ip = false
  }

  dynamic "load_balancer" {
    for_each = each.value.target_group_arn == null ? [] : [each.value.target_group_arn]
    content {
      target_group_arn = load_balancer.value
      container_name   = each.key
      container_port   = each.value.port
    }
  }

  # Gives a task time to boot before its first health check counts against it.
  # Flyway applies migrations at startup, so a cold start on a fresh database is
  # legitimately slow — without this the circuit breaker rolls back a deployment
  # that would have succeeded.
  health_check_grace_period_seconds = each.value.target_group_arn == null ? null : 120

  enable_execute_command = var.enable_execute_command

  propagate_tags = "SERVICE"
  tags           = local.tags

  lifecycle {
    ignore_changes = [
      # The deploy pipeline updates the image tag, and the autoscaler moves the
      # count. Terraform must not revert either on the next unrelated apply.
      task_definition,
      desired_count,
    ]
  }

  depends_on = [aws_lb_listener.https]
}

##############################################################################
# Autoscaling
#
# Request count per target, not CPU. A JVM serving mostly IO-bound requests does
# not become CPU-bound before it becomes slow — it becomes latency-bound waiting on
# the database and Redis — so CPU is a lagging indicator here and scaling on it adds
# capacity after users have already noticed.
#
# Workers are not autoscaled on requests because they serve none. Queue depth is the
# right signal and it needs a custom CloudWatch metric that the outbox drain does not
# yet publish, so their count is fixed. TODO(infra) once the metric exists.
##############################################################################

resource "aws_appautoscaling_target" "service" {
  for_each = { for k, v in local.services : k => v if v.target_group_arn != null }

  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.main.name}/${aws_ecs_service.service[each.key].name}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = each.value.desired_count
  max_capacity       = each.value.desired_count * var.max_scale_factor
}

resource "aws_appautoscaling_policy" "requests" {
  for_each = aws_appautoscaling_target.service

  name               = "${var.name_prefix}-${each.key}-requests"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = each.value.service_namespace
  resource_id        = each.value.resource_id
  scalable_dimension = each.value.scalable_dimension

  target_tracking_scaling_policy_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ALBRequestCountPerTarget"
      resource_label = join("/", [
        # The ALB portion of the ARN with the leading "loadbalancer/" stripped, then
        # the target group's. This exact format is required and is not documented
        # anywhere obvious; getting it wrong produces a policy that silently never
        # scales.
        join("/", slice(split("/", aws_lb.main.arn), 1, 4)),
        join("/", slice(split("/", each.key == "api" ? aws_lb_target_group.api.arn : aws_lb_target_group.realtime.arn), 1, 3)),
      ])
    }

    target_value = var.requests_per_target

    # Out fast, in slow. Scaling in aggressively during a lull is how a service
    # removes the capacity it needs two minutes later, and the cost of holding a
    # task for ten extra minutes is trivial next to a latency spike.
    scale_out_cooldown = 60
    scale_in_cooldown  = 600
  }
}
