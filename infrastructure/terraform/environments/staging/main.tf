##############################################################################
# Nexora — staging.
#
# Separate directory rather than a Terraform workspace. Workspaces share one
# backend and one variable file, so an apply in the wrong workspace is one
# mistyped word from changing production and the only guard is a habit. Separate
# directories mean separate state, separate backend configuration and separate
# credentials, so the same mistake needs a `cd`.
#
# What differs from production, and only these:
#   * one NAT gateway instead of two
#   * no RDS Multi-AZ standby
#   * seven days of backups instead of thirty
#   * smaller instances and fewer tasks
#   * fifteen release images kept per ECR repository instead of thirty
#   * ECS Exec permitted (it still cannot work — the images are distroless — but
#     the intent differs and is recorded)
#
# Everything security-bearing is identical on purpose. Staging that is more
# permissive than production is staging that cannot find an authorization bug.
##############################################################################

terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # S3 with native locking, not DynamoDB. S3 has supported conditional writes since
  # 2024, so the DynamoDB table every older guide provisions is now one more
  # resource to create, pay for, and forget to restore during a recovery drill.
  #
  # The bucket and its KMS key are NOT managed by this configuration. State that
  # describes its own backend cannot be recovered when the backend is what broke —
  # they are created once by hand, per docs/operations/DISASTER_RECOVERY.md.
  backend "s3" {
    bucket       = "nexora-tfstate-staging"
    key          = "staging/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = local.tags
  }
}

# CloudFront's WAF ACL and its ACM certificate must live in us-east-1 regardless of
# where everything else runs. A regional ACL is silently unattachable to a
# distribution and the error names neither the scope nor the region.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = local.tags
  }
}

# Where AWS Backup copies each daily recovery point. A different region from
# var.region, or the copy protects against nothing the primary does not.
provider "aws" {
  alias  = "dr"
  region = var.dr_region

  default_tags {
    tags = local.tags
  }
}

# The audit archive's account (modules/audit_archive). A SEPARATE AWS account,
# reached by assuming a role in it: no account id is written in this repository.
# With audit_archive_role_arn unset the alias resolves to this account, and the
# module's precondition refuses that unless audit_archive_allow_same_account is
# set — so enabling the archive without the second account fails at plan time.
provider "aws" {
  alias  = "audit_archive"
  region = coalesce(var.audit_archive_region, var.region)

  dynamic "assume_role" {
    for_each = var.audit_archive_role_arn == null ? [] : [var.audit_archive_role_arn]
    content {
      role_arn     = assume_role.value
      session_name = "nexora-${var.audit_archive_session_suffix}-audit-archive"
    }
  }

  default_tags {
    tags = local.tags
  }
}

data "aws_caller_identity" "current" {}

locals {
  environment = "staging"
  name_prefix = "nexora-staging"

  tags = {
    Project     = "nexora"
    Environment = "staging"
    ManagedBy   = "terraform"
    Repository  = "nexora"
  }
}

##############################################################################
# KMS
#
# One customer-managed key for the environment, used by RDS, ElastiCache, S3,
# Secrets Manager and the log groups.
#
# One key rather than one per service: the blast radius of the key is the whole
# environment either way (anything that can read the database can read the data),
# and five keys means five rotation schedules, five policies and five chances to
# get a policy wrong. Cross-environment separation is what matters, and that comes
# from this being per-environment.
##############################################################################

resource "aws_kms_key" "main" {
  description             = "Nexora ${local.environment} — data at rest and secrets."
  enable_key_rotation     = true
  deletion_window_in_days = 30

  # The key policy has to grant the account root, or the key becomes unmanageable:
  # KMS does not fall back to IAM for key policies, so a key whose policy grants
  # nobody is a key nobody — including an administrator — can use or delete.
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
        Sid    = "AllowServiceUse"
        Effect = "Allow"
        Principal = {
          Service = [
            "logs.${var.region}.amazonaws.com",
            "rds.amazonaws.com",
            "elasticache.amazonaws.com",
            "s3.amazonaws.com",
            "secretsmanager.amazonaws.com",
          ]
        }
        Action = [
          "kms:Encrypt",
          "kms:Decrypt",
          "kms:ReEncrypt*",
          "kms:GenerateDataKey*",
          "kms:CreateGrant",
          "kms:DescribeKey",
        ]
        Resource = "*"
        Condition = {
          StringEquals = {
            "kms:CallerAccount" = data.aws_caller_identity.current.account_id
          }
        }
      },
    ]
  })

  tags = local.tags
}

resource "aws_kms_alias" "main" {
  name          = "alias/${local.name_prefix}"
  target_key_id = aws_kms_key.main.key_id
}

