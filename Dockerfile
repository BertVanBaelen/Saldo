# syntax=docker/dockerfile:1
# Saldo add-on image for amd64 and arm64. The web app and the Go server are
# built on the build machine and cross-compiled, so no emulation is needed.
# The base images are pinned by digest (the multi-arch index); Dependabot's docker ecosystem keeps them current.

FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.27-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS server
ARG TARGETOS TARGETARCH
ARG VERSION=dev
WORKDIR /src/server
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" -o /out/saldo ./cmd/saldo

FROM alpine:3@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
ARG VERSION=dev
# poppler-utils: pdftotext reads the till receipts (1.2); the server starts it with a timeout and never through a shell.
RUN apk add --no-cache ca-certificates tzdata poppler-utils
COPY --from=server /out/saldo /usr/local/bin/saldo
COPY --from=web /src/web/dist /app/web

ENV SALDO_WEB_DIR=/app/web \
    SALDO_STATE_DIR=/data \
    TZ=Europe/Brussels
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/usr/local/bin/saldo", "healthcheck"]

LABEL org.opencontainers.image.title="Saldo" \
      org.opencontainers.image.description="Self-hosted budgeting and planning for your household" \
      org.opencontainers.image.source="https://github.com/BertVanBaelen/Saldo" \
      org.opencontainers.image.version="${VERSION}" \
      io.hass.type="addon" \
      io.hass.version="${VERSION}"

ENTRYPOINT ["/usr/local/bin/saldo"]
CMD ["serve"]