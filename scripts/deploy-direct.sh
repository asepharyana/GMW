#!/usr/bin/env bash
set -euo pipefail

# deploy-direct.sh — unpack CI-built Rust binary + Vite assets and restart systemd units
# Usage:
#   bash scripts/deploy-direct.sh <sha> [artifact.tar.gz]

DEPLOY_REF="${1:-main}"
ARTIFACT_TAR="${2:-}"
INSTALL_ROOT="/opt/gmw"
RELEASES_DIR="$INSTALL_ROOT/releases"
CURRENT_LINK="$INSTALL_ROOT/current"
KEEP_RELEASES="${KEEP_RELEASES:-2}"
SHORT_SHA="${DEPLOY_REF:0:8}"
RELEASE_DIR="$RELEASES_DIR/$SHORT_SHA"
DEPLOY_LOCK="/run/gmw-deploy.lock"

log() { echo "[deploy] $*"; }

cleanup_deploy_lock() {
  sudo rm -f "$DEPLOY_LOCK" 2>/dev/null || true
}
trap cleanup_deploy_lock EXIT

if [ -n "$ARTIFACT_TAR" ] && [ -f "$ARTIFACT_TAR" ]; then
  log "Unpacking CI release artifact into $RELEASE_DIR"
  sudo rm -rf "$RELEASE_DIR"
  sudo mkdir -p "$RELEASE_DIR"
  sudo tar -xzf "$ARTIFACT_TAR" -C "$RELEASE_DIR"
  sudo chmod +x "$RELEASE_DIR/gmw"
else
  echo "FATAL: CI artifact tarball is required: deploy-direct.sh <sha> <artifact.tar.gz>" >&2
  exit 1
fi

log "Installing systemd units"
for unit in gmw gmw-reverb; do
  sudo cp "$RELEASE_DIR/infra/systemd/$unit.service" "/etc/systemd/system/$unit.service"
done
sudo systemctl daemon-reload

log "Switching $CURRENT_LINK -> $RELEASE_DIR"
sudo ln -sfn "$RELEASE_DIR" "$CURRENT_LINK"
sudo chown -R gmw:gmw "$RELEASE_DIR"
sudo chown -h gmw:gmw "$CURRENT_LINK"
sudo rm -f "$ARTIFACT_TAR"

log "Running idempotent database migrations"
sudo -u gmw /usr/local/bin/bws-exec gmw "$CURRENT_LINK/gmw" migrate --force

log "Enabling and restarting services"
sudo touch "$DEPLOY_LOCK"
sudo systemctl enable gmw gmw-reverb
sudo systemctl restart gmw gmw-reverb

# Retire legacy Node/monorepo units & wrapper scripts
sudo systemctl disable --now gmw-backend gmw-frontend gmw-proxy gmw-discord-gateway gmw-discord-gateway-worker 2>/dev/null || true
sudo rm -f /etc/systemd/system/gmw-backend.service \
           /etc/systemd/system/gmw-frontend.service \
           /etc/systemd/system/gmw-proxy.service \
           /etc/systemd/system/gmw-discord-gateway.service \
           /etc/systemd/system/gmw-discord-gateway-worker.service \
           /opt/gmw/bin/gmw-backend \
           /opt/gmw/bin/gmw-frontend \
           /opt/gmw/bin/gmw-proxy \
           /opt/gmw/bin/gmw-discord-gateway \
           /opt/gmw/bin/gmw-discord-gateway-worker
sudo systemctl daemon-reload

check_http() {
  local label="$1" url="$2" code
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url") || code=000
  echo "  $label ($url) -> $code"
  [ "$code" = "200" ]
}

check_surfaces() {
  local http_ok=1
  local origin="gmw.asepharyana.my.id"
  check_http "health"     "http://127.0.0.1:4001/api/health"     || http_ok=0
  check_http "dashboard"  "http://127.0.0.1:4001/dashboard"      || http_ok=0
  check_http "public/api"    "https://$origin/api/health"              || http_ok=0
  check_http "public/mod"    "https://$origin/moderation"              || http_ok=0
  check_http "public/imphnen" "https://imphnen.asepharyana.my.id/api/health" || http_ok=0
  return $((1 - http_ok))
}

UNITS="gmw gmw-reverb"
STABLE_POLLS=3
end=$((SECONDS+90))
streak=0
while [ $SECONDS -lt $end ]; do
  ok=1
  for u in $UNITS; do
    state=$(sudo systemctl is-active "$u" 2>/dev/null || echo inactive)
    if [ "$state" != "active" ]; then
      ok=0
      break
    fi
  done
  if [ $ok -eq 1 ] && ! check_surfaces >/dev/null 2>&1; then
    ok=0
  fi
  if [ $ok -eq 1 ]; then
    streak=$((streak+1))
    if [ $streak -ge $STABLE_POLLS ]; then
      break
    fi
  else
    streak=0
  fi
  sleep 2
done

if [ $streak -lt $STABLE_POLLS ]; then
  echo "::error::Services failed to stay active and answering" >&2
  check_surfaces || true
  exit 1
fi

log "Checking HTTP surfaces"
check_surfaces

cleanup_deploy_lock

log "Pruning old releases (keeping live + 1 rollback)"
LIVE_SHA="$(basename "$(readlink -f "$CURRENT_LINK")")"
mapfile -t KEEP < <(
  ls -1dt "$RELEASES_DIR"/*/ 2>/dev/null \
    | while read -r d; do printf '%s\t%s\n' "$(stat -c %Y "$d")" "$(basename "$d")"; done \
    | sort -rn \
    | cut -f2 \
    | while read -r name; do
        [ "$name" = "$LIVE_SHA" ] && continue
        printf '%s\n' "$name"
      done \
    | head -n "$((KEEP_RELEASES - 1))"
)

for d in "$RELEASES_DIR"/*/; do
  [ -d "$d" ] || continue
  name="$(basename "$d")"
  [ "$name" = "$LIVE_SHA" ] && continue
  if printf '%s\n' "${KEEP[@]:-}" | grep -qx "$name"; then
    continue
  fi
  sudo rm -rf "$d"
done

log "Deployment complete: $SHORT_SHA"
