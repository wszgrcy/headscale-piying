#!/usr/bin/env bash
# Seed real tailnet devices for the e2e suite.
#
# The Devices graph renders the tailnet, so the e2e backend must have nodes.
# Nodes can only enter a tailnet through a real client registration: headscale
# builds a node from the client's registration request (the CLI/REST register
# path needs a live auth-cache session produced by a connecting client), so we
# run real tailscale clients against the headscale control server.
#
# The seeded tailnet is part of the test fixture, not incidental data. Specs assert exact device names
# (dev:laptop-alice / dev:bob-laptop), the tag:web expansion (web1/web2), and headscale evaluates
# policy `tests` against the live tailnet: a user alias that resolves to no device makes
# POST /api/v1/policy/check answer 400 ("destination resolved to no IP addresses"). So the hostnames,
# owners and tags below are the contract the tests are written against, and the script asserts them.
#
#   laptop-alice  alice@   untagged  (device view / focus / user-alias specs)
#   bob-laptop    bob@     untagged  (focus, the tests-check spec)
#   web1, web2    tag:web  tagged    (alias copy-expanded-devices spec)
#
# A tagged preauth key lands its node under headscale's built-in `tagged-devices` user, which keeps
# `alice@` expanding to exactly one device so the device-view edge counts stay deterministic.
#
# Env: HS_BIN, HS_CONFIG, HEADSCALE_API, E2E_API_KEY, E2E_DEVICE_SPEC.
set -euo pipefail

HS=${HS_BIN:-./headscale}
CFG=${HS_CONFIG:-config.yaml}
API=${HEADSCALE_API:-http://127.0.0.1:8080}
KEY=${E2E_API_KEY:?E2E_API_KEY is not set}
command -v jq > /dev/null || { echo "jq is required to read headscale's JSON output"; exit 1; }
# one space-separated "<hostname>:<user>[:<tag>...]" per device; cut -d: -f3- keeps a tag's own colon
DEVICE_SPEC=${E2E_DEVICE_SPEC:-"laptop-alice:alice bob-laptop:bob web1:alice:tag:web web2:alice:tag:web"}

# headscale resolves config paths (noise/db/socket) relative to the cwd, so run the CLI from the
# directory the server was started in (the CI apikey step uses working-directory for this)
CFG_DIR=$(cd "$(dirname "$CFG")" && pwd)
cd "$CFG_DIR"
CFG=$(basename "$CFG")
HS=$(basename "$HS")
[ -x "$CFG_DIR/$HS" ] && HS="$CFG_DIR/$HS" || { echo "headscale binary not found at $CFG_DIR/$HS"; exit 1; }

# the fixture users (bob is referenced by user aliases and by the tests-check spec; creating an
# existing user is a no-op failure that we ignore)
for spec in $DEVICE_SPEC; do
  "$HS" -c "$CFG" users create "$(echo "$spec" | cut -d: -f2)" > /dev/null 2>&1 || true
done

EXPECTED=$(echo "$DEVICE_SPEC" | wc -w)

# the tailscale install script starts a system tailscaled; per-instance sockets let several clients
# register on one runner
sudo systemctl stop tailscaled 2>/dev/null || true

for spec in $DEVICE_SPEC; do
  name=$(echo "$spec" | cut -d: -f1)
  user=$(echo "$spec" | cut -d: -f2)
  tags=$(echo "$spec" | cut -d: -f3-)

  # preauth keys are keyed by user ID, not by name; reusable so a failed registration can be retried
  uid=$("$HS" -c "$CFG" users list --output json | jq -r ".[] | select(.name==\"$user\") | .id")
  case "$uid" in "" | null) echo "user $user not found in headscale"; exit 1 ;;
  esac
  ARGS=(preauthkeys create --user "$uid" --reusable -e 1h --output json)
  # trailing || true: under set -e a failed [ -n ] in a bare A && B list would exit the script
  [ -n "$tags" ] && ARGS+=(--tags "$tags") || true
  PREAUTH=$("$HS" -c "$CFG" "${ARGS[@]}" | jq -r '.key // empty')
  [ -n "$PREAUTH" ] || { echo "preauth key creation failed for $name"; exit 1; }

  dir=/tmp/ts-e2e-$name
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
    --hostname="$name" \
    --timeout=90s
  echo "registered $name (user $user${tags:+, tags $tags})"
done

# headscale writes the node rows after the noise handshake completes; then assert the fixture names
for _ in $(seq 1 40); do
  body=$(curl -s -H "Authorization: Bearer $KEY" "$API/api/v1/node")
  n=$(printf '%s' "$body" | jq '.nodes | length')
  if [ "${n:-0}" -ge "$EXPECTED" ]; then
    got=$(printf '%s' "$body" | jq -r '.nodes[].name' | sort | tr '\n' ' ')
    # cut reads whole lines, so the names have to be taken word by word (feeding the one-line
    # DEVICE_SPEC to cut -d: -f1 collapses it to the first hostname)
    want=$(for s in $DEVICE_SPEC; do echo "${s%%:*}"; done | sort | tr '\n' ' ')
    [ "$got" = "$want" ] && { echo "tailnet seeded: $n devices ($got)"; exit 0; }
    echo "tailnet names do not match the fixture: got [$got], want [$want]"
    exit 1
  fi
  sleep 2
done

echo "tailnet seeding timed out (got ${n:-0} devices, expected $EXPECTED)"
for spec in $DEVICE_SPEC; do
  echo "--- /tmp/ts-e2e-${spec%%:*}/tailscaled.log"
  cat "/tmp/ts-e2e-${spec%%:*}/tailscaled.log" || true
done
exit 1
