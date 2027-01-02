set -euo pipefail

test "$(hostname)" = vector-development

case "${SSH_ORIGINAL_COMMAND:-}" in
  health)
    systemctl is-active --quiet NetworkManager.service
    systemctl is-active --quiet tailscaled.service
    systemctl is-active --quiet k3s.service
    systemctl is-active --quiet vector-development-fan-curve.service
    echo "Vector is healthy"
    ;;
  shutdown)
    systemctl poweroff
    echo "Vector shutdown requested"
    ;;
  *)
    echo "only health and shutdown are available" >&2
    exit 64
    ;;
esac
