# Trust checks for OCI releases

This experiment tests the [OCI release contract](oci-artifacts-v1.md). It grants
no production publishing or deployment authority. Run these tasks on Linux x86-64
with Docker and OpenSSL 3.

```sh
mise //infra/oci-registry-spike:install
mise //infra/oci-registry-spike:trust:test
mise //infra/oci-registry-spike:trust:flux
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

## Flux reconciliation

The Worker exercise verifies before writing a module and checks its digest.
The chart exercise checks a digest-only source spec before reconciliation.
The separate `trust:flux` task runs a real [Flux OCIRepository](https://fluxcd.io/flux/components/source/ocirepositories/)
against synthetic configuration bundles. Use a Docker host that can run
privileged kind nodes. The task creates a randomly named kind cluster with a
temporary kubeconfig, installs the Flux source and Kustomize controllers and runs zot
with a disposable TLS certificate. The host publishes through a loopback port
forward. Flux reads the registry through its cluster service. The task deletes
the cluster and local TLS files on exit.

The builder, release signer and replacement signer run in separate short-lived
pods. Each pod generates a private key in its own memory-backed volume, exports
only the public key and exits. The runner deletes each pod before starting the
next. No signer mounts an API token. Each promotion pod verifies the builder
signature on its input digest before generating a key. An unsigned input must
stop the pod before key generation. The runner checks the verifier error and
the init container states. Flux trusts only the configured release public key. The test checks the following outcomes.

| Artifact and configured key | Required result |
| --- | --- |
| Unsigned artifact | Promotion fails. Flux reports a verification error and stores no artifact. |
| Builder signature alone | Flux refuses the source even with a valid builder signature. |
| Same source after replacement approval and trust update | Flux reconciles the existing pin and stores the exact revision. |
| Original approval with replacement trust | A fresh source rejects the old release key. |
| New approval with replacement trust | Flux stores the new digest. The old trust configuration rejects it. |

This path uses Cosign's legacy registry signatures for compatibility with the
pinned controller. The offline six-layer evidence group remains a separate
experiment. Flux checks the release signature alone. It does not enforce the
custom receipt, SBOM, provenance or freshness policy. The runner still
controls the cluster and selects the public keys. These pods isolate key
storage but share an administrator. Production needs independently controlled
signing authorities and a promotion service that checks the entire evidence
group. Recheck compatibility before upgrading Cosign because the legacy
signing flags are deprecated.

### Withdrawing an existing source

The test changes the verification key on a ready source. It checks that
`Ready` and `SourceVerified` both report a verification error for the new
generation. With the pinned controller the previous artifact remains in status
and its bytes remain downloadable. Never use the presence of a revision
as proof of current approval.

The fixture checks the old download through the Kubernetes service proxy,
deletes the withdrawn source, expects a missing artifact and checks that the
replacement still downloads. This only exercises the controller cache. It
cannot recall copies held by other consumers or undo applied resources.
Before a production withdrawal, stop reconciliation of the revoked pin in
Git, identify affected consumers and provide a verified replacement. Confirm
that downstream rollbacks and controller outages fail safely before rollout.

## Downstream rollback drill

The live test publishes two versions of a Deployment to the disposable
registry. Both use the same pinned BusyBox image. A pod label identifies the
configuration revision. The builder signs the digest with an authority and
target audience. Both promotion pods check those signed claims before signing.
The delivery step independently checks the release public key, authority and
audience. A valid signature for a different target must fail.

The runner checks that the source URL, pin, observed artifact, verification
provider and key match its expectations. Both Ready and SourceVerified must
be true for the current generation. The runner records a decision in a
ConfigMap using the current resource version and the next sequence number.
A Kubernetes admission policy binds writes to the consumer Kustomization to
that source and sequence, a fixed target namespace and a dedicated service
account. A second policy blocks changes to the registry and digest on existing
sources while allowing the test to rotate between the two release keys.
The service account can manage Deployments in the restricted recovery
namespace. The drill checks that it cannot read the trust secrets or update
decisions in the Flux namespace. Server-side dry runs check denied requests.

| Decision | Expected observation |
| --- | --- |
| 1. Apply the retained release | Flux records the exact digest and the retained pod becomes ready. |
| 2. Apply the candidate | The candidate replaces the retained pod. Replaying decision 1 fails. |
| Stop the Kustomize controller and withdraw the candidate key | Source verification fails. The existing candidate pod keeps running. |
| 3. Select the retained digest again | The API accepts the new decision during the outage. Both old decisions fail. |
| Restart reconciliation | Flux returns to the original digest and a ready retained pod. The withdrawn cache entry can then be deleted. |

Rollback requires a new decision even when reusing an unchanged signed
artifact. No rebuild or retag occurs. The test keeps a single administrator
and a single decision writer. It assumes trusted source definitions and
protected writes to policy, trust and decision objects. The admission policy
does not verify signatures itself, constrain every possible Kustomization
field or stop existing pods. A production operator must separately restrict
those writes, enforce evidence freshness and decide when to isolate a
running workload instead of waiting for a replacement.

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
