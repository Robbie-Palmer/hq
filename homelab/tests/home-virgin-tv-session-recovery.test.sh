#!/usr/bin/env bash
set -euo pipefail

homelab_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
source_script=${homelab_root}/scripts/recover-home-virgin-tv-session.sh
fixture_root=$(mktemp -d)
fixture_bin=${fixture_root}/bin
capture=${fixture_root}/capture
trap 'rm -rf -- "${fixture_root}"' EXIT

bash -n "${source_script}"
shellcheck "$0" "${source_script}"

mkdir -p "${fixture_bin}"
cat >"${fixture_bin}/pass-cli" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case ${1:-} in
  info)
    exit 0
    ;;
  run)
    [[ ${VIRGIN_TV_USERNAME} == 'pass://Test/Account/username' ]]
    [[ ${VIRGIN_TV_PASSWORD} == 'pass://Test/Account/password' ]]
    shift
    [[ ${1:-} == -- ]]
    shift
    export VIRGIN_TV_USERNAME=viewer@example.com
    export VIRGIN_TV_PASSWORD='correct horse'
    exec "$@"
    ;;
  *)
    exit 2
    ;;
esac
EOF
cat >"${fixture_bin}/uv" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ ${VIRGIN_TV_USERNAME} == viewer@example.com ]]
[[ ${VIRGIN_TV_PASSWORD} == 'correct horse' ]]
printf '%s\n' "$*" >"${CAPTURE}"
EOF
chmod +x "${fixture_bin}/pass-cli" "${fixture_bin}/uv"

PATH="${fixture_bin}:/usr/bin:/bin" \
VIRGIN_TV_PASS_URI='pass://Test/Account' \
CAPTURE="${capture}" \
  "${source_script}"

grep -Fq -- "--no-build --script ${homelab_root}/scripts/recover_virgin_tv_session.py recover" \
  "${capture}"

if PATH="${fixture_bin}:/usr/bin:/bin" \
  VIRGIN_TV_USERNAME='pass://Test/Account/username' \
  VIRGIN_TV_PASSWORD='pass://Test/Account/password' \
  "${source_script}" --resolved >/dev/null 2>&1; then
  echo "Expected unresolved Proton Pass references to be rejected" >&2
  exit 1
fi
