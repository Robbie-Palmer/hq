#!/usr/bin/env bash
set -euo pipefail
umask 077
plan=.terraform/inbox-signal.tfplan
case "${1:-}" in
  plan)
    terraform plan -input=false -no-color -out="$plan" \
      -target='doppler_config.inbox_signal["ops_inbox_signal_production"]' \
      -target='doppler_config.inbox_signal["ops_inbox_signal_deploy"]'
    ;;
  apply)
    terraform show -json "$plan" | jq -e '
      [.resource_changes[] | select(.change.actions != ["no-op"] or .change.importing)] as $changes |
      ($changes | length > 0) and all($changes[];
        .change.actions == ["no-op"] and .change.importing and .name == "inbox_signal" and
        .type == "doppler_config" and .change.after.project == "personal-site" and
        .change.after.inheritable == false and .change.after.environment == "ops" and
        (.change.after.name == "ops_inbox_signal_production" or .change.after.name == "ops_inbox_signal_deploy"))
    ' >/dev/null || { echo "Refusing unexpected account changes." >&2; exit 1; }
    terraform apply -input=false -no-color "$plan"
    rm -f "$plan"
    ;;
  *) exit 2 ;;
esac
