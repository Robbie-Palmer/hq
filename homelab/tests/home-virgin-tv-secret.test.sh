#!/usr/bin/env bash

set -euo pipefail

homelab_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
source_script="${homelab_root}/scripts/install-home-virgin-tv-secret.sh"
fixture_root="$(mktemp -d)"
fixture_bin="${fixture_root}/bin"
expected_kubeconfig="${fixture_root}/home.kubeconfig"
trap 'rm -rf -- "${fixture_root}"' EXIT

bash -n "${source_script}"
shellcheck "$0" "${source_script}"

mkdir -p "${fixture_bin}"
cp "${source_script}" "${fixture_bin}/install-home-virgin-tv-secret.sh"

cat >"${fixture_bin}/require-kube-context.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

[[ "${KUBECONFIG:-}" == "${EXPECTED_KUBECONFIG}" ]]
[[ "$1" == "expected-home-context" ]]
[[ "$2" == "home" ]]
EOF

cat >"${fixture_bin}/kubectl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

if [[ "$*" == *" apply --filename -"* ]]; then
  cat >/dev/null
else
  cat >/dev/null || true
  printf '{}\n'
fi
EOF

chmod +x "${fixture_bin}"/*
printf 'test-refresh-token\n' \
  | PATH="${fixture_bin}:${PATH}" \
    EXPECTED_KUBECONFIG="${expected_kubeconfig}" \
    HOME_KUBECONFIG="${expected_kubeconfig}" \
    HOME_KUBE_CONTEXT=expected-home-context \
      "${fixture_bin}/install-home-virgin-tv-secret.sh" >/dev/null
