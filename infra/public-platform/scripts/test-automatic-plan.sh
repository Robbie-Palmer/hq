#!/usr/bin/env bash
set -euo pipefail

# Reproduce a resource entering shared state between review and deployment.
# Only Terraform's built-in provider and an isolated local state are involved.
guard="$PWD/scripts/check-automatic-plan.sh"
fixture="$(mktemp -d)"
trap 'rm -rf -- "$fixture"' EXIT
(
  cd "$fixture"
  export TF_DATA_DIR="$fixture/.terraform"
  echo 'resource "terraform_data" "site" {}' > main.tf
  terraform init -backend=false -input=false >/dev/null
  terraform plan -input=false -out=.planfile >/dev/null
  bash "$guard"

  echo 'resource "terraform_data" "concurrent" {}' > concurrent.tf
  terraform apply -auto-approve -input=false >/dev/null
  rm concurrent.tf
  terraform plan -input=false -out=.planfile >/dev/null
  terraform show -json .planfile | jq -e 'any(.resource_changes[];
    .address == "terraform_data.concurrent" and .change.actions == ["delete"]
  )' >/dev/null
  if bash "$guard" 2>/dev/null; then
    echo "Accepted deletion of a resource added after review." >&2
    exit 1
  fi
)

# Exercise invalid plans and error paths without printing plan contents.
function terraform() {
  [[ "$*" == "show -json .planfile" ]] || return 2
  printf '%s' "$TEST_PLAN"
  echo "private-marker" >&2
  return "${SHOW_EXIT:-0}"
}
export -f terraform

function check_result() {
  local expected="$1" actual=blocked output
  if output="$(TEST_PLAN="$2" SHOW_EXIT="${3:-0}" bash scripts/check-automatic-plan.sh 2>&1)"; then
    actual=allowed
  fi
  if [[ "$actual" != "$expected" || "$output" == *private-marker* ]]; then
    echo "Expected $expected, got $actual or leaked plan contents." >&2
    exit 1
  fi
}

safe='{
  "complete": true,
  "errored": false,
  "resource_changes": [
    {"change":{"actions":["update"]}},
    {"change":{"actions":["create"]}},
    {"change":{"actions":["read"]}},
    {"change":{"actions":["no-op"]}}
  ]
}'
check_result allowed "$safe"
check_result blocked "$safe" 1
check_result blocked "$safe $safe"
check_result blocked ""
check_result blocked "invalid private-marker"
check_result blocked '{}'
check_result blocked '{"complete":true,"errored":false,"resource_changes":{}}'
check_result blocked "$(jq '.complete = false' <<<"$safe")"
check_result blocked "$(jq '.errored = true' <<<"$safe")"
for actions in '["delete"]' '["create","delete"]' '["delete","create"]' '["forget"]' '["unknown"]' '[]' 'null'; do
  unsafe="$(jq --argjson actions "$actions" '
    .resource_changes += [{change: {actions: $actions, before: "private-marker"}}]
  ' <<<"$safe")"
  check_result blocked "$unsafe"
done
