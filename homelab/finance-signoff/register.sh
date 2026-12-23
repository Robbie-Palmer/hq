#!/usr/bin/env bash
set -euo pipefail
exec ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:19342:127.0.0.1:19342 pi@raspberrypi.tailaa0e46.ts.net \
  'sudo -n node /opt/finance-signoff/register.mjs'
