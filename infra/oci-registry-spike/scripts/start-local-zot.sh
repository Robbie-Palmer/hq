openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 \
  -subj /CN=localhost -addext 'subjectAltName=IP:127.0.0.1' \
  -keyout "$work/server.key" -out "$work/server.crt"
jq 'del(.storage.storageDriver,.http.auth,.http.accessControl) |
  .http.tls = {cert: "/etc/zot/server.crt", key: "/etc/zot/server.key"}' \
  config/zot.json > "$work/config.json"
container=$(docker create -p 127.0.0.1::5000 "$ZOT_IMAGE")
docker cp "$work/." "$container:/etc/zot/"
docker start "$container" >/dev/null
endpoint=$(docker port "$container" 5000/tcp)
curl -fsS --cacert "$work/server.crt" --retry 3 --retry-all-errors "https://$endpoint/v2/" >/dev/null