##############################################################################
# Log buckets
#
# ALB and CloudFront access logs. A separate bucket from media so that log
# retention is not coupled to content retention, and so a policy granting the log
# delivery service write access does not touch the bucket holding user media.
##############################################################################

resource "aws_s3_bucket" "logs" {
  bucket = "${local.name_prefix}-logs"
  tags   = local.tags
}

resource "aws_s3_bucket_public_access_block" "logs" {
  bucket                  = aws_s3_bucket.logs.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "logs" {
  bucket = aws_s3_bucket.logs.id
  rule {
    # CloudFront log delivery requires ACLs, which is the one place
    # BucketOwnerEnforced cannot be used. ObjectWriter is the narrowest setting that
    # still allows it.
    object_ownership = "ObjectWriter"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "logs" {
  bucket = aws_s3_bucket.logs.id
  rule {
    apply_server_side_encryption_by_default {
      # SSE-S3 and not KMS, deliberately. ALB log delivery does not support a
      # customer-managed key, and configuring one makes log delivery fail silently —
      # the bucket stays empty and nothing reports why.
      sse_algorithm = "AES256"
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "logs" {
  bucket = aws_s3_bucket.logs.id

  rule {
    id     = "expire"
    status = "Enabled"
    filter {}
    expiration {
      days = 90
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

# ALB access logs are delivered by a regional service principal, and the account id
# differs per region. Looked up rather than hardcoded.
data "aws_elb_service_account" "current" {}

data "aws_iam_policy_document" "logs" {
  statement {
    sid    = "AllowALBLogDelivery"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = [data.aws_elb_service_account.current.arn]
    }
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.logs.arn}/alb/*"]
  }

  statement {
    sid    = "AllowCloudFrontLogDelivery"
    effect = "Allow"
    principals {
      type        = "Service"
      identifiers = ["delivery.logs.amazonaws.com"]
    }
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.logs.arn}/cloudfront/*"]
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_s3_bucket_policy" "logs" {
  bucket = aws_s3_bucket.logs.id
  policy = data.aws_iam_policy_document.logs.json
}

resource "aws_cloudwatch_log_group" "cache_slow" {
  name              = "/nexora/${local.environment}/redis-slow"
  retention_in_days = 30
  kms_key_id        = aws_kms_key.main.arn
  tags              = local.tags
}

##############################################################################
# Application secrets
#
# Generated here, never passed in as variables. A secret in a variable is a secret
# in the plan output and in whatever CI log printed it.
#
# All five are required by StartupSafetyValidator in a production-like profile, so
# a missing one is a boot failure rather than a runtime surprise.
##############################################################################

resource "random_password" "jwt_secret" {
  length  = 64
  special = false
}

# 32 bytes, base64, per the documentation in .env.example for each of these.
resource "random_bytes" "cursor_signing_key" {
  length = 32
}

resource "random_bytes" "data_encryption_key" {
  length = 32
}

resource "random_bytes" "contact_lookup_pepper" {
  length = 32
}

resource "random_bytes" "pseudonymisation_key" {
  length = 32
}

# Derives analytics_event.actor_key. The analytics schema has no user_id column at
# all, so actor_key is the only thing linking an event to an account — which is what
# makes aggregate-only analyst access enforceable. Rotating it does not invalidate a
# cache; it orphans every historical event from its account, breaking retention
# deletion and splitting every cohort that spans the rotation.
resource "random_bytes" "analytics_salt" {
  length = 32
}

# Web tier. edge_bff_shared_secret is read by the api AND by all three web apps —
# it is how the API knows an asserted client address came from our own BFF
# (.env.example, "Web BFF → API trust"). Unlike the keys above it is safe to rotate
# at any time, provided the api and the web tier are redeployed together.
resource "random_bytes" "edge_bff_shared_secret" {
  length = 48
}

resource "random_bytes" "web_session_secret" {
  length = 32
}

resource "random_bytes" "admin_session_secret" {
  length = 32
}

resource "aws_secretsmanager_secret" "application" {
  name                    = "${local.name_prefix}/application"
  description             = "Nexora application secrets for ${local.environment}."
  kms_key_id              = aws_kms_key.main.arn
  recovery_window_in_days = 0
  tags                    = local.tags
}

resource "aws_secretsmanager_secret_version" "application" {
  secret_id = aws_secretsmanager_secret.application.id
  secret_string = jsonencode({
    jwt_secret            = random_password.jwt_secret.result
    cursor_signing_key    = random_bytes.cursor_signing_key.base64
    data_encryption_key   = random_bytes.data_encryption_key.base64
    contact_lookup_pepper = random_bytes.contact_lookup_pepper.base64
    pseudonymisation_key  = random_bytes.pseudonymisation_key.base64
    analytics_salt        = random_bytes.analytics_salt.base64

    edge_bff_shared_secret = random_bytes.edge_bff_shared_secret.base64
    web_session_secret     = random_bytes.web_session_secret.base64
    admin_session_secret   = random_bytes.admin_session_secret.base64
  })

  lifecycle {
    # Rotating data_encryption_key locks every enrolled user out of their second
    # factor: it seals TOTP seeds with AES-256-GCM and there is no re-encryption
    # path (TODO.md records this as an open item). Until that path exists, a
    # regenerated key is an outage, so the value is ignored after creation and
    # rotation is a deliberate, documented operation.
    ignore_changes = [secret_string]
  }
}

##############################################################################
# Modules
##############################################################################

module "network" {
  source = "../../modules/network"

  name_prefix     = local.name_prefix
  account_id      = data.aws_caller_identity.current.account_id
  vpc_cidr        = var.vpc_cidr
  log_kms_key_arn = aws_kms_key.main.arn

  # Staging accepts a single point of failure for egress. Production must not.
  single_nat_gateway = true

  tags = local.tags
}

module "data" {
  source = "../../modules/data"

  name_prefix                = local.name_prefix
  isolated_subnet_ids        = module.network.isolated_subnet_ids
  database_security_group_id = module.network.database_security_group_id
  cache_security_group_id    = module.network.cache_security_group_id
  kms_key_arn                = aws_kms_key.main.arn
  cache_log_group_name       = aws_cloudwatch_log_group.cache_slow.name

  instance_class        = "db.t4g.medium"
  allocated_storage     = 50
  max_allocated_storage = 200
  multi_az              = false
  backup_retention_days = 7

  cache_node_type     = "cache.t4g.small"
  cache_replica_count = 1

  # Still true in staging. A staging database holds a week of test data somebody is
  # part-way through using, and `terraform destroy` in the wrong directory is the
  # exact accident this prevents.
  deletion_protection = true

  tags = local.tags
}

module "storage" {
  source = "../../modules/storage"

  name_prefix = local.name_prefix
  kms_key_arn = aws_kms_key.main.arn

  allowed_upload_origins            = var.allowed_upload_origins
  cloudfront_log_bucket_domain_name = aws_s3_bucket.logs.bucket_domain_name
  cloudfront_price_class            = "PriceClass_100"

  # media.<domain> with the us-east-1 certificate, and the CLOUDFRONT-scope ACL —
  # both from the edge module, which builds them with the aws.us_east_1 provider.
  media_domain_name     = module.edge.hostnames.media
  media_certificate_arn = module.edge.media_certificate_arn
  web_acl_arn           = module.edge.cloudfront_web_acl_arn

  tags = local.tags
}

module "registry" {
  source = "../../modules/registry"

  namespace   = local.name_prefix
  kms_key_arn = aws_kms_key.main.arn

  # Fewer than production: staging deploys on every merge, so thirty releases is
  # a few days, and nothing rolls staging back further than that.
  keep_releases = 15

  tags = local.tags
}

module "edge" {
  source = "../../modules/edge"

  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  name_prefix        = local.name_prefix
  domain_name        = var.domain_name
  create_hosted_zone = var.create_hosted_zone
  hosted_zone_id     = var.hosted_zone_id

  alb_dns_name                   = module.compute.alb_dns_name
  alb_zone_id                    = module.compute.alb_zone_id
  media_distribution_domain_name = module.storage.media_cdn_distribution_domain_name
  media_distribution_zone_id     = module.storage.media_cdn_hosted_zone_id

  tags = local.tags
}

module "compute" {
  source = "../../modules/compute"

  name_prefix = local.name_prefix
  account_id  = data.aws_caller_identity.current.account_id

  vpc_id                      = module.network.vpc_id
  public_subnet_ids           = module.network.public_subnet_ids
  private_subnet_ids          = module.network.private_subnet_ids
  alb_security_group_id       = module.network.alb_security_group_id
  tasks_security_group_id     = module.network.tasks_security_group_id
  web_tasks_security_group_id = module.network.web_tasks_security_group_id

  image_repository = module.registry.image_repository
  image_tag        = var.image_tag

  domain_name         = var.domain_name
  certificate_arn     = module.edge.alb_certificate_arn
  admin_allowed_cidrs = var.admin_allowed_cidrs

  database_secret_arn = module.data.database_secret_arn
  # The non-owner application login, once the role exists in the database
  # (docs/operations/DATABASE_ACCESS.md §2.3). Until then the master serves both.
  database_app_secret_arn = var.use_dedicated_database_role ? module.data.database_app_secret_arn : null
  # One-off Flyway task per deploy; the services then hold no owner credential (DATABASE_ACCESS.md §2.5).
  migrate_task_enabled   = var.migrate_task_enabled
  cache_secret_arn       = module.data.cache_secret_arn
  application_secret_arn = aws_secretsmanager_secret.application.arn
  secret_arns            = concat(module.data.secret_arns, [aws_secretsmanager_secret.application.arn])

  bucket_arns           = module.storage.bucket_arns
  uploads_bucket        = module.storage.uploads_bucket
  media_bucket          = module.storage.media_bucket
  exports_bucket        = module.storage.exports_bucket
  media_cdn_domain_name = module.storage.media_cdn_domain_name

  kms_key_arn     = aws_kms_key.main.arn
  log_kms_key_arn = aws_kms_key.main.arn
  alb_log_bucket  = aws_s3_bucket.logs.id
  otlp_endpoint   = var.otlp_endpoint

  # The off-account audit archive, when enabled (null leaves it off).
  audit_archive = var.audit_archive_enabled ? {
    bucket                 = module.audit_archive[0].bucket
    bucket_arn             = module.audit_archive[0].bucket_arn
    region                 = module.audit_archive[0].region
    kms_key_arn            = module.audit_archive[0].kms_key_arn
    prefix                 = module.audit_archive[0].prefix
    verify_against_archive = var.audit_archive_app_can_read
  } : null
  spring_profile = "staging"

  api_cpu                = 512
  api_memory             = 1024
  api_desired_count      = 2
  realtime_cpu           = 512
  realtime_memory        = 1024
  realtime_desired_count = 2
  workers_cpu            = 512
  workers_memory         = 2048
  workers_desired_count  = 1

  web_sizing = {
    web              = { cpu = 256, memory = 512, desired_count = 2 }
    admin            = { cpu = 256, memory = 512, desired_count = 2 }
    "creator-studio" = { cpu = 256, memory = 512, desired_count = 2 }
  }

  log_retention_days  = 14
  deletion_protection = false

  # Permitted here and refused in production. It cannot actually work — the images
  # are distroless and have no shell — so this records intent rather than granting
  # a capability. The web tier refuses it in both environments.
  enable_execute_command = true

  tags = local.tags
}

module "backup" {
  source = "../../modules/backup"

  providers = {
    aws    = aws
    aws.dr = aws.dr
  }

  name_prefix    = local.name_prefix
  kms_key_arn    = aws_kms_key.main.arn
  retention_days = 35

  vault_lock           = var.backup_vault_lock
  rds_instance_arn     = module.data.database_arn
  rds_pitr_replication = var.rds_pitr_replication

  resource_arns = [
    module.data.database_arn,
    module.storage.media_bucket_arn,
    module.storage.exports_bucket_arn,
  ]

  tags = local.tags
}

module "alarms" {
  source = "../../modules/alarms"

  name_prefix           = local.name_prefix
  alarm_email_addresses = var.alarm_email_addresses

  alb_arn_suffix = module.compute.alb_arn_suffix
  latency_target_groups = {
    for k, v in module.compute.target_group_arn_suffixes : k => v if k != "realtime"
  }

  rds_instance_identifier = module.data.database_identifier
  # ~80% of max_connections on db.t4g.medium, which RDS derives from instance
  # memory (DBInstanceClassMemory / 9531392, about 400 here).
  rds_max_connections = 320

  cache_replication_group_id = module.data.cache_replication_group_id
  cache_node_count           = module.data.cache_node_count

  # DISASTER_RECOVERY.md §6: failed backup/copy jobs, and no successful RDS or
  # S3 backup in 26 hours.
  backup_monitoring = {
    vault_name      = module.backup.primary_vault_name
    copy_vault_name = module.backup.dr_vault_name
    resource_types  = ["RDS", "S3"]
  }

  ecs_cluster_name  = module.compute.cluster_name
  ecs_service_names = module.compute.service_names

  tags = local.tags
}

##############################################################################
# Audit archive (off-account, Object Lock) — modules/audit_archive
##############################################################################

module "audit_archive" {
  source = "../../modules/audit_archive"
  count  = var.audit_archive_enabled ? 1 : 0

  providers = {
    aws         = aws
    aws.archive = aws.audit_archive
  }

  name_prefix        = local.name_prefix
  bucket_name        = var.audit_archive_bucket_name
  writer_role_arns   = [module.compute.task_role_arn]
  reader_role_arns   = concat(var.audit_archive_reader_role_arns, var.audit_archive_app_can_read ? [module.compute.task_role_arn] : [])
  retention_days     = var.audit_archive_retention_days
  allow_same_account = var.audit_archive_allow_same_account

  tags = local.tags
}
