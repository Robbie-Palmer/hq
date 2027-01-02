#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repository_root="$(git -C "$project_root" rev-parse --show-toplevel)"
cd "$project_root"
source versions.env
mode="${1:?Pass format, lint, or test}"

case "$mode" in
  format)
    for config in config/zot.json config/zot-gc.json evidence/scorecard.json; do
      temporary=".$(basename "$config").formatted.tmp"
      jq --indent 2 . "$config" > "$temporary"
      cmp "$config" "$temporary"
      rm "$temporary"
    done
    git -C "$repository_root" diff --check -- infra/oci-registry-spike .mise.toml
    ;;
  lint)
    find scripts -type f -name '*.sh' -print0 | xargs -0 -n1 bash -n
    jq --exit-status . config/zot.json config/zot-gc.json evidence/scorecard.json >/dev/null
    docker compose --env-file versions.env config --quiet
    ;;
  test)
    bash scripts/test-flux-recovery.sh
    grep -Eq '^FROM scratch$' fixtures/container/Dockerfile
    grep -Eq '^CONFORMANCE_COMMIT=[0-9a-f]{40}$' versions.env
    runtime_dockerfiles=(
      conformance.Dockerfile
      distribution.Dockerfile
      fixtures/container/Dockerfile
      zot-gc.Dockerfile
      zot.Dockerfile
    )
    for dockerfile in "${runtime_dockerfiles[@]}"; do
      grep -Eq '^USER 65532:65532$' "$dockerfile" || {
        echo "$dockerfile must set the final image to UID/GID 65532" >&2
        exit 1
      }
    done
    sensitive_dockerfiles=(distribution.Dockerfile zot-gc.Dockerfile zot.Dockerfile)
    for dockerfile in "${sensitive_dockerfiles[@]}"; do
      [[ "$(grep -Ec '^COPY --chown=0:65532 --chmod=0440 (config/|\.state/auth/htpasswd)' "$dockerfile")" == "2" ]] || {
        echo "$dockerfile must make its config and htpasswd root-owned and group-read-only" >&2
        exit 1
      }
    done
    if grep -Eqi '(password|secret)[[:space:]]*=[[:space:]]*[^$<{[:space:]]+' versions.env; then
      echo "versions.env must not contain credentials" >&2
      exit 1
    fi
    for role in builder release replacement; do
      jq -n --arg role "$role" --arg image "$COSIGN_IMAGE" \
        --argjson digests "$(jq -cn --arg role "$role" --arg pin "${ZOT_IMAGE#*@}" \
          'if $role == "builder" then [$pin, $pin] else [$pin] end')" \
        -f scripts/flux-signer.jq | jq -e --arg role "$role" '
          .spec | .automountServiceAccountToken == false and
          .restartPolicy == "Never" and
          .volumes[0].emptyDir.medium == "Memory" and
          (.volumes | length == 2) and
          .volumes[1].configMap.name == (if $role == "builder" then "registry-ca" else "builder-trust" end) and
          [.initContainers[].name] == (if $role == "builder"
            then ["generate", "sign-0", "sign-1"]
            else ["verify-builder", "generate", "sign-0"] end) and
          .containers[0].args[0] == "public-key"
        ' >/dev/null
    done
    image_variables=(COSIGN_IMAGE LOCALSTACK_IMAGE ZOT_IMAGE ZOT_PREVIOUS_IMAGE DISTRIBUTION_IMAGE DISTRIBUTION_PREVIOUS_IMAGE HTTPD_IMAGE CONFORMANCE_BUILDER_IMAGE)
    for variable in "${image_variables[@]}"; do
      value="${!variable}"
      [[ "$value" == *@sha256:* ]] || {
        echo "$variable is not digest-pinned" >&2
        exit 1
      }
    done
    jq --exit-status '
      .schemaVersion == 1 and
      (.implementations | length == 2) and
      ([.implementations[].id] | sort == ["distribution", "zot"])
    ' evidence/scorecard.json >/dev/null
    ;;
  *)
    echo "Unknown check mode: $mode" >&2
    exit 2
    ;;
esac

