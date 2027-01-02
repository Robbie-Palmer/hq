# Trust checks for OCI releases

This experiment tests the [OCI release contract](oci-artifacts-v1.md). It grants
no production publishing or deployment authority. Run these tasks on Linux x86-64
with Docker and OpenSSL 3.

```sh
mise //infra/oci-registry-spike:install
mise //infra/oci-registry-spike:trust:test
```

The test starts a disposable TLS zot registry on loopback. ORAS copies the
multi-platform image, Helm chart and Worker from the existing contract fixtures.
KitOps publishes a raw ModelPack. The npm example transports a synthetic package
tarball for offline use. Native npm publication remains separate.

## Evidence and limits

Each root has one OCI referrer with six ordered layers. The builder signs the
exact bytes of an in-toto statement with a SLSA provenance v1 predicate. It
binds the repository and manifest digest, Git revision, fixture builder, SPDX
inventory and manifest download check. A second key signs a candidate promotion
receipt binding the same subject, provenance hash, channel and issue time.
Cosign produces detached v0.3 bundles. A consumer must have both public keys
and an independent expected inventory. Never accept a key supplied by the registry.

The test uses one process to represent both authorities and keeps expected bytes
in memory. It tests evidence transport and policy, including a correctly signed
statement from an unexpected builder. It cannot detect a compromised producer
that changes both the bytes and the expectations. The inventory describes the
root only. The test evidence covers the manifest checksum only. The source
revision identifies the checkout and cannot prove a clean or isolated build.
Treat the result as **Build L0**. Target [SLSA Build L1](https://slsa.dev/spec/v1.2/build-requirements)
after native builds publish complete, independently consumable provenance.
A higher target needs separate evidence about the hosted builder and its controls.

## Proposed release policy

Assume a hostile registry, mutable tags, compromised pull request code, leaked
publisher credentials and replay of once-valid releases. Maintain release
inventory, policy, withdrawal state and trust roots outside the registry.
Keep build and promotion identities separate. Give pull requests neither.

- For public releases, prefer [Cosign](https://docs.sigstore.dev/cosign/verifying/verify/)
  with short-lived GitHub OIDC identity. Pin issuer, repository, workflow path,
  protected ref and source revision. Require transparency inclusion and a
  trusted time. A valid identity alone does not authorize promotion.
- For private releases, keep metadata out of public logs. Use separate managed
  signing keys, audited grants and private timestamp and transparency services.
  Offline import needs a signed trust snapshot, trusted time and a bounded
  withdrawal freshness window. Stop admission when they expire. The exercise
  disables public logging only for disposable keys. Its local clock and one-day
  receipt limit cannot prove the time of signing or detect a backdated forgery.
- [Notation](https://notaryproject.dev/docs/) is an alternative for consumers
  with an existing X.509 hierarchy and scoped trust policies. It requires
  certificate lifecycle and revocation operations. Prefer Cosign for this
  experiment because it supports the same detached verification path for
  arbitrary files. No Notation interoperability claim follows from this test.
- Before deployment check every descriptor and selected platform, require the
  expected dependency inventory, test suite and vulnerability policy, and
  verify the destination after copying. Refuse missing, duplicate, unexpected
  or substituted evidence, future or stale approvals and withdrawn digests.
  Bind production approvals to environment and monotonic release generation
  to prevent replay within the freshness window.

The Worker exercise verifies before writing a module and checks its digest.
The chart exercise checks a digest-only [Flux OCIRepository](https://fluxcd.io/flux/components/source/ocirepositories/)
source spec before reconciliation. The custom evidence group is not a native
Flux signature. A production controller must independently gate changes and
recheck withdrawals, including existing pins. Test an actual reconciliation,
denied updates and controller outages in a disposable cluster before rollout.

## Rotation and recovery

Distribute the replacement trust snapshot through an independently authenticated
channel. During planned rotation accept both keys for a bounded interval, test
the replacement against retained releases, then remove the old key. On compromise
freeze promotion, revoke the identity and deny affected receipts and digests.
Invalidate cached decisions and reconcile running workloads. Restore only a
retained digest with unaffected evidence and a new approval. If build integrity
is uncertain rebuild from reviewed sources under a clean identity. Preserve
the incident inventory and verify signed withdrawals reach disconnected sites
before resuming import.
