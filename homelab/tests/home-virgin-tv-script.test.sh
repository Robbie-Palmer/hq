#!/usr/bin/env bash
set -euo pipefail

homelab_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
script="${homelab_root}/scripts/home-virgin-tv.sh"
fixture_root=$(mktemp -d)
fixture_bin="${fixture_root}/bin"
trap 'rm -rf -- "${fixture_root}"' EXIT

mkdir -p "${fixture_bin}"
cat >"${fixture_bin}/kubectl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == "kustomize" ]]; then
  cp "$2/kustomization.yaml" "${KUSTOMIZATION_CAPTURE}"
fi
EOF
cat >"${fixture_bin}/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '{"connected":true,"credential_source":"%s"}\n' "${CREDENTIAL_SOURCE}"
EOF
chmod +x "${fixture_bin}/kubectl" "${fixture_bin}/curl"

fixture_path="${fixture_bin}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
for tag in 20261221 null; do
  capture="${fixture_root}/${tag}.yaml"
  PATH="${fixture_path}" \
  VIRGIN_TV_IMAGE_TAG="${tag}" \
  KUSTOMIZATION_CAPTURE="${capture}" \
    "${script}" render >/dev/null
  grep -Fq "newTag: '${tag}'" "${capture}"
done

restart_output=$(PATH="${fixture_path}" CREDENTIAL_SOURCE=seed "${script}" restart)
grep -Fq "reconnected with its seed credential" <<<"${restart_output}"

PATH="${fixture_path}" CREDENTIAL_SOURCE=volume \
  "${script}" verify-volume-credential >/dev/null
if PATH="${fixture_path}" CREDENTIAL_SOURCE=seed \
  "${script}" verify-volume-credential >/dev/null 2>&1; then
  echo "Expected the volume credential check to reject the seed credential" >&2
  exit 1
fi
