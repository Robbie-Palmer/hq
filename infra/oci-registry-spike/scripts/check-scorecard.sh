#!/usr/bin/env bash
set -euo pipefail

scorecard="${1:?Pass a scorecard JSON path}"
jq --exit-status '
  (.requirements | length) as $requirementCount |
  .schemaVersion == 1 and
  .ticket == "pep-oci-registry-implementation-spike" and
  .recommendation.decision == "reuse" and
  .recommendation.customGateway == false and
  (.requirements | length >= 15) and
  (.implementations | length == 2) and
  (all(.implementations[];
    (.id == "zot" or .id == "distribution") and
    (.measurements.imageBytes > 0) and
    (.results | length == $requirementCount)
  )) and
  .liveR2.status == "not_run"
' "$scorecard" >/dev/null


jq --exit-status '
  .monthly as $m |
  .providers as $p |
  def total($key): [$m.classes[][$key]] | add;
  def zot($rate):
    (((total("stored") * 1073741824 / 1e9 | ceil) * $rate +
      ($m.r2ClassA / 1e6 | ceil) * 4.50 +
      ($m.r2ClassB / 1e6 | ceil) * 0.36 +
      $m.hostIncludingTransfer) * 100 | round) / 100;
  (.scoreOrder | length) as $dimensions |
  .ticket == "pep-oci-registry-provider-comparison" and
  ($dimensions == 7) and
  (all($p[]; (.scores | length) == $dimensions and
    all(.scores[]; . == 1 or . == 2 or . == 3))) and
  ($m.publicStored <= 50 and total("publicPull") <= 500) and
  ($p.ecr.serviceUsd == (total("stored") - $m.publicStored) * 0.10 + total("privatePull") * 0.09) and
  ($p.googleArtifactRegistry.serviceUsd == total("stored") * 0.10 +
    (total("privatePull") + total("publicPull")) * 0.12) and
  ($p.zotR2.storageAndRequestsUsd + $m.hostIncludingTransfer == zot(0.015)) and
  ($p.zotR2.serviceUsd == zot(0.015)) and
  ($p.zotR2.afterRateChangeUsd == zot(0.0185))
' "$(dirname "$0")/../evidence/providers.json" >/dev/null
