#!/usr/bin/env bash
set -euo pipefail

export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

context="${HOME_KUBE_CONTEXT:-colima-homelab-k3s}"
readonly namespace="media"
secret_file="${SHELFBRIDGE_SECRET_FILE:-$HOME/.local/share/homelab/k3s/media/shelfbridge.env}"
bindery_key_file="${BINDERY_API_KEY_FILE:-$HOME/.local/share/homelab/k3s/media/bindery-api-key}"
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

for command in kubectl openssl sed; do
  command -v "$command" >/dev/null 2>&1 || { echo "$command is required" >&2; exit 1; }
done

"$script_dir/require-kube-context.sh" "$context" home

if [[ ! -f "$secret_file" ]]; then
  install -d -m 0700 "$(dirname "$secret_file")"
  old_umask="$(umask)"
  umask 077
  printf 'API_KEY=%s\n' "$(openssl rand -hex 32)" > "$secret_file"
  umask "$old_umask"
  echo "Generated the ShelfBridge API key in $secret_file"
fi

chmod 600 "$secret_file"
api_key="$(sed -n 's/^API_KEY=//p' "$secret_file" | tail -1)"
[[ "$api_key" =~ ^[a-f0-9]{64}$ ]] || { echo "Invalid API_KEY in $secret_file" >&2; exit 1; }

if [[ ! -f "$bindery_key_file" ]]; then
  install -d -m 0700 "$(dirname "$bindery_key_file")"
  old_umask="$(umask)"
  umask 077
  openssl rand -hex 32 > "$bindery_key_file"
  umask "$old_umask"
  echo "Generated the Bindery bootstrap API key in $bindery_key_file"
fi
chmod 600 "$bindery_key_file"
bindery_key="$(tr -d '\n' < "$bindery_key_file")"
[[ "$bindery_key" =~ ^[a-f0-9]{64}$ ]] || { echo "Invalid Bindery API key" >&2; exit 1; }

kubectl --context "$context" create namespace "$namespace" \
  --dry-run=client --output=yaml \
  | kubectl --context "$context" apply --filename=- >/dev/null
printf '%s' "$api_key" \
  | kubectl --context "$context" --namespace "$namespace" create secret generic shelfbridge-api-key \
    --from-file=API_KEY=/dev/stdin \
    --dry-run=client --output=yaml \
  | kubectl --context "$context" --namespace "$namespace" apply --filename=- >/dev/null
printf '%s' "$bindery_key" \
  | kubectl --context "$context" --namespace "$namespace" create secret generic bindery-api-key \
    --from-file=BINDERY_API_KEY=/dev/stdin \
    --dry-run=client --output=yaml \
  | kubectl --context "$context" --namespace "$namespace" apply --filename=- >/dev/null

echo "ShelfBridge and Bindery API keys are present in Kubernetes."
