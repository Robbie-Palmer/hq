#!/usr/bin/env bash
set -u
failures=0
for service in "Prowlarr:${PROWLARR_PORT:-9696}" "Sonarr:${SONARR_PORT:-8989}" "Radarr:${RADARR_PORT:-7878}"; do
  name="${service%%:*}"; port="${service##*:}"
  if curl -fsS "http://localhost:${port}/ping" >/dev/null 2>&1; then
    echo "${name} is healthy"
  else
    echo "${name}: FAILED health check"
    failures=$((failures + 1))
  fi
done
if curl -sS -o /dev/null "http://localhost:${QBITTORRENT_PORT:-8080}/api/v2/app/version" 2>/dev/null; then
  echo "qBittorrent is healthy"
else
  echo "qBittorrent: FAILED health check"
  failures=$((failures + 1))
fi
[ "$failures" -eq 0 ] || exit 1
