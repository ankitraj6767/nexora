##############################################################################
# Compute — ALB, ECS Fargate cluster, six services, IAM, WAF, service discovery.
#
# ECS Fargate and not EKS. adr/0001 keeps the system a modular monolith and brief
# §98 says not to run Kubernetes without a need; Fargate removes node management
# entirely, which for a team at Phase 1 is the difference between operating a
# product and operating a cluster. The Kubernetes manifests in
# infrastructure/kubernetes exist for Phase 4 and are validated in CI without being
# deployed.
#
# Six services, two families:
#
#   JVM (Dockerfile.api/.realtime/.workers), security group `tasks`
#     api             ALB default action (api.<domain>), autoscaled on requests
#     realtime        ALB path rule /ws, separate target group, sticky
#     workers         no load balancer at all
#
#   Next.js (Dockerfile.next), security group `web_tasks`
#     web             ALB host rule <domain>, www.<domain>
#     creator-studio  ALB host rule studio.<domain>
#     admin           ALB host rule admin.<domain>, source-IP allow-list in WAF
#
# The web tier's server side reaches the API over the VPC by a Cloud Map name
# (api.<name_prefix>.internal), never back out through the public ALB: that would
# put every server-rendered request through the WAF's per-IP rate limit as the
# NAT gateway's single address, and it would need internet egress the web tier
# deliberately does not have.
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

  # Private DNS namespace for in-VPC service-to-service calls. See the header.
  internal_domain = "${var.name_prefix}.internal"
}

##############################################################################
# Logs
##############################################################################

