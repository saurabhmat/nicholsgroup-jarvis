#!/bin/bash
# Manual smoke test of the bridge image (T-392). NOT part of `pnpm test`; run it by hand when the image changes.
# Needs Docker and about 3 GB of free disk. Uses NO Signal account: it never links and never registers.
# It builds the image once, starts it with synthetic variables on 127.0.0.1 only, checks /healthz, the user the
# processes run as, the owner of the files under /data, a stop within 10 seconds, a second start on the same
# directory, and a start with no company (no signal-cli). Then it removes what it made (image, containers,
# temporary directory, build cache). It never prunes anything else and never touches other images or containers.
# usage: bash services/signal-bridge/scripts/smoke.sh   (from the repository root)
set -eu

TAG=signal-bridge-test:t392
NAME=signal-bridge-smoke
PORT_HOST=18080
TMP=$(mktemp -d)
log() { printf '%s\n' "$*"; }
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  # the files under data belong to the service user (uid 10001), so they are removed from inside the image
  docker run --rm --entrypoint find -v "$TMP:/t" "$TAG" /t/data -mindepth 1 -delete >/dev/null 2>&1 || true
  docker image rm "$TAG" >/dev/null 2>&1 || true
  rmdir "$TMP/data" "$TMP" >/dev/null 2>&1 || true
}
trap cleanup EXIT

avail_kb=$(df --output=avail / | tail -1 | tr -d ' ')
if [ "$avail_kb" -lt 3145728 ]; then log "less than 3 GB free: not building"; exit 1; fi
log "free before: $(df -h / | tail -1 | awk '{print $4}') ($avail_kb KB)"

docker build -f services/signal-bridge/Dockerfile -t "$TAG" .
docker image inspect "$TAG" --format 'image size: {{.Size}} bytes'

secret() { openssl rand -base64 32 | tr '+/' '-_' | tr -d '='; }
health() { node -e "fetch('http://127.0.0.1:${PORT_HOST}/healthz').then(async r=>{console.log(r.status, await r.text());process.exit(r.status===200?0:1)}).catch(()=>process.exit(1))"; }
wait_health() { for _ in $(seq 1 60); do if health >/dev/null 2>&1; then return 0; fi; sleep 2; done; return 1; }

mkdir -p "$TMP/data"
start() { # $1 = SIGNAL_LANES
  docker run -d --name "$NAME" --memory=1200m -p "127.0.0.1:${PORT_HOST}:8080" -v "$TMP/data:/data" \
    -e PORT=8080 -e SIGNAL_LANES="$1" -e SIGNAL_BRIDGE_ID=bridge-test -e PORTAL_ORIGIN=https://portal.example.test \
    -e SIGNAL_LANE_AA_TO_BRIDGE="$(secret)" -e SIGNAL_LANE_AA_FROM_BRIDGE="$(secret)" "$TAG" >/dev/null
}

log "--- start with company AA"
start AA
wait_health && log "healthz: $(health)"
docker top "$NAME" -eo user,pid,args | cut -c1-110
sleep 30 # signal-cli must stay up: a refused flag makes it exit at once and the relay then gives up after 5 restarts
docker top "$NAME" -eo user,pid,args | cut -c1-110
log "signal-cli check: $(docker exec "$NAME" node -e "fetch('http://127.0.0.1:7583/api/v1/check').then(r=>console.log(r.status)).catch(e=>console.log('no answer'))")"
log "files under /data (owner uid:gid mode name):"
docker exec "$NAME" find /data -maxdepth 2 -printf '%U:%G %m %p\n'
log "container log lines: $(docker logs "$NAME" 2>&1 | wc -l); signal-cli lines or errors:"
docker logs "$NAME" 2>&1 | cut -c1-200 | head -20
t0=$(date +%s%N); docker stop "$NAME" >/dev/null; log "stop took $(( ($(date +%s%N) - t0) / 1000000 )) ms; exit code $(docker inspect "$NAME" --format '{{.State.ExitCode}}')"
docker rm "$NAME" >/dev/null

log "--- second start on the same directory"
start AA
wait_health && log "healthz: $(health)"
docker rm -f "$NAME" >/dev/null

log "--- start with no company"
start ""
wait_health && log "healthz: $(health)"
docker top "$NAME" -eo user,pid,args
docker rm -f "$NAME" >/dev/null

cleanup
trap - EXIT
docker builder prune -f >/dev/null
log "free after: $(df -h / | tail -1 | awk '{print $4}') ($(df --output=avail / | tail -1 | tr -d ' ') KB)"
