FROM golang:1.26-alpine AS build

ARG SHELFBRIDGE_COMMIT=6551bc2464d76f4e119a229aa7168e26447e2604

RUN apk add --no-cache git
RUN git clone --filter=blob:none https://github.com/selmant/shelfbridge.git /src \
    && git -C /src checkout --detach "${SHELFBRIDGE_COMMIT}" \
    && test "$(git -C /src rev-parse HEAD)" = "${SHELFBRIDGE_COMMIT}"

WORKDIR /src
COPY english-only.patch /tmp/english-only.patch
COPY bindery-title.patch /tmp/bindery-title.patch
COPY reliability.patch /tmp/reliability.patch
RUN git apply --check /tmp/english-only.patch \
    && git apply /tmp/english-only.patch \
    && git apply --check /tmp/bindery-title.patch \
    && git apply /tmp/bindery-title.patch \
    && git apply --check /tmp/reliability.patch \
    && git apply /tmp/reliability.patch \
    && gofmt -w cmd/shelfbridge/main.go internal/config internal/download internal/sources \
    && go test ./internal/config ./internal/download ./internal/search ./internal/sources/libgen ./internal/torznab \
    && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /shelfbridge ./cmd/shelfbridge

FROM alpine:3.22
RUN apk add --no-cache ca-certificates
USER 65532:65532
COPY --from=build /shelfbridge /usr/local/bin/shelfbridge
EXPOSE 8787
ENTRYPOINT ["/usr/local/bin/shelfbridge"]
