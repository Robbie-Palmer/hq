# OCI registry providers, 31 December 2026

**Use GHCR by default for container images.** GitHub currently includes
image storage and transfer. The existing Actions identity can publish
without a separate registry account. Publish public Helm charts,
ModelKits and signed bundles there. Use digest-derived fallback tags for
signatures and attestations. Verify restricted access before publishing
any private content.

Keep zot on R2 as the exit path if pricing changes or an artifact fails
verification. Consider ECR where a regional availability commitment matters.

No provider has passed the full
[PDR 002](https://robbiepalmer.me/projects/personal-engineering-platform/pdrs/002-manage-project-artifacts-through-portable-contracts)
exit test. The hosting ADR can defer production selection until one does.

## Monthly service charges

The [scorecard](providers.json) allocates a hypothetical month across images,
models, Helm charts, signatures, SBOMs, attestations and release bundles. Retain
80 GiB privately and 20 publicly after deduplication. Publish 50 GiB in 100 CI
runs, cap each bundle at 1 GiB, and serve 1,000 private and 500 public external
pulls averaging 0.2 GiB each. Assume US origins and North American clients,
no cache hits, no paid scanning or premium support. CI ingress is free in this
model. Registry requests consume quotas. Only R2 bills operations separately here.

| Service | Monthly USD |
| --- | ---: |
| GHCR | $0 for images, mixed total unknown |
| Docker Hub Pro | $11 for one publisher |
| zot + R2 Standard | 108 × $0.015 + $4.50 + $0.36 + host = $6.48 + host |
| ECR Private + Public | 80 × $0.10 + 200 × $0.09 = $26 |
| Google Artifact Registry | 100 × $0.10 + 300 × $0.12 = $46 |

For zot, count only incremental hosting and transfer charges. With spare
capacity and 300 GiB of included outbound traffic, the bill is $6.48.
A hypothetical $10 dedicated host brings it to $16.48. Two such hosts
bring it to $26.48 before load balancing. At current rates, hosting and
transfer must stay below $4.52 to beat Hub or $19.52 to beat ECR.

Use gross marginal rates with shared allowances exhausted, except ECR Public's
dedicated 50 GB storage and 500 GB anonymous transfer allowances (assume no
other usage). Approximate AWS GB as GiB for planning. If public traffic moves
to private ECR, add $11. Another 100 GiB of private internet pulls adds $9
on ECR or $12 on Google at these tiers. Same-region cloud pulls can change
the ranking. A full 100 GiB private exit costs about $9 or $12 respectively.
Add independent backup storage and transfer to every option before approval.
For example, a monthly full export to R2 adds about $1.62 storage plus writes
and source egress. Keep the zot backup outside its failure domain.

R2 uses rounded decimal GB and rounds each operation class up to a million.
Budget 100 A operations per publication and roughly 67 B per pull (100,000
total), including registry overhead. The [announced rate](https://developers.cloudflare.com/r2/pricing/)
of $0.0185 raises R2 to $6.86 ($16.86 with the example host) for new subscriptions on 1 January
2027 and existing pay-as-you-go subscriptions on 15 March. Free allocations
can reduce the bill. Include host egress overages even though R2 egress is free.

## Self-hosted fallback

Use free or subsidized agents for routine updates, integrity checks and
restore drills. Track actual incremental agent charges separately if the
subsidy runs out. The comparison assigns no dollar value to time.

Have an agent stage a pinned zot upgrade, verify a signed pull, detect an
injected failure and roll back. Repeat with the agent unavailable and check
that a failed deployment stops safely and alerts the owner. Record recovery
time, manual interventions and whether a second host is needed.

## Constraints behind the scores

Scores in the JSON run from 1 (operator burden or observed blocker) through
2 (conditional or unverified) to 3 (strong fit). They reflect engineering
judgment. A failed integrity gate overrides cost and scores.
Managed services handle registry upgrades and security fixes. We own access,
client patches, retention, export and outage response. All four have documented
standard client workflows. No paid support response time is assumed.

- **ECR.** Use regional IAM roles and [12-hour login tokens](https://docs.aws.amazon.com/AmazonECR/latest/userguide/registry_auth.html).
  [Private quotas](https://docs.aws.amazon.com/AmazonECR/latest/userguide/service-quotas.html)
  include 10 PutImage/s, 2,000 BatchGetImage/s and 52,000 MiB layers.
  The [regional SLA](https://aws.amazon.com/ecr/sla/) is 99.9%.
  [OCI 1.1 support](https://aws.amazon.com/blogs/opensource/diving-into-oci-image-and-distribution-1-1-support-in-amazon-ecr/)
  includes referrers. [Lifecycle policies](https://docs.aws.amazon.com/AmazonECR/latest/userguide/LifecyclePolicies.html)
  can expire evidence within 24 hours of subject deletion. Protect released
  digests before enabling expiry. Treat [Public](https://aws.amazon.com/ecr/pricing/)
  as a separate publication target. Its [1 anonymous or 10 authenticated
  pulls/s](https://docs.aws.amazon.com/AmazonECR/latest/public/public-service-quotas.html)
  make bursty anonymous rollouts risky. Stagger pulls and cache pinned releases.
- **Docker Hub.** [Pro pricing](https://www.docker.com/pricing/faq/) buys
  unlimited authenticated pulls and private repositories subject to
  [fair use](https://docs.docker.com/docker-hub/usage/). Anonymous clients
  share 100 pulls per six hours per IPv4 or IPv6 /64. Personal allows 200
  authenticated pulls and one private repository. Use a scoped [token](https://docs.docker.com/security/access-tokens/).
  [OCI artifacts](https://docs.docker.com/docker-hub/oci-artifacts/) include Helm.
  Inventory [tags](https://docs.docker.com/docker-hub/repos/manage/hub-images/tags/)
  before deletion and check for orphaned evidence. Confirm automated publishing,
  storage and bandwidth terms before relying on the subscription price.
  The [plan picker](https://www.docker.com/pricing/) highlights Teams at $15 per
  seat with a two-seat minimum. At $30, ECR costs less for this workload.
- **GHCR.** [Image storage and bandwidth](https://docs.github.com/en/billing/concepts/product-billing/github-packages)
  are currently free with one month's notice of changes. Avoid assuming that
  covers every artifact. Use [GITHUB_TOKEN or a classic PAT](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).
  Split layers below 10 GB and finish uploads within ten minutes.
  [Restore](https://docs.github.com/en/packages/learn-github-packages/deleting-and-restoring-a-package)
  is conditional within 30 days. Public versions over 5,000 downloads need
  support for deletion. GitHub outages could affect both CI and delivery.
  No numeric registry pull guarantee was verified. Verify the evidence retrieval path
  independently before relying on a signed release.
- **Google Artifact Registry.** [Regional or multi-region](https://docs.cloud.google.com/artifact-registry/docs/repositories/repo-locations)
  placement, [60-minute access tokens](https://docs.cloud.google.com/artifact-registry/docs/docker/authentication),
  [60,000 requests and 18,000 writes/minute per location](https://docs.cloud.google.com/artifact-registry/quotas),
  [keep/delete rules](https://docs.cloud.google.com/artifact-registry/docs/repositories/cleanup-policy)
  and [attachment discovery](https://docs.cloud.google.com/artifact-registry/docs/manage-metadata-with-attachments)
  fit the workflow. [Storage](https://cloud.google.com/artifact-registry/pricing)
  and [internet transfer](https://cloud.google.com/vpc/network-pricing) cost more
  here. Require a successful recursive copy before trusting attachment recovery.
- **zot on R2.** Use registry ACLs and bucket-scoped credentials. Choose
  [jurisdiction](https://developers.cloudflare.com/r2/reference/data-location/)
  separately from host placement. [99.9% availability](https://developers.cloudflare.com/r2/reference/durability/)
  covers storage only. Serialize hot tags given R2's [one write/s per key](https://developers.cloudflare.com/r2/platform/limits/).
  Stage [retention](https://zotregistry.dev/v2.1.22/articles/retention/) with delayed
  GC. The [CNCF project](https://www.cncf.io/projects/zot/) publishes a
  [security policy](https://github.com/project-zot/zot/security). We must triage
  advisories, roll upgrades, monitor scrub and restore service after host loss.

No registry-specific uptime commitment was verified for the evaluated GitHub,
Docker or Google plans, or selectable residency for GitHub or Docker. Require
contract confirmation for workloads with those constraints.

## Reproducing the evidence

The [local spike](recommendation.md) passed 15/15 on zot, including Docker,
multi-architecture, Helm, KitOps, signing, concurrency, export and recovery.
Distribution failed 91 conformance assertions and native referrers. The
[live zot/R2 run](https://github.com/Robbie-Palmer/hq/actions/runs/52097587373)
passed 11/11 including object loss, upgrade, GC and teardown. Its 13 direct
A and five B requests exclude zot traffic. LocalStack is a test double.

Run `mise //infra/oci-registry-spike:install`. From this project put
`.cache/bin` on PATH (ORAS 1.3.6). Use an empty Docker config and references in
the scorecard and [versions.env](../versions.env). Append the Alpine index
digest to both Alpine names. For each reference run:

```sh
docker pull --platform linux/amd64 "$ref"
oras discover --distribution-spec v1.1-referrers-api --format json "$ref"
oras cp --platform linux/amd64 --to-oci-layout "$ref" "$layout:probe"
```

All five anonymous Docker pulls and single-platform exports succeeded. Each
SHA-256 blob matched its filename. Timings are single observations with
different payloads and possible caching. An empty native list only proves
the endpoint answered. GHCR reported unsupported on the pinned zot index.

For full export replace the platform flag with `-r`. Hub and ECR Public
returned the same Alpine index and 56 verified blobs including embedded
attestation manifests. Importing Hub's layout with `oras cp --from-oci-layout`
into the pinned zot on disposable local storage and exporting it again
preserved the index digest and every blob byte. This tests public content,
without proving signature validity or private ECR behavior.

Google's two provenance manifests (`18e45952`, `9a804ee8`) declared a
5,353,191-byte subject for a 3,022-byte manifest. Recursive copy failed
twice including at concurrency one. zot also rejected the Docker schema 2
subject on import. Retest with a known-good OCI subject before attributing
either failure to the provider.

## GHCR fallback and restore

The [branch probe](https://github.com/Robbie-Palmer/hq/actions/runs/52971663764/job/164008898510)
passed the artifact checks. Its cleanup guard failed because the synthetic
package was public. An anonymous client resolved the release digest.
The [cleanup run](https://github.com/Robbie-Palmer/hq/actions/runs/52972351619/job/164011160418)
matched that digest, deleted the package and confirmed HTTP 404.

The [probe script](https://github.com/Robbie-Palmer/hq/blob/8c7beb593/infra/oci-registry-spike/scripts/ghcr-probe.sh)
published a Helm chart, a 16 MiB KitOps model and an ORAS release.
It signed the manifest and a digest-bound in-toto statement with an
ephemeral Cosign key. ORAS discovered both attachments via the fallback
tag. Export copied every tag and both referenced manifests explicitly
into an OCI layout. A fresh zot registry preserved the tagged digests and
both subject edges. Both signatures verified offline and the chart, model
and release bytes matched. This covers the fixture graph only. Transparency
log verification, issuer policy and provider metadata remain untested.

## Private GHCR access

The [Actions canary](https://github.com/Robbie-Palmer/hq/actions/runs/52982091639)
created a public marker again. It stopped before publishing fixtures and
confirmed deletion. An owner classic token created a private package from
a local runner. The owner read the marker, anonymous access failed and a
second credential received HTTP 403. The private Helm, ModelKit and signed
release round trip into zot passed. A separate [publisher test](https://github.com/Robbie-Palmer/hq/pull/2532)
verified the archive hash and both offline signatures with an ephemeral
key. Both private packages returned HTTP 404 after cleanup.

On 1 January 2027 the [private Actions canary](https://github.com/Robbie-Palmer/hq/actions/runs/53179903940)
used the repository token after the owner granted write access. It checked
private visibility, pulled the expected marker bytes and added the
`actions-verified` tag to the same digest. Anonymous reads failed before
and after the write. The owner-bootstrapped package remains private.

Verify fork isolation before granting access to sensitive releases. The
marker test did not publish a signed archive with the workflow identity.

## Production gate

Keep the destructive Compose suite local. In isolated
private repositories run the permitted conformance cases and publish the
same multi-arch image, chart, ModelKit, bounded bundle, Cosign signature,
SBOM and attestation. Measure CI push and cold pull latency, request counts
and billed bytes. Race tag updates, deny an unauthorized pull, promote by
digest and expire a candidate sharing a released layer.

Export recursively plus a manifest of tags, ACLs, creation times, retention,
revocations and issuer policy. Restore into a different registry, reapply
access controls, compare every digest and subject edge, verify signatures
offline and pull as the deployment identity during simulated source loss.
Record missing metadata and recovery time against the consumer's target.
Keep the source until these checks pass. No custom gateway is justified.
