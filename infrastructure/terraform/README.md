# Nexora infrastructure (Terraform)

AWS, per `docs/operations/DEPLOYMENT.md` and brief §88. Phase 1 of the scaling strategy: a load
balancer, ECS Fargate services, one RDS PostgreSQL instance, one ElastiCache Redis replication group,
S3 and CloudFront. **Not** Kubernetes — see `docs/architecture/adr/0001-modular-monolith.md` and brief
§98.

## Status

This is **written and not applied.** No AWS account has run it, so no output here is evidence that it
works. `terraform validate` and `terraform fmt -check` run in CI, which proves the configuration is
well formed and internally consistent — it does not prove an apply succeeds, and nothing in this
directory should be described as "provisioned" until an apply has happened and the runbook has been
walked.

Two things are known to need a real account before they can be finished, and both are marked `TODO(infra)`
in place rather than guessed at:

- the ACM certificate ARN and the hosted-zone id, which are account-specific;
- the RDS parameter group's `shared_preload_libraries`, which needs the instance class chosen against a
  measured workload rather than a guess.

## Layout

```
terraform/
├── modules/            reusable, no environment-specific values
│   ├── network/        VPC, subnets, NAT, endpoints, security groups
│   ├── data/           RDS, ElastiCache, subnet groups
│   ├── storage/        S3 buckets, CloudFront, origin access
│   ├── compute/        ECS cluster, task definitions, services, ALB
│   └── secrets/        Secrets Manager entries and the IAM to read them
└── environments/
    ├── staging/
    └── production/
```

Environments are directories, not workspaces. Workspaces share one state backend and one variable
file, so a `terraform apply` in the wrong workspace is one mistyped word away from changing production
— and the guard is a habit rather than a mechanism. Separate directories mean separate state, separate
backend configuration and separate credentials, so the same mistake needs a `cd`.

## State

S3 with native locking (`use_lockfile`), not DynamoDB. S3 has supported conditional writes since 2024,
so the DynamoDB table that every older guide provisions is now an extra resource to create, pay for and
forget to restore during a disaster recovery drill.

The state bucket and the KMS key are **not** managed here. State that describes its own backend cannot
be recovered when the backend is what broke, so they are created once, by hand, and the procedure is in
`docs/operations/DISASTER_RECOVERY.md`.

## Usage

```bash
cd environments/staging
terraform init
terraform plan -out=tfplan     # read this. every time.
terraform apply tfplan
```

`plan -out` then `apply <file>` rather than a bare `apply`: a bare apply re-plans, so what you approve
is not necessarily what you reviewed.
