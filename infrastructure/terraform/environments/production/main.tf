##############################################################################
# Nexora — production.
#
# Deliberately a near-copy of environments/staging rather than a shared root module
# parameterised by environment. The duplication is the point: a shared root means a
# variable change intended for staging reaches production, and the review that
# would have caught it is a diff on a tfvars file rather than a diff on
# production's own configuration.
#
# What differs from staging, and only these:
#   * two NAT gateways, so an AZ loss does not remove all egress
#   * RDS Multi-AZ with a synchronous standby
#   * thirty days of backups instead of seven
#   * larger instances, more tasks, PriceClass_200 for the CDN
#   * ECS Exec refused
#   * ALB deletion protection on
#
# Everything security-bearing is identical. Where staging is more permissive it is
# noted in staging, not relaxed here.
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

  backend "s3" {
    bucket       = "nexora-tfstate-production"
    key          = "production/terraform.tfstate"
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

provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = local.tags
  }
}

data "aws_caller_identity" "current" {}

data "aws_elb_service_account" "current" {}

locals {
  environment = "production"
  name_prefix = "nexora-production"

  tags = {
    Project     = "nexora"
    Environment = "production"
    ManagedBy   = "terraform"
    Repository  = "nexora"
  }
}

##############################################################################
# KMS
##############################################################################

resource "aws_kms_key" "main" {
  description             = "Nexora ${local.environment} — data at rest and secrets."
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
    object_ownership = "ObjectWriter"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "logs" {
  bucket = aws_s3_bucket.logs.id
  rule {
    apply_server_side_encryption_by_default {
      # SSE-S3, not KMS: ALB log delivery does not support a customer-managed key and
      # fails silently when one is configured.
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
    # Longer than staging's 90 days. Access logs are what an incident investigation
    # reads, and they cannot be enabled retroactively for the period needed.
    expiration {
      days = 365
    }
    transition {
      days          = 30
      storage_class = "STANDARD_IA"
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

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
  retention_in_days = 90
  kms_key_id        = aws_kms_key.main.arn
  tags              = local.tags
}

##############################################################################
# Application secrets
##############################################################################

resource "random_password" "jwt_secret" {
  length  = 64
  special = false
}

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

# Derives analytics_event.actor_key. See the staging comment: the analytics schema
# holds no user_id, so this salt is the only link between an event and an account.
resource "random_bytes" "analytics_salt" {
  length = 32
}

resource "aws_secretsmanager_secret" "application" {
  name        = "${local.name_prefix}/application"
  description = "Nexora application secrets for ${local.environment}."
  kms_key_id  = aws_kms_key.main.arn

  # Thirty days, unlike staging's zero. In production a deleted secret is an
  # incident, and the recovery window is the thing that makes it survivable.
  recovery_window_in_days = 30

  tags = local.tags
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
  })

  lifecycle {
    # See staging for the full reason. In production the consequence is sharper:
    # regenerating data_encryption_key locks every enrolled user out of their second
    # factor, and contact_lookup_pepper is what makes hashed contact lookup work at
    # all — a new pepper makes every existing hash unmatchable, so nobody can be
    # found by email or phone again.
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

  # One NAT gateway per AZ. Staging accepts a single point of failure for egress;
  # production must not, because all outbound traffic includes the media pipeline's
  # writes and every notification delivery.
  single_nat_gateway = false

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

  instance_class        = "db.m7g.large"
  allocated_storage     = 200
  max_allocated_storage = 1000
  multi_az              = true
  backup_retention_days = 30

  cache_node_type     = "cache.m7g.large"
  cache_replica_count = 1

  deletion_protection = true

  tags = local.tags
}

module "storage" {
  source = "../../modules/storage"

  name_prefix = local.name_prefix
  kms_key_arn = aws_kms_key.main.arn

  allowed_upload_origins            = var.allowed_upload_origins
  cloudfront_log_bucket_domain_name = aws_s3_bucket.logs.bucket_domain_name

  # Covers India, which is the first market. PriceClass_100 excludes Asia entirely
  # and would put every Indian request across an ocean.
  cloudfront_price_class = "PriceClass_200"

  # TODO(infra): a CLOUDFRONT-scope WAF ACL in us-east-1, built with the
  # aws.us_east_1 provider alias declared above. Null until it exists — passing the
  # compute module's regional ACL would fail at apply.
  web_acl_arn = null

  tags = local.tags
}

module "compute" {
  source = "../../modules/compute"

  name_prefix = local.name_prefix
  account_id  = data.aws_caller_identity.current.account_id

  vpc_id                  = module.network.vpc_id
  public_subnet_ids       = module.network.public_subnet_ids
  private_subnet_ids      = module.network.private_subnet_ids
  alb_security_group_id   = module.network.alb_security_group_id
  tasks_security_group_id = module.network.tasks_security_group_id

  image_repository = var.image_repository
  image_tag        = var.image_tag

  certificate_arn = var.certificate_arn

  database_secret_arn    = module.data.database_secret_arn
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
  spring_profile  = "production"

  api_cpu                = 1024
  api_memory             = 2048
  api_desired_count      = 3
  realtime_cpu           = 1024
  realtime_memory        = 2048
  realtime_desired_count = 2
  workers_cpu            = 1024
  workers_memory         = 4096
  workers_desired_count  = 2

  log_retention_days  = 90
  deletion_protection = true

  # Refused. The images are distroless so it could not work anyway; false records
  # that debugging production happens through logs, metrics and traces.
  enable_execute_command = false

  tags = local.tags
}
