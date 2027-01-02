# OCI releases v1

[ADR 054](https://robbiepalmer.me/projects/personal-engineering-platform/adrs/054-ghcr-for-oci-releases)
selects the initial host. Keep the host and namespace in deployment configuration.
Use a lowercase `<project>-<component>-<class>` repository leaf per access boundary.
Use the chart name for Helm. Keep evidence in the subject repository.

## Identity and catalog

Publish the exact manifest bytes once. Pin `repository@sha256:<64 lowercase hex>`
and verify size and digest at every descriptor edge. A version tag is write-once
(Helm uses its chart version). Only channel tags such as `candidate` and `stable`
may move, under a serialized promotion job. Resolve them to a digest before approval.

Record an `artifact` in the repository catalog with its owning project and
`oci.repository`, `mediaType`, `size`, `digest` and optional `artifactType`.
The building component or workload declares `produces`. The consumer pins that
descriptor in its workload or release inventory. Link each evidence record to
the artifact through `oci.subject` and list its ID in the artifact's `oci.referrers`.
Catalog IDs are stable logical names. Keep historical digests in release inventories.

Annotate roots with `me.robbiepalmer.contract=1`, `me.robbiepalmer.owner` (project ID)
and `org.opencontainers.image.{source,revision,version}` (repository URL, full commit
and release version). For native publishers that cannot annotate, bind these fields
in signed provenance.

## Manifest profiles

Use `application/vnd.oci.image.manifest.v1+json` unless specified below.
Custom bundles use the OCI empty config and a distinct title per file.
Reject duplicate, absolute or traversing paths before extraction.

| Class | Producer → consumer | Type and required content |
| --- | --- | --- |
| Image | Image builder → container runtime | OCI image config and layers. Multi-platform roots use `application/vnd.oci.image.index.v1+json` with one child per OS, architecture and optional variant matching its config. Pin the index and check the selected child. |
| Chart | Helm packager → cluster deployer | Helm config `application/vnd.cncf.helm.config.v1+json` and `application/vnd.cncf.helm.chart.content.v1.tar+gzip`. Record every image digest in provenance. |
| Model | DVC release job → inference or evaluation | [ModelPack v0.0.7](modelpack.md) with `application/vnd.cncf.model.manifest.v1+json`, weights, runtime files, licence and DVC lineage. |
| Worker | Bundler → serverless deployer | `application/vnd.pep.worker.v1` with JavaScript modules and JSON entry point, runtime and asset inventory. Exclude secret values. |
| Release | Release job → installer or offline importer | `application/vnd.pep.release.v1` with gzip archive and JSON target and file checksums. Include deployment definitions and referenced image digests for workload bundles. |
| Evidence | Scanner, builder and signer → admission verifier | SPDX JSON (`application/spdx+json`), in-toto statements (`application/vnd.in-toto+json`) and signature bundles (`application/vnd.dev.sigstore.bundle.v0.3+json`). Record scanner version and database date on vulnerability attestations. |

[ADR 053](https://robbiepalmer.me/projects/personal-engineering-platform/adrs/053-native-language-package-distribution)
keeps npm and Python distributions native. Only explicit offline snapshots use
the release profile. Preserve the lock, original distributions, target, hashes,
withdrawals and verification material. Test installation disconnected.

## Admission and lifecycle

For every root, attach the SBOM, signed provenance and signature via OCI 1.1
`subject` descriptors. Discover via referrers API or its digest-tag fallback.
Inventory evidence digests separately so missing attachments fail verification.
Verify the approved issuer, workflow identity, source revision, builder, input
digests, subject digest and SBOM digest against project policy before use. See the [trust experiment](oci-trust-spike.md).
Reject missing, substituted or withdrawn evidence. Verify the complete graph
after copying and before moving an environment pointer. Roll back by selecting
a retained, verified digest. Never rebuild for promotion.

The owner sets retention and rollback windows before publishing. Retain deployed,
pinned, held and rollback roots plus all platform children, shared blobs and evidence.
Withdraw compromised roots immediately from admission. After expiry, dry-run a
reachability scan across every repository and mirror, verify a recoverable export,
pause writes or fence the snapshot, recheck pins and remove only unreachable
versions. Let the registry reclaim unreferenced blobs. Never delete backing objects
directly. Recheck surviving pulls and evidence after collection.

## Transport test

Run `mise //infra/oci-registry-spike:install` then
`mise //infra/oci-registry-spike:contract:test` on Linux x86-64 with Docker, OpenSSL and GNU tar at `/usr/bin/tar`.
The default starts disposable zot. Set `OCI_CANARY_REPOSITORY` to an authenticated
test repository to write synthetic versions there. Remote versions remain for
inspection. No production key or data is required.

The test uses empty-runtime image fixtures, a real chart, synthetic DVC metadata,
a Worker and a release archive. An ephemeral Ed25519 key signs each fixture
statement (`application/vnd.pep.signature.v1`). This checks transport integrity.
Production still requires trusted signing identity and policy verification.
