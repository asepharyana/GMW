# syntax=docker/dockerfile:1
# Minimal multi-arch runtime: release.yml builds static musl binaries once per
# architecture, then stages them under ${TARGETARCH}/ for this buildx context.
FROM alpine:3.21 AS runtime

ARG TARGETARCH
ARG APP_VERSION=unknown

LABEL org.opencontainers.image.title="gmw" \
      org.opencontainers.image.version="${APP_VERSION}"

RUN apk add --no-cache ca-certificates \
    && addgroup -S gmw \
    && adduser -S -G gmw -h /app -s /sbin/nologin gmw

WORKDIR /app

COPY --chmod=0755 ${TARGETARCH}/gmw /usr/local/bin/gmw
COPY public /app/public
COPY resources /app/resources
COPY database /app/database
RUN mkdir -p /app/storage && chown -R gmw:gmw /app/storage

ENV SERVER_HOST=0.0.0.0 \
    SERVER_PORT=4001 \
    APP_ENV=production \
    LOG_CHANNEL=stderr \
    INERTIA_SSR=false

USER gmw
EXPOSE 4001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:4001/up"]

ENTRYPOINT ["/usr/local/bin/gmw"]
CMD ["serve"]
