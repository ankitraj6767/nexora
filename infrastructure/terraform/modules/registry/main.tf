##############################################################################
# Registry — one ECR repository per deployable.
#
#   api, realtime, workers           the JVM images (Dockerfile.api/.realtime/.workers)
#   web, admin, creator-studio       the Next.js images (Dockerfile.next, APP=<name>)
#
# The repository name is `<namespace>/<deployable>`, and the compute module
# derives every task's image as `<registry>/<namespace>/<deployable>:<tag>` — so
# the list here and the service map there must name things identically.
#
# Per environment rather than one shared registry. Staging and production may be
# separate accounts, and a shared registry would make production's image supply
# depend on a staging-account resource. The deploy workflow builds once, pushes to
# staging, and promotes the same manifest (by digest) to production — see
# .github/workflows/deploy.yml.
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
data "aws_region" "current" {}

locals {
  tags = merge(var.tags, { Module = "registry" })
}

resource "aws_ecr_repository" "main" {
  for_each = toset(var.repositories)

  name = "${var.namespace}/${each.key}"

  # Immutable, and this is what makes a rollback mean anything. The deploy pipeline
  # tags with the commit SHA; with mutable tags a re-push of the same SHA (a re-run
  # of a job, a rebased branch) could silently replace what a running task
  # definition points at, and "roll back to the previous task definition" would
  # roll back to an image that no longer exists in the form it was tested.
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    # Basic scanning on push. CI already scans every image with Trivy before it
    # gets here; this is the registry-side record, and it re-reports a finding that
    # appears after the push when enhanced scanning is enabled at account level.
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "KMS"
    kms_key         = var.kms_key_arn
  }

  # No force_delete. Deleting a repository that a running task definition points at
  # means the next task launch — a scale-out, a replaced Spot task — fails to pull.
  force_delete = false

  tags = merge(local.tags, { Name = "${var.namespace}/${each.key}" })
}

# Keep the last N release images and nothing untagged.
#
# N is the rollback horizon: the deploy workflow's rollback step and the circuit
# breaker both return to an earlier task definition, and that only works while the
# image it names still exists. N releases, not N days, because a quiet fortnight
# must not expire the one image that is currently running.
resource "aws_ecr_lifecycle_policy" "main" {
  for_each = aws_ecr_repository.main

  repository = each.value.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Untagged images (interrupted pushes, superseded manifests) after 7 days."
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 7
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Keep the ${var.keep_releases} most recent release images."
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = var.keep_releases
        }
        action = { type = "expire" }
      },
    ]
  })
}

# Cross-account pull, only when asked for. Used when production is a separate
# account that promotes from staging's repositories; empty means the default
# (same-account IAM) and no repository policy at all.
data "aws_iam_policy_document" "pull" {
  count = length(var.pull_principal_arns) > 0 ? 1 : 0

  statement {
    sid    = "CrossAccountPull"
    effect = "Allow"
    principals {
      type        = "AWS"
      identifiers = var.pull_principal_arns
    }
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
    ]
  }
}

resource "aws_ecr_repository_policy" "pull" {
  for_each = length(var.pull_principal_arns) > 0 ? aws_ecr_repository.main : {}

  repository = each.value.name
  policy     = data.aws_iam_policy_document.pull[0].json
}
