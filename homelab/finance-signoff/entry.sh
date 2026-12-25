#!/usr/bin/env bash
# Run only from the administrator-installed directory, with no caller arguments.
set -euo pipefail
umask 077
cd /opt/finance-signoff
export PATH=/opt/finance-signoff/node/bin:/run/current-system/sw/bin:/usr/bin:/bin
unset NODE_OPTIONS NODE_PATH GIT_DIR GIT_WORK_TREE DOCKER_HOST DOCKER_CONTEXT
if [[ -f vector.pem ]]; then
  ulimit -f 131072
  exec flock -n run.lock node vector.mjs
fi
exec node pi.mjs
