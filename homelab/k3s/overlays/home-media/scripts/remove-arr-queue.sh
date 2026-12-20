#!/bin/sh
set -eu

readonly port="$1"
readonly queue_id="$2"

case "$queue_id" in
  ''|*[!0-9]*)
    echo "Queue ID must be a positive integer." >&2
    exit 64
    ;;
  *)
    ;;
esac

if [ "$queue_id" -lt 1 ]; then
  echo "Queue ID must be a positive integer." >&2
  exit 64
fi

api_key="$(sed -n 's|.*<ApiKey>\([^<]*\)</ApiKey>.*|\1|p' /config/config.xml | head -n 1)"
if [ -z "$api_key" ]; then
  echo "ApiKey missing from /config/config.xml" >&2
  exit 1
fi

exec curl --fail --silent --show-error --connect-timeout 5 --max-time 20 \
  --noproxy '*' \
  --request DELETE \
  -H "X-Api-Key: $api_key" \
  "http://127.0.0.1:$port/api/v3/queue/$queue_id?removeFromDownloadClient=true&blocklist=true"
