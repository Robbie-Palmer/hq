#!/bin/sh
set -eu

readonly port="$1"
readonly unknown_items_parameter="$2"
api_key="$(sed -n 's|.*<ApiKey>\([^<]*\)</ApiKey>.*|\1|p' /config/config.xml | head -n 1)"

if [ -z "$api_key" ]; then
  echo "ApiKey missing from /config/config.xml" >&2
  exit 1
fi

exec curl --fail --silent --show-error --connect-timeout 5 --max-time 20 \
  --noproxy '*' \
  -H "X-Api-Key: $api_key" \
  "http://127.0.0.1:$port/api/v3/queue?pageSize=10000&$unknown_items_parameter=true"