resource "aws_cloudwatch_log_group" "services" {
  for_each = toset(concat(["api", "realtime", "workers", "web", "admin", "creator-studio"],
  var.migrate_task_enabled ? ["migrate"] : []))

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

# The audit archive, in another account. Both sides must allow a cross-account
# write: the archive bucket policy trusts this role, and this identity policy lets
# the role use it. PutObject only, under the seal prefix — and GetObject only when
# the verifier's archive cross-check is on.
data "aws_iam_policy_document" "task_audit_archive" {
  count = var.audit_archive == null ? 0 : 1

  statement {
    sid       = "PutSeals"
    effect    = "Allow"
    actions   = concat(["s3:PutObject"], var.audit_archive.verify_against_archive ? ["s3:GetObject"] : [])
    resources = ["${var.audit_archive.bucket_arn}/${var.audit_archive.prefix}/*"]
  }

  statement {
    sid       = "EncryptSeals"
    effect    = "Allow"
    actions   = concat(["kms:GenerateDataKey"], var.audit_archive.verify_against_archive ? ["kms:Decrypt"] : [])
    resources = [var.audit_archive.kms_key_arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["s3.${var.audit_archive.region}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "task_audit_archive" {
  count = var.audit_archive == null ? 0 : 1

  name   = "audit-archive"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_audit_archive[0].json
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

# ---- Web tier target groups and host rules
#
# One target group per app, keyed by the ECS service name. `short` is only for the
# target group's own name, which AWS caps at 32 characters: "<prefix>-creator-studio"
# overflows it for any name_prefix longer than 16.
locals {
  web_apps = {
    web = {
      short    = "web"
      hosts    = [var.domain_name, "www.${var.domain_name}"]
      priority = 10
    }
    "creator-studio" = {
      short    = "studio"
      hosts    = ["studio.${var.domain_name}"]
      priority = 20
    }
    admin = {
      short    = "admin"
      hosts    = ["admin.${var.domain_name}"]
      priority = 30
    }
  }
}

resource "aws_lb_target_group" "web" {
  for_each = local.web_apps

  name        = "${var.name_prefix}-${each.value.short}"
  port        = 3000
  protocol    = "HTTP"
  vpc_id      = var.vpc_id
  target_type = "ip"

  health_check {
    # The same probe as infrastructure/docker/next-healthcheck.mjs, and for the same
    # reason: /favicon.ico is outside every app's middleware matcher and renders
    # nothing that calls the API. A readiness probe that went through the API would
    # take every web task out of the target group during an API incident, turning a
    # degraded site into no site. Any status below 500 — including the 404 of an app
    # without a favicon — means the Node server is answering.
    path                = "/favicon.ico"
    matcher             = "200-499"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }

  # Server-rendered pages are short requests; streaming responses finish well
  # inside this.
  deregistration_delay = 30

  tags = local.tags
}

# Host rules sit before the /ws path rule (priority 100), so the web hostnames serve
# only their app — /ws on <domain> reaches Next, not the gateway. The browser never
# talks to the gateway directly; apps/web relays it as server-sent events.
resource "aws_lb_listener_rule" "web" {
  for_each = local.web_apps

  listener_arn = aws_lb_listener.https.arn
  priority     = each.value.priority

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.web[each.key].arn
  }

  condition {
    host_header {
      values = each.value.hosts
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
  description = "Baseline protection for the Nexora ALB: API, web tier and staff console."
  scope       = "REGIONAL"

  default_action {
    allow {}
  }

  # The staff console answers only to the allow-list. Evaluated first, so a request
  # from anywhere else is refused before it costs a rate-limit slot or reaches Next.
  #
  # In the WAF rather than as an ALB rule condition because a listener rule allows
  # five condition values in total, and an office, a VPN and a break-glass address
  # already use most of them. STARTS_WITH rather than EXACTLY so "admin.<domain>:443"
  # cannot slip past on a technicality; the listener's host rule decides routing.
  #
  # An empty list blocks the console entirely — the safe default, and the state of
  # an environment nobody has decided about yet.
  rule {
    name     = "admin-source-ip-allow-list"
    priority = 0

    action {
      block {}
    }

    statement {
      and_statement {
        statement {
          byte_match_statement {
            search_string         = "admin.${var.domain_name}"
            positional_constraint = "STARTS_WITH"

            field_to_match {
              single_header {
                name = "host"
              }
            }

            text_transformation {
              priority = 0
              type     = "LOWERCASE"
            }
          }
        }

        statement {
          not_statement {
            statement {
              ip_set_reference_statement {
                arn = aws_wafv2_ip_set.admin.arn
              }
            }
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name_prefix}-admin-allow-list"
      sampled_requests_enabled   = true
    }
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

resource "aws_wafv2_ip_set" "admin" {
  name               = "${var.name_prefix}-admin-allow-list"
  description        = "Source addresses permitted to reach the staff console."
  scope              = "REGIONAL"
  ip_address_version = "IPV4"
  addresses          = var.admin_allowed_cidrs

  tags = local.tags
}

##############################################################################
# Service discovery
#
# A private DNS namespace inside the VPC, with api and realtime registered in it.
# Tasks register and deregister themselves as ECS starts and stops them, so the
# name always resolves to healthy task addresses and never to the ALB.
##############################################################################

resource "aws_service_discovery_private_dns_namespace" "internal" {
  name        = local.internal_domain
  description = "In-VPC names for Nexora ${var.name_prefix} services."
  vpc         = var.vpc_id
  tags        = local.tags
}

resource "aws_service_discovery_service" "internal" {
  for_each = toset(["api", "realtime"])

  name = each.key

  dns_config {
    namespace_id = aws_service_discovery_private_dns_namespace.internal.id

    # Ten seconds: a replaced task's address must stop resolving quickly, and the
    # query volume at this TTL is negligible.
    dns_records {
      ttl  = 10
      type = "A"
    }

    routing_policy = "MULTIVALUE"
  }

  # ECS reports task health to Cloud Map, so an unhealthy task is withdrawn from
  # the name without Route53 health checks (which cannot reach private addresses).
  health_check_custom_config {}

  tags = local.tags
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

# Database logins (V1050, docs/operations/DATABASE_ACCESS.md §2).
#
# With database_app_secret_arn set, the pool connects as the non-owner application
# login and Flyway — which every JVM service runs at startup — connects as the master
# through NEXORA_DB_MIGRATION_*. Unset, both are the master, exactly as before.
#
# The master credential therefore still reaches the JVM tasks, as it did before this
# change. What changes is the credential every *query* runs under: an injected or
# buggy statement can no longer UPDATE or DELETE the audit log through the grant
# layer. Removing the master from the long-running tasks entirely needs Flyway moved
# to a one-off migrate task — recorded in DATABASE_ACCESS.md §2.5.
# The sealer runs in the workers process only (like every scheduled job); the api
# still needs the bucket settings so POST /admin/audit/verify can report the seal
# checks and, with verify_against_archive, read the archive.
locals {
  audit_archive_environment = {
    for name in keys(local.services) : name => var.audit_archive == null ? [] : [
      { name = "NEXORA_AUDIT_ARCHIVE_ENABLED", value = "true" },
      { name = "NEXORA_AUDIT_ARCHIVE_BUCKET", value = var.audit_archive.bucket },
      { name = "NEXORA_AUDIT_ARCHIVE_REGION", value = var.audit_archive.region },
      { name = "NEXORA_AUDIT_ARCHIVE_PREFIX", value = var.audit_archive.prefix },
      { name = "NEXORA_AUDIT_ARCHIVE_VERIFY_AGAINST_ARCHIVE", value = tostring(var.audit_archive.verify_against_archive) },
      # Sealing runs in the workers process only; the others verify.
      { name = "NEXORA_AUDIT_ARCHIVE_SEALER_ENABLED", value = name == "workers" ? "true" : "false" },
    ]
  }
}

locals {
  database_login_secret_arn = coalesce(var.database_app_secret_arn, var.database_secret_arn)
  database_migration_secrets = var.database_app_secret_arn == null ? [] : [
    { name = "NEXORA_DB_MIGRATION_USER", valueFrom = "${var.database_secret_arn}:username::" },
    { name = "NEXORA_DB_MIGRATION_PASSWORD", valueFrom = "${var.database_secret_arn}:password::" },
  ]
  # With the one-off migrate task (migrate_task_enabled), the long-running services
  # skip Flyway and receive NO owner credential: only the application login above.
  # The master reaches the migrate task alone (aws_ecs_task_definition.migrate).
  service_migration_secrets = var.migrate_task_enabled ? [] : local.database_migration_secrets
  service_flyway_environment = var.migrate_task_enabled ? [
    { name = "NEXORA_FLYWAY_ENABLED", value = "false" },
  ] : []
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

    environment = concat([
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
    ], local.audit_archive_environment[each.key], local.service_flyway_environment)

    # Injected by the agent from Secrets Manager, so no secret is ever an
    # environment variable in a task definition — a task definition is readable by
    # anybody with ecs:DescribeTaskDefinition.
    secrets = concat([
      { name = "SPRING_DATASOURCE_URL", valueFrom = "${var.database_secret_arn}:jdbc_url::" },
      # The application's login. The non-owner role when database_app_secret_arn is set,
      # otherwise the master (pre-V1050 behaviour; the API logs that the grant layer is off).
      { name = "SPRING_DATASOURCE_USERNAME", valueFrom = "${local.database_login_secret_arn}:username::" },
      { name = "SPRING_DATASOURCE_PASSWORD", valueFrom = "${local.database_login_secret_arn}:password::" },
      { name = "REDIS_HOST", valueFrom = "${var.cache_secret_arn}:host::" },
      { name = "REDIS_PORT", valueFrom = "${var.cache_secret_arn}:port::" },
      { name = "REDIS_PASSWORD", valueFrom = "${var.cache_secret_arn}:auth_token::" },
      { name = "NEXORA_JWT_SECRET", valueFrom = "${var.application_secret_arn}:jwt_secret::" },
      { name = "NEXORA_CURSOR_SIGNING_KEY", valueFrom = "${var.application_secret_arn}:cursor_signing_key::" },
      { name = "NEXORA_DATA_ENCRYPTION_KEY", valueFrom = "${var.application_secret_arn}:data_encryption_key::" },
      { name = "NEXORA_CONTACT_LOOKUP_PEPPER", valueFrom = "${var.application_secret_arn}:contact_lookup_pepper::" },
      { name = "NEXORA_PSEUDONYMISATION_KEY", valueFrom = "${var.application_secret_arn}:pseudonymisation_key::" },
      { name = "NEXORA_ANALYTICS_SALT", valueFrom = "${var.application_secret_arn}:analytics_salt::" },
      # The same value the web tier sends as X-Nexora-Edge-Secret. The API honours an
      # asserted client address only when they match (TrustedClientAddressFilter).
      { name = "NEXORA_EDGE_BFF_SHARED_SECRET", valueFrom = "${var.application_secret_arn}:edge_bff_shared_secret::" },
    ], local.service_migration_secrets)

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

  # api and realtime are reachable by name from the web tier; workers serve nothing.
  dynamic "service_registries" {
    for_each = contains(keys(aws_service_discovery_service.internal), each.key) ? [aws_service_discovery_service.internal[each.key].arn] : []
    content {
      registry_arn = service_registries.value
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
# Web tier — apps/web, apps/admin, apps/creator-studio
#
# Separate resources from the JVM services rather than three more entries in
# local.services: almost nothing is shared. Different security group, different
# port, different writable paths, a different environment, and no task role at
# all. Folding them into one map would mean every JVM-specific setting grows a
# conditional, which is how a security setting ends up applied to one family and
# silently skipped on the other.
##############################################################################

locals {
  web_services = {
    for name, app in local.web_apps : name => merge(app, {
      cpu           = var.web_sizing[name].cpu
      memory        = var.web_sizing[name].memory
      desired_count = var.web_sizing[name].desired_count
      # Next writes exactly two places at runtime (Dockerfile.next): /tmp, and the
      # app's own .next/cache for the fetch cache and optimised images.
      writable_paths = ["/tmp", "/app/apps/${name}/.next/cache"]
      # Per-app session secret, where the app declares one (.env.example).
      session_secret = {
        web              = { name = "NEXORA_WEB_SESSION_SECRET", key = "web_session_secret" }
        admin            = { name = "NEXORA_ADMIN_SESSION_SECRET", key = "admin_session_secret" }
        "creator-studio" = null
      }[name]
    })
  }
}

resource "aws_ecs_task_definition" "web" {
  for_each = local.web_services

  family                   = "${var.name_prefix}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.value.cpu
  memory                   = each.value.memory
  execution_role_arn       = aws_iam_role.execution.arn

  # No task_role_arn, deliberately. The Next.js server calls the API and nothing in
  # AWS, so it gets no credentials at all — the metadata endpoint has nothing to
  # hand an SSRF in server-rendered code.

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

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
      containerPort = 3000
      protocol      = "tcp"
    }]

    readonlyRootFilesystem = true
    user                   = "65532:65532"

    linuxParameters = {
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

    # The image's own HEALTHCHECK, restated because ECS ignores Dockerfile
    # HEALTHCHECK instructions. Exec form: the runtime is distroless and has no shell.
    healthCheck = {
      command     = ["CMD", "/nodejs/bin/node", "/healthcheck.mjs"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 20
    }

    environment = concat(
      [
        # Server-side only, read by Server Components and Server Actions (adr/0012).
        { name = "NEXORA_API_URL", value = "http://api.${local.internal_domain}:8080" },
        # The ALB appends exactly one X-Forwarded-For entry, so the client is the
        # rightmost one.
        { name = "NEXORA_CLIENT_IP_HOPS", value = "1" },
      ],
      each.key == "web" ? [
        { name = "NEXORA_WEB_ORIGIN", value = "https://${var.domain_name}" },
        { name = "NEXORA_REALTIME_URL", value = "ws://realtime.${local.internal_domain}:8081/ws" },
      ] : [],
    )

    secrets = concat(
      [
        { name = "NEXORA_EDGE_BFF_SHARED_SECRET", valueFrom = "${var.application_secret_arn}:edge_bff_shared_secret::" },
      ],
      each.value.session_secret == null ? [] : [
        { name = each.value.session_secret.name, valueFrom = "${var.application_secret_arn}:${each.value.session_secret.key}::" },
      ],
    )

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.services[each.key].name
        "awslogs-region"        = data.aws_region.current.name
        "awslogs-stream-prefix" = each.key
        "mode"                  = "non-blocking"
        "max-buffer-size"       = "4m"
      }
    }
  }])

  tags = local.tags
}

resource "aws_ecs_service" "web" {
  for_each = local.web_services

  name            = each.key
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.web[each.key].arn
  desired_count   = each.value.desired_count

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  deployment_maximum_percent         = 200
  deployment_minimum_healthy_percent = 100

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [var.web_tasks_security_group_id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.web[each.key].arn
    container_name   = each.key
    container_port   = 3000
  }

  # Next's standalone server is listening within a few seconds; no migrations run.
  health_check_grace_period_seconds = 30

  # Never, in either environment. The runtime has no shell, and without a task
  # role there are no credentials for the SSM agent to use.
  enable_execute_command = false

  propagate_tags = "SERVICE"
  tags           = local.tags

  lifecycle {
    ignore_changes = [
      task_definition,
      desired_count,
    ]
  }

  depends_on = [aws_lb_listener_rule.web]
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

locals {
  # Every service behind a target group, JVM and web alike, with the target group's
  # ARN suffix for the request-count metric.
  scaled_services = merge(
    {
      api = {
        desired_count = var.api_desired_count
        tg_arn_suffix = aws_lb_target_group.api.arn_suffix
      }
      realtime = {
        desired_count = var.realtime_desired_count
        tg_arn_suffix = aws_lb_target_group.realtime.arn_suffix
      }
    },
    {
      for k, v in local.web_services : k => {
        desired_count = v.desired_count
        tg_arn_suffix = aws_lb_target_group.web[k].arn_suffix
      }
    },
  )
}

resource "aws_appautoscaling_target" "service" {
  for_each = local.scaled_services

  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.main.name}/${each.key}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = each.value.desired_count
  max_capacity       = each.value.desired_count * var.max_scale_factor

  # The resource_id names the service rather than referencing it, so the ordering
  # has to be stated.
  depends_on = [aws_ecs_service.service, aws_ecs_service.web]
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
      # app/<alb-name>/<id>/targetgroup/<tg-name>/<id> — both resources' arn_suffix.
      # This exact format is required; getting it wrong produces a policy that
      # silently never scales. The previous hand-rolled split dropped the
      # "targetgroup/" segment, which is precisely that failure.
      resource_label = "${aws_lb.main.arn_suffix}/${local.scaled_services[each.key].tg_arn_suffix}"
    }

    target_value = var.requests_per_target

    # Out fast, in slow. Scaling in aggressively during a lull is how a service
    # removes the capacity it needs two minutes later, and the cost of holding a
    # task for ten extra minutes is trivial next to a latency spike.
    scale_out_cooldown = 60
    scale_in_cooldown  = 600
  }
}

##############################################################################
# One-off migrate task (docs/operations/DATABASE_ACCESS.md §2.5)
#
# The workers image run with --nexora.migrate-only: boots Flyway alone, applies
# the migrations baked into the image at /nexora/migrations, exits 0 or 1. The
# deploy workflow registers a revision with the release's workers image and runs
# it with `aws ecs run-task` BEFORE any service is updated; a non-zero exit stops
# the deploy with nothing touched. It is the only task definition that receives
# the schema owner's credential, and it holds it only while migrating.
#
# No task role: Flyway makes no AWS calls, so the process gets no AWS identity at
# all. No port, no service, no load balancer. The execution role (the agent's) is
# the shared one, which can already read the database secret for jdbc_url.
##############################################################################
resource "aws_ecs_task_definition" "migrate" {
  count = var.migrate_task_enabled ? 1 : 0

  family                   = "${var.name_prefix}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.migrate_cpu
  memory                   = var.migrate_memory
  execution_role_arn       = aws_iam_role.execution.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  volume {
    name = "tmp"
  }

  container_definitions = jsonencode([{
    name      = "migrate"
    image     = "${var.image_repository}/workers:${var.image_tag}"
    essential = true
    # Appended to the image's ENTRYPOINT (JarLauncher), so this is
    # `java ... JarLauncher --nexora.migrate-only`.
    command = ["--nexora.migrate-only"]

    readonlyRootFilesystem = true
    user                   = "65532:65532"
    linuxParameters = {
      capabilities       = { drop = ["ALL"] }
      initProcessEnabled = true
    }
    mountPoints = [{ sourceVolume = "tmp", containerPath = "/tmp", readOnly = false }]

    environment = [
      { name = "SPRING_PROFILES_ACTIVE", value = var.spring_profile },
      { name = "NEXORA_ENV", value = upper(var.spring_profile) },
      { name = "SPRING_APPLICATION_NAME", value = "migrate" },
      { name = "NEXORA_FLYWAY_LOCATIONS", value = "filesystem:/nexora/migrations" },
    ]
    # The owner login, always the master: this task exists to hold it so the
    # services do not have to.
    secrets = [
      { name = "SPRING_DATASOURCE_URL", valueFrom = "${var.database_secret_arn}:jdbc_url::" },
      { name = "NEXORA_DB_MIGRATION_USER", valueFrom = "${var.database_secret_arn}:username::" },
      { name = "NEXORA_DB_MIGRATION_PASSWORD", valueFrom = "${var.database_secret_arn}:password::" },
    ]

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.services["migrate"].name
        "awslogs-region"        = data.aws_region.current.name
        "awslogs-stream-prefix" = "migrate"
      }
    }
  }])

  tags = local.tags
}
