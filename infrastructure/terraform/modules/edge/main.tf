##############################################################################
# Edge — DNS, TLS certificates, and the CloudFront-scope WAF.
#
# Everything that is about names and the public edge rather than about running
# the product:
#
#   hosted zone      created here, or an existing zone adopted by id
#   ALB certificate  regional ACM, DNS-validated: apex, www, api, studio, admin
#   media cert       us-east-1 ACM, DNS-validated: media.<domain>
#   CloudFront WAF   CLOUDFRONT scope, us-east-1, for the media distribution
#   records          aliases to the ALB and the media distribution
#
# Two providers, because CloudFront reads its certificate and its WAF ACL from
# us-east-1 and nowhere else. A certificate or ACL created in the workload region
# is silently unattachable to a distribution, and the error names neither the scope
# nor the region — so the us-east-1 resources say so with an explicit provider.
#
# Hostnames and what serves them (the compute module's listener rules):
#   <domain>, www.<domain>   web
#   studio.<domain>          creator-studio
#   admin.<domain>           admin, behind a source-IP allow-list in the ALB WAF
#   api.<domain>             api (the listener's default action), /ws → realtime
#   media.<domain>           CloudFront → the media bucket
##############################################################################

terraform {
  required_version = ">= 1.9.0"
  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 5.70"
      configuration_aliases = [aws.us_east_1]
    }
  }
}

locals {
  tags = merge(var.tags, { Module = "edge" })

  hostnames = {
    web    = var.domain_name
    www    = "www.${var.domain_name}"
    api    = "api.${var.domain_name}"
    studio = "studio.${var.domain_name}"
    admin  = "admin.${var.domain_name}"
    media  = "media.${var.domain_name}"
  }

  # Everything served by the ALB. Media is the only name CloudFront answers.
  alb_hostnames = ["web", "www", "api", "studio", "admin"]

  zone_id = var.create_hosted_zone ? aws_route53_zone.main[0].zone_id : data.aws_route53_zone.existing[0].zone_id
}

##############################################################################
# Hosted zone
##############################################################################

resource "aws_route53_zone" "main" {
  count = var.create_hosted_zone ? 1 : 0

  name    = var.domain_name
  comment = "Nexora ${var.name_prefix}. Managed by Terraform."

  # A deleted and recreated zone gets new name servers, and every resolver that
  # cached the old delegation keeps asking servers that no longer answer for it —
  # for up to the parent's NS TTL, commonly two days. There is no scenario in which
  # Terraform should do that.
  lifecycle {
    prevent_destroy = true
  }

  tags = local.tags
}

# An existing zone is looked up rather than trusted. The postcondition catches the
# easy mistake — the staging zone id pasted into production — at plan time, before
# certificate validation records are written into the wrong zone.
data "aws_route53_zone" "existing" {
  count = var.create_hosted_zone ? 0 : 1

  zone_id = var.hosted_zone_id

  lifecycle {
    precondition {
      condition     = var.hosted_zone_id != null
      error_message = "create_hosted_zone = false requires hosted_zone_id."
    }
    postcondition {
      condition     = trimsuffix(self.name, ".") == var.domain_name
      error_message = "hosted_zone_id does not belong to domain_name."
    }
  }
}

##############################################################################
# Certificates
#
# DNS validation, not email: it needs no human, and because the validation CNAME
# stays in the zone ACM renews the certificate on its own. An email-validated
# certificate expires on the day nobody reads the mailbox.
#
# The consumers take aws_acm_certificate_validation's certificate_arn rather than
# the certificate's, which makes them wait until validation has actually succeeded
# instead of failing on a PENDING_VALIDATION certificate.
##############################################################################

resource "aws_acm_certificate" "alb" {
  domain_name               = local.hostnames.web
  subject_alternative_names = [for k in local.alb_hostnames : local.hostnames[k] if k != "web"]
  validation_method         = "DNS"

  # Names are enumerated rather than *.<domain>. A wildcard would also cover every
  # future subdomain, including one pointed at something that is not ours.
  lifecycle {
    create_before_destroy = true
  }

  tags = merge(local.tags, { Name = "${var.name_prefix}-alb" })
}

resource "aws_acm_certificate" "media" {
  provider = aws.us_east_1

  domain_name       = local.hostnames.media
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }

  tags = merge(local.tags, { Name = "${var.name_prefix}-media" })
}

locals {
  # Keyed by domain name, which is known at plan time; the record values are not.
  # Both certificates feed one map, so a name that somehow appeared on both would
  # be written once rather than fought over.
  validation_records = merge(
    { for o in aws_acm_certificate.alb.domain_validation_options : o.domain_name => o },
    { for o in aws_acm_certificate.media.domain_validation_options : o.domain_name => o },
  )
}

resource "aws_route53_record" "validation" {
  for_each = local.validation_records

  zone_id = local.zone_id
  name    = each.value.resource_record_name
  type    = each.value.resource_record_type
  records = [each.value.resource_record_value]
  ttl     = 300

  # ACM's validation CNAME for a name is the same for every certificate in the
  # account, so a record left by an earlier certificate is the right record.
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "alb" {
  certificate_arn         = aws_acm_certificate.alb.arn
  validation_record_fqdns = [for k in local.alb_hostnames : aws_route53_record.validation[local.hostnames[k]].fqdn]
}

resource "aws_acm_certificate_validation" "media" {
  provider = aws.us_east_1

  certificate_arn         = aws_acm_certificate.media.arn
  validation_record_fqdns = [aws_route53_record.validation[local.hostnames.media].fqdn]
}

##############################################################################
# CloudFront-scope WAF, for the media distribution
#
# Media is GET/HEAD-only and immutable, so the interesting attacks are volumetric
# (a hot-linked asset, a scraper walking keys) rather than injection. The rate
# limit is the main control; the managed groups are cheap and catch scanners.
##############################################################################

resource "aws_wafv2_web_acl" "cloudfront" {
  provider = aws.us_east_1

  name        = "${var.name_prefix}-media-cdn"
  description = "Baseline protection for the Nexora media distribution."
  scope       = "CLOUDFRONT"

  default_action {
    allow {}
  }

  rule {
    name     = "volumetric-ip-rate-limit"
    priority = 1

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit              = var.cdn_waf_ip_rate_limit
        aggregate_key_type = "IP"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name_prefix}-cdn-ip-rate"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "aws-ip-reputation"
    priority = 2

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesAmazonIpReputationList"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name_prefix}-cdn-ip-reputation"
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
      metric_name                = "${var.name_prefix}-cdn-bad-inputs"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name_prefix}-cdn-waf"
    sampled_requests_enabled   = true
  }

  tags = local.tags
}

##############################################################################
# Records
##############################################################################

resource "aws_route53_record" "alb" {
  for_each = toset(local.alb_hostnames)

  zone_id = local.zone_id
  name    = local.hostnames[each.key]
  type    = "A"

  alias {
    name                   = var.alb_dns_name
    zone_id                = var.alb_zone_id
    evaluate_target_health = true
  }
}

# A and AAAA: the distribution has IPv6 enabled; the ALB does not, so it gets A only.
resource "aws_route53_record" "media" {
  for_each = toset(["A", "AAAA"])

  zone_id = local.zone_id
  name    = local.hostnames.media
  type    = each.key

  alias {
    name    = var.media_distribution_domain_name
    zone_id = var.media_distribution_zone_id
    # CloudFront aliases cannot evaluate target health.
    evaluate_target_health = false
  }
}
