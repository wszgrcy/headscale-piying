# Headscale-Piying `traefik` Deployment Guide (Full Docker)

## Overview

This guide deploys **both `headscale` and `headscale-piying` as containers**.
Traefik is the only TLS endpoint: it terminates HTTPS, owns all Let's Encrypt
certificates, and reverse-proxies to both containers over the internal Docker
network (`http://headscale:80`, `http://headscale-piying:80`). Headscale runs
**plain HTTP inside the network** — no certificates, no cert-sync scripts.

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) and Docker Compose
- `traefik` already deployed on an external network named `traefik`
- A certificate resolver configured (e.g. `letsenc`, HTTP-01 challenge on `:80`)
- A DNS record pointing your domain (e.g. `your.web.site`) to this host

## Step 1: Prepare directories and headscale config

```bash
mkdir -p ./headscale/{config,lib}
cd ./headscale
```

Create `config/config.yaml` (copy the [official example](https://github.com/juanfont/headscale/blob/main/config-example.yaml)
and set at least):

```yaml
server_url: https://your.web.site        # the public URL clients dial (TLS by Traefik)
listen_addr: 0.0.0.0:80                  # plain HTTP inside the docker network

metrics_listen_addr: 0.0.0.0:9090

# Do NOT set tls_cert_path / tls_key_path
# Do NOT set tls_letsencrypt_hostname   (Traefik owns ACME; port 80 is Traefik's)
tls_letsencrypt_hostname: ""

derp:
  server:
    enabled: true
    stun_listen_addr: "0.0.0.0:3478"     # must match the compose port mapping
  paths: []                              # disable public default DERP servers if you want private-only
```

> The log line `listening without TLS but ServerURL does not start with http://`
> is **expected** in a TLS-terminating reverse proxy setup. Ignore it.

## Step 2: Start the containers

Copy `docker/docker-compose.yml` next to the `config/` directory and run:

```bash
docker-compose up -d
```

| Container | Exposed on host | Reached via |
|---|---|---|
| `headscale` | `3478/udp` (STUN), `127.0.0.1:9090` (metrics) | Traefik → `http://headscale:80` |
| `headscale-piying` | nothing | Traefik → `http://headscale-piying:80` |

Ports explained:

- **API / UI / DERP**: all go through Traefik's existing `80`/`443`. DERP rides
  an `Upgrade: derp` connection over HTTPS, which Traefik passes through
  transparently. No extra public port is needed.
- **STUN (`3478/udp`)**: must be published **with the same port number**
  inside and outside the container; headscale advertises this number to every
  node in the DERP map.
- **`randomizeClientPort`** (policy): client-side only, nothing to do for
  containerization.

## Step 3: Deploy the `traefik` dynamic configuration

Edit `traefik/headscale-piying.yml`:

- Replace `your.web.site` with your domain
- Replace the certificate resolver name `letsenc` with yours

Key point — the headscale backend is the container over the internal network:

```yml
services:
  headscale:
    loadBalancer:
      servers:
        - url: 'http://headscale:80/'    # no TLS hairpin through the public hostname
```

Then copy the file into Traefik's dynamic config directory:

```yml
volumes:
  - ./dynamic:/dynamic   # from your traefik container definition
```

## Verify

```bash
docker compose ps                        # headscale should be (healthy)
curl -k https://your.web.site/api/v1/user   # 401 = routed correctly
tailscale netcheck                       # DERP latency to your region should appear
```

## Operational notes

- **CLI**: `docker exec headscale headscale nodes list` (uses the unix socket).
  The image is distroless — use `docker.io/headscale/headscale:0.29.9-debug`
  if you ever need a shell.
- **Backup**: `/var/lib/headscale/{db.sqlite,noise_private.key,derp_server_private.key}`
  are the tailnet identity — back them up; losing the keys resets all nodes.
- **Certificates**: Let's Encrypt renewal is handled entirely by Traefik
  (~21 days before expiry); nothing on the headscale side ever needs syncing.
