# Mac mini services

Use `mise //shell/apps/mac-mini:status` for Jellyfin and the `sb-` and
`media-` tasks for SilverBullet and media automation. Existing
`//homelab` commands forward to these tasks.

## Switching an existing Mac

Before updating the checkout, stop the launch agents and Compose stacks in
use and back up the service directories. Installed agents refer to the old
script paths until reinstalled.

After updating, transfer each private `.env` and local `data` directory
from `homelab/hosts/mac-mini/<service>/` to the matching directory here.
Keep ownership and permissions intact. Check absolute paths in the local
configuration. If both locations already contain state, reconcile them
before starting anything. The startup checks reject separate legacy state.
Both locations remain ignored by Git.

Run the bootstrap task for each service in use to reinstall its launch
agent. Jellyfin uses `bootstrap`, SilverBullet uses `sb-bootstrap` (including
Tailscale Serve), and media automation uses `media-bootstrap`. Reinstall
the Virgin TV tunnel with `bash shell/apps/mac-mini/virgin-tv-remote/scripts/install-tunnel.sh`
from the repository root if that agent is installed. Verify service health
and media mounts before removing any backups.
