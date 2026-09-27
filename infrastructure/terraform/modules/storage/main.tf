##############################################################################
# Storage — S3 buckets and the CloudFront distribution in front of media.
#
# Three buckets, and the split is deliberate rather than tidiness:
#
#   uploads  Where a signed PUT lands. NOT public, ever. Content here has not been
#            validated, scanned or transcoded, so serving it would mean serving
#            whatever somebody uploaded, under our domain.
#   media    Processed derivatives. This is what CloudFront serves.
#   exports  Account data exports. Its own bucket so it can have its own lifecycle,
#            its own retention and its own access policy — and because
#            UserSettingsAccountErasure deletes this prefix on account deletion,
#            which is far safer to reason about when nothing else lives there.
#
# One bucket with three prefixes would work and would make every one of those
# policies a prefix condition somebody can get subtly wrong.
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

locals {
  tags = merge(var.tags, { Module = "storage" })

  buckets = {
    uploads = {
      name        = "${var.name_prefix}-uploads"
      versioning  = false
      description = "Unvalidated inbound uploads. Never public."
    }
    # media and exports are versioned because AWS Backup refuses an unversioned S3
    # bucket (see the backup module). Noncurrent versions are expired quickly in the
    # lifecycle rules below, so versioning buys backup eligibility, not a second
    # copy of every overwritten object kept for ever.
    media = {
      name        = "${var.name_prefix}-media"
      versioning  = true
      description = "Processed media derivatives. Served through CloudFront."
    }
    exports = {
      name        = "${var.name_prefix}-exports"
      versioning  = true
      description = "Account data exports. Short-lived."
    }
  }
}

resource "aws_s3_bucket" "main" {
  for_each = local.buckets

  bucket = each.value.name

  # No force_destroy. A bucket holding user media must not be emptiable by a
  # `terraform destroy` that somebody ran in the wrong directory.
  force_destroy = false

  tags = merge(local.tags, {
    Name    = each.value.name
    Purpose = each.value.description
  })
}

