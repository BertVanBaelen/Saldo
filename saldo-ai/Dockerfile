# syntax=docker/dockerfile:1
# Saldo AI add-on image for amd64 and arm64. Build it from the repository root:
#   docker build -f saldo-ai/Dockerfile .
# The Go gateway is cross-compiled on the build machine, so no emulation is needed.
# The base images are the ones of the root Dockerfile, pinned by digest (the multi-arch index);
# Dependabot's docker ecosystem keeps them current.

FROM --platform=$BUILDPLATFORM golang:1.27-alpine@sha256:116c17d8c68fa18fe4d06e6701246279c4640780f2b45d91282fa33b3bc8e3b1 AS server
ARG TARGETOS TARGETARCH
ARG VERSION=dev
WORKDIR /src/server
# The gateway uses the standard library only, so there is no module to download first.
COPY server/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" -o /out/saldo-ai ./cmd/saldo-ai

FROM alpine:3@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
ARG VERSION=dev
# ca-certificates: https to the provider. tzdata: the daily cap starts a new day at local midnight.
RUN apk add --no-cache ca-certificates tzdata
COPY --from=server /out/saldo-ai /usr/local/bin/saldo-ai

ENV TZ=Europe/Brussels
EXPOSE 8099
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/usr/local/bin/saldo-ai", "healthcheck"]

LABEL org.opencontainers.image.title="Saldo AI" \
      org.opencontainers.image.description="Category suggestions for Saldo through an AI provider of your choice" \
      org.opencontainers.image.source="https://github.com/BertVanBaelen/Saldo" \
      org.opencontainers.image.version="${VERSION}" \
      io.hass.type="addon" \
      io.hass.version="${VERSION}"

ENTRYPOINT ["/usr/local/bin/saldo-ai"]
CMD ["serve"]
