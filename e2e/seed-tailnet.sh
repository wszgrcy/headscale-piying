#!/usr/bin/env bash
# Seed real tailnet devices for the e2e suite.
#
# The Devices graph renders the tailnet, so the e2e backend must have nodes.
# Nodes can only enter a tailnet through a real client registration: headscale
# builds a node from the client's registration request (the CLI/REST register
# path needs a live auth-cache session produced by a connecting client), so we
# run real tailscale clients against the headscale control server.
#
# Keep E2E_DEVICES < 3: the seed policy is * -> *:*, and headscale-piying
# collapses >=3 fully-connected devices into one clique node, which would make
# the device node count in the test depend on merge rules instead of the seed.
#
# Env: HS_BIN, HS_CONFIG, HEADSCALE_API, E2E_API_KEY, E2E_DEVICES.
set -euo pipefail

HS=${HS_BIN:-./headscale}
CFG=${HS_CONFIG:-config.yaml}
API=${HEADSCALE_API:-http://127.0.0.1:8080}
KEY=${E2E_API_KEY:?E2E_API_KEY is not set}
DEVICES=${E2E_DEVICES:-2}

# headscale resolves config paths (unix_socket!) relative to the current directory, so run the
# CLI from the directory the server was started in (the CI apikey step uses working-directory for this)
CFG_DIR=$(cd "$(dirname "$CFG")" && pwd)
cd "$CFG_DIR"
CFG=$(basename "$CFG")
HS=$(basename "$HS")
[ -x "$CFG_DIR/$HS" ] && HS="$CFG_DIR/$HS" || { echo "headscale binary not found at $CFG_DIR/$HS"; exit 1; }

# preauth keys are keyed by user ID, not by name
USER_ID=$("$HS" -c "$CFG" users list --output json | jq -r '.[] | select(.name=="alice") | .id')
case "$USER_ID" in
  "" | null) echo "user alice not found in headscale"; exit 1 ;;
esac

# reusable so one key can register all the seeded clients
PREAUTH=$("$HS" -c "$CFG" preauthkeys create --user "$USER_ID" --reusable -e 1h --output json | jq -r .key)
[ -n "$PREAUTH" ] && [ "$PREAUTH" != null ] || { echo "preauth key creation failed"; exit 1; }

# the install script starts a system tailscaled; per-instance sockets let
# several clients register on one runner
sudo systemctl stop tailscaled 2>/dev/null || true

for i in $(seq 1 "$DEVICES"); do
  dir=/tmp/ts-e2e-$i
  sock=$dir/ts.sock
  mkdir -p "$dir"
  sudo tailscaled --tun=userspace-networking --statedir="$dir" --socket="$sock" >"$dir/tailscaled.log" 2>&1 &
  for _ in $(seq 1 20); do
    [ -S "$sock" ] && break
    sleep 0.5
  done
  sudo tailscale --socket="$sock" up \
    --login-server="$API" \
    --auth-key="$PREAUTH" \
    --hostname="e2e-dev$i" \
    --timeout=90s
  echo "registered e2e-dev$i"
done

# headscale writes the node rows after the noise handshake completes
for _ in $(seq 1 40); do
  n=$(curl -s -H "Authorization: Bearer $KEY" "$API/api/v1/node" | jq '.nodes | length')
  if [ "${n:-0}" -ge "$DEVICES" ]; then
    echo "tailnet seeded: $n devices"
    exit 0
  fi
  sleep 2
done

echo "tailnet seeding timed out (got ${n:-0} devices, expected $DEVICES)"
for i in $(seq 1 "$DEVICES"); do
  echo "--- /tmp/ts-e2e-$i/tailscaled.log"
  cat "/tmp/ts-e2e-$i/tailscaled.log" || true
done
exit 1
