#!/usr/bin/env bash
set -euo pipefail

homelab_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
source_script=${homelab_root}/scripts/store-home-virgin-tv-credentials.sh
fixture_root=$(mktemp -d)
fixture_bin=${fixture_root}/bin
capture=${fixture_root}/capture
trap 'rm -rf -- "${fixture_root}"' EXIT

bash -n "${source_script}"
shellcheck "$0" "${source_script}"

mkdir -p "${fixture_bin}" "${capture}"
cat >"${fixture_bin}/doppler" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ ${1:-} == secrets ]]
[[ ${2:-} == set ]]
secret_name=${3:-}
shift 3
expected=(
  --project test-virgin-tv
  --config test-prd
  --visibility masked
  --no-interactive
)
for expected_argument in "${expected[@]}"; do
  [[ ${1:-} == "${expected_argument}" ]]
  shift
done
[[ $# -eq 0 ]]
cat >"${CAPTURE}/${secret_name}"
EOF
chmod +x "${fixture_bin}/doppler"

printf '%s\n%s\n' viewer@example.com 'correct horse' | \
  PATH="${fixture_bin}:/usr/bin:/bin" \
  VIRGIN_TV_DOPPLER_PROJECT=test-virgin-tv \
  VIRGIN_TV_DOPPLER_CONFIG=test-prd \
  CAPTURE="${capture}" \
  "${source_script}" >/dev/null

[[ $(<"${capture}/VIRGIN_TV_USERNAME") == viewer@example.com ]]
[[ $(<"${capture}/VIRGIN_TV_PASSWORD") == 'correct horse' ]]

rm -f -- "${capture}/VIRGIN_TV_USERNAME" "${capture}/VIRGIN_TV_PASSWORD"
if printf '\npassword\n' | \
  PATH="${fixture_bin}:/usr/bin:/bin" \
  VIRGIN_TV_DOPPLER_PROJECT=test-virgin-tv \
  VIRGIN_TV_DOPPLER_CONFIG=test-prd \
  CAPTURE="${capture}" \
  "${source_script}" >/dev/null 2>&1; then
  echo "Expected an empty username to be rejected" >&2
  exit 1
fi
[[ ! -e ${capture}/VIRGIN_TV_USERNAME ]]
[[ ! -e ${capture}/VIRGIN_TV_PASSWORD ]]
