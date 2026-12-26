# Pinned strict Kubernetes schemas

The offline validation pack contains the nine strict standalone JSON Schemas used by the fully rendered Nexora staging and production overlays. These are unchanged upstream bytes, not simplified schemas.

- Upstream: [yannh/kubernetes-json-schema](https://github.com/yannh/kubernetes-json-schema/tree/a64000ec7cecb7d86ae4253c596abdeb6c0c0e14/v1.31.0-standalone-strict)
- Immutable source commit: `a64000ec7cecb7d86ae4253c596abdeb6c0c0e14` (2024-08-15).
- Kubernetes version: `1.31.0`, standalone-strict.
- Archive: `v1.31.0-standalone-strict.tar.gz`, SHA-256 `cc0cf748a0c4b2e3ead24657d6c53f93358abcf0487a8c95597d3d349abbb7c6`.
- Each uncompressed file's SHA-256 is recorded in `v1.31.0.sha256`.
- The upstream copyright/license notice and the full Apache License, Version 2.0, are retained in `UPSTREAM-LICENSE` and `LICENSE-APACHE-2.0`.

The CI helper verifies the archive and each member, rejects unexpected or missing entries, and supplies only the verified local schema directory to kubeconform. Every rendered resource must validate strictly: a missing schema or invalid field fails the gate. No runtime schema download, fallback or skipped resource is permitted.

When deliberately changing versions or adding a Kubernetes kind/API version, obtain the corresponding strict standalone schemas from an immutable authoritative upstream commit. Verify their upstream Git blob identities and SHA-256, update this lock and archive, and run strict validation for every rendered overlay plus rejection witnesses for an unknown kind and an invalid field. Do not add a generic fallback or weaken validation.
