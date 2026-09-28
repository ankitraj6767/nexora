# Nexora — Kubernetes manifests

## Status: staged for Phase 4, not deployed

These exist so that the eventual move off ECS is a reviewed diff rather than a rewrite under pressure.
Nothing here has been applied to a cluster. The running deployment target is ECS Fargate — see
`infrastructure/terraform` and `docs/architecture/adr/0001-modular-monolith.md`.

Brief §98 is explicit: do not run Kubernetes without a need. The trigger for switching is written down
in `docs/architecture/SCALING_STRATEGY.md` Phase 4, and none of its conditions is met.

`kubeconform` validates every manifest in CI against the upstream schemas, so these cannot rot into
YAML that would be rejected by a real API server. That is the only claim made about them. Validation is
not an apply: it proves the shapes are correct, not that the workload runs.

## Why keep them at all, unapplied

Two reasons that outweigh the cost of an unused directory.

The manifests are where the security posture the Dockerfiles _describe_ is actually enforced.
`readOnlyRootFilesystem`, `runAsNonRoot`, dropped capabilities and `seccompProfile` cannot be set by a
Dockerfile — they are runtime settings. Having them written down here means the container work and the
runtime that enforces it were designed together, and the CI assertions in the `containers` job
(`no shell`, `uid 65532`, `starts read-only`) exist precisely so the image and these manifests cannot
drift apart.

They also record the parts of the ECS design that are genuinely platform-specific, so a future migration
can see what has to be re-solved rather than discovering it: the realtime gateway's connection draining,
the workers' need for a writable volume sized for an export archive, and the fact that only one
deployable may run the scheduled jobs.

## Layout

```
kubernetes/
├── base/                    Kustomize base. No environment values.
│   ├── kustomization.yaml
│   ├── namespace.yaml
│   ├── serviceaccount.yaml  nexora (JVM, IRSA) and nexora-web (web tier, no cloud role)
│   ├── networkpolicy.yaml   default-deny, then explicit allows
│   ├── api.yaml             Deployment + Service + HPA + PDB
│   ├── realtime.yaml        Deployment + Service + HPA + PDB
│   ├── workers.yaml         Deployment only. No Service, no HPA.
│   ├── web.yaml             apps/web: Deployment + Service + HPA + PDB, port 3000
│   ├── admin.yaml           apps/admin: same shape
│   └── creator-studio.yaml  apps/creator-studio: same shape
└── overlays/
    ├── staging/
    └── production/
```

## Usage

```bash
kubectl kustomize overlays/staging | kubeconform -strict -summary -
kubectl kustomize overlays/staging | kubectl apply --dry-run=server -f -   # needs a cluster
```

The web tier (`app.kubernetes.io/component: frontend`) runs the `Dockerfile.next` images with the same
guarantees as the JVM pods — non-root uid 65532, read-only root with `emptyDir` for `/tmp` and
`.next/cache`, all capabilities dropped, `RuntimeDefault` seccomp. Its probes exec
`/healthcheck.mjs` (no app ships a favicon, so an `httpGet` would see a 404). Its NetworkPolicies allow
ingress from the ingress controller on 3000 and egress to api/realtime only — no data tier, no internet.
The source-IP allow-list for `admin` belongs on the ingress in front of it, as the ALB WAF does on ECS.

Secrets are **not** here. They come from Secrets Manager via External Secrets Operator or the AWS
Secrets Store CSI driver; a `Secret` manifest in git is a secret in git. The Secret names the
manifests reference — `nexora-secrets` (JVM) and `nexora-web-secrets` (web tier: `edge_bff_shared_secret`,
`web_session_secret`, `admin_session_secret`) — are objects a cluster operator creates. Two further Secrets are optional and referenced with
`optional: true`: `nexora-db-roles` (JVM pods: `SPRING_DATASOURCE_USERNAME/PASSWORD` for the
non-owner `nexora_api` login, overriding `nexora-secrets`) and `nexora-db-replica` (api only:
`NEXORA_DB_REPLICA_URL`). One is required by the migrate Job only: `nexora-db-migration`
(`NEXORA_DB_MIGRATION_USER/PASSWORD`, the schema owner).

Migrations run in the one-off `migrate` Job (`base/migrate.yaml`: the workers image with
`--nexora.migrate-only`), not in the Deployments, which set `NEXORA_FLYWAY_ENABLED=false`. Apply the
Job first and wait for it (`kubectl wait --for=condition=complete job/migrate`), then the rest; the
file header has the exact commands. With that split, `nexora-secrets` should no longer carry the
owner login at all — see `docs/operations/DATABASE_ACCESS.md` §2.5.

`kubectl kustomize` and a standalone `kustomize build` produce the same output; CI uses the former
because kubectl is preinstalled on the runner.