# Block all public access on every bucket, including media.
#
# Media is public *content*, but it is not a public *bucket*: CloudFront reaches it
# through an Origin Access Control, so the bucket policy grants the distribution and
# nothing else. That distinction is what stops somebody discovering the bucket name
# and enumerating every object in it, bypassing the CDN's logging and WAF.
resource "aws_s3_bucket_public_access_block" "main" {
  for_each = aws_s3_bucket.main

  bucket                  = each.value.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "main" {
  for_each = aws_s3_bucket.main

  bucket = each.value.id
  rule {
    # ACLs disabled entirely. Object ownership means every object belongs to the
    # bucket owner, so an `x-amz-acl: public-read` header on an upload cannot make
    # an object public — which is otherwise a real hole in a signed-PUT flow, since
    # the client controls its own headers.
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "main" {
  for_each = aws_s3_bucket.main

  bucket = each.value.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = var.kms_key_arn
    }
    # Reuses one data key for many objects in the same bucket, which cuts KMS
    # request cost by roughly an order of magnitude on a media workload. Without it
    # every GET and PUT is a billed KMS call.
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_versioning" "main" {
  for_each = { for k, v in local.buckets : k => v if v.versioning }

  bucket = aws_s3_bucket.main[each.key].id
  versioning_configuration {
    status = "Enabled"
  }
}

##############################################################################
# Lifecycle
##############################################################################

resource "aws_s3_bucket_lifecycle_configuration" "uploads" {
  bucket = aws_s3_bucket.main["uploads"].id

  rule {
    id     = "abandoned-uploads"
    status = "Enabled"

    filter {}

    # An upload ticket is issued, the client disappears, and the object sits there
    # forever. The media worker's reaper handles the database row; this handles the
    # bytes. Seven days is well past any legitimate resumable upload.
    expiration {
      days = 7
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "media" {
  bucket = aws_s3_bucket.main["media"].id

  rule {
    id     = "tier-cold-originals"
    status = "Enabled"

    # Only originals, not derivatives. A thumbnail is small and requested
    # constantly, so moving it to Infrequent Access costs a retrieval fee for no
    # storage saving worth having. An original is large and, after the first weeks,
    # read almost never.
    filter {
      prefix = "originals/"
    }

    transition {
      days          = 90
      storage_class = "STANDARD_IA"
    }

    transition {
      days          = 365
      storage_class = "GLACIER_IR"
    }
  }

  rule {
    id     = "clean-up-multipart"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }

  # Versioning exists for AWS Backup, not as an undo buffer: a deleted derivative
  # (account erasure, moderation removal) must actually go. Seven days covers an
  # operator mistake discovered the same week; the backup vault covers the rest.
  rule {
    id     = "expire-noncurrent"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 7
    }
    expiration {
      expired_object_delete_marker = true
    }
  }

  depends_on = [aws_s3_bucket_versioning.main]
}

resource "aws_s3_bucket_lifecycle_configuration" "exports" {
  bucket = aws_s3_bucket.main["exports"].id

  rule {
    id     = "expire-exports"
    status = "Enabled"
    filter {}

    # An export is a complete copy of one account in a single object. It is offered
    # for a limited window through a 15-minute signed URL, and keeping it beyond
    # that is retaining the most concentrated personal data in the system for no
    # purpose. PRIVACY_MODEL.md §6.1.
    expiration {
      days = 14
    }

    # The bucket is versioned only so AWS Backup accepts it. An expired or erased
    # export leaves a noncurrent version behind, and that version is the same
    # complete copy of an account — so it goes after one day, not seven.
    noncurrent_version_expiration {
      noncurrent_days = 1
    }
  }

  rule {
    id     = "clean-up-delete-markers"
    status = "Enabled"
    filter {}
    expiration {
      expired_object_delete_marker = true
    }
  }

  depends_on = [aws_s3_bucket_versioning.main]
}

##############################################################################
# CORS on uploads
#
# Needed because the browser PUTs directly to S3 with a signed URL — that is a
# cross-origin request from the web app's domain, and without this the preflight
# fails and every upload fails with a CORS error that names S3 rather than us.
#
# Note the origins are enumerated, not "*". A wildcard here would let any site
# use a signed URL it somehow obtained.
##############################################################################

resource "aws_s3_bucket_cors_configuration" "uploads" {
  bucket = aws_s3_bucket.main["uploads"].id

  cors_rule {
    allowed_methods = ["PUT"]
    allowed_origins = var.allowed_upload_origins
    # Content-Type must be allowed because the signed URL binds it — the signature
    # covers the header, so the browser has to be permitted to send it.
    allowed_headers = ["content-type", "content-length", "x-amz-checksum-sha256"]
    # ETag so the client can confirm what S3 stored matches what it sent.
    expose_headers  = ["ETag"]
    max_age_seconds = 3000
  }
}

##############################################################################
# CloudFront in front of media
##############################################################################

resource "aws_cloudfront_origin_access_control" "media" {
  name                              = "${var.name_prefix}-media-oac"
  description                       = "Lets only this distribution read the media bucket."
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# The bucket policy grants exactly one principal — this distribution — and the
# condition pins it to this distribution's ARN. Without the condition, any
# CloudFront distribution in any account could read the bucket.
data "aws_iam_policy_document" "media_bucket" {
  statement {
    sid    = "AllowCloudFrontRead"
    effect = "Allow"

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.main["media"].arn}/*"]

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.media.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "media" {
  bucket = aws_s3_bucket.main["media"].id
  policy = data.aws_iam_policy_document.media_bucket.json
}

resource "aws_cloudfront_distribution" "media" {
  enabled         = true
  comment         = "${var.name_prefix} media"
  price_class     = var.cloudfront_price_class
  is_ipv6_enabled = true

  # Served as var.media_domain_name (media.<domain>) with the us-east-1 ACM
  # certificate the edge module issues. Both null falls back to the cloudfront.net
  # name and default certificate, which works and is not what a product ships.
  aliases = var.media_domain_name == null ? [] : [var.media_domain_name]

  origin {
    domain_name              = aws_s3_bucket.main["media"].bucket_regional_domain_name
    origin_id                = "media-s3"
    origin_access_control_id = aws_cloudfront_origin_access_control.media.id
  }

  default_cache_behavior {
    target_origin_id       = "media-s3"
    viewer_protocol_policy = "redirect-to-https"

    # Media is immutable: a derivative's key contains a content hash, so a changed
    # image is a new key. GET and HEAD only — there is no case for a mutating method
    # reaching a CDN origin.
    allowed_methods = ["GET", "HEAD"]
    cached_methods  = ["GET", "HEAD"]

    compress = true

    # Managed policies rather than a hand-written forwarded-values block, which is
    # the deprecated form. CachingOptimized has a long TTL and forwards no cookies
    # or query strings — correct for immutable content, and forwarding a cookie
    # would make the cache key per-user and the hit rate approximately zero.
    cache_policy_id = "658327ea-f89d-4fab-a63d-7e88639e58f6" # Managed-CachingOptimized

    # Adds the CORS headers a browser needs to draw an image onto a canvas, and the
    # security headers brief §37 asks for. Managed-CORS-With-Preflight-And-SecurityHeadersPolicy.
    response_headers_policy_id = "eaab4381-ed33-4a86-88ca-d9558dc6cd63"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    # With a certificate: SNI only (a dedicated-IP certificate costs $600/month and
    # serves only clients too old to send SNI), TLS 1.2 minimum. Without one, the
    # default certificate, valid only for the *.cloudfront.net name — and then
    # CloudFront pins the protocol floor itself, so minimum_protocol_version must be
    # left unset.
    acm_certificate_arn            = var.media_certificate_arn
    cloudfront_default_certificate = var.media_certificate_arn == null
    ssl_support_method             = var.media_certificate_arn == null ? null : "sni-only"
    minimum_protocol_version       = var.media_certificate_arn == null ? null : "TLSv1.2_2021"
  }

  logging_config {
    bucket          = var.cloudfront_log_bucket_domain_name
    prefix          = "cloudfront/${var.name_prefix}/"
    include_cookies = false
  }

  web_acl_id = var.web_acl_arn

  tags = merge(local.tags, { Name = "${var.name_prefix}-media" })
}
