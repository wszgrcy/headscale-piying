# Headscale-Piying `traefik` 部署指南（纯 Docker 版）

## 概述

本指南将 **`headscale` 与 `headscale-piying` 同时容器化**，由 `traefik` 作为唯一的 TLS 入口：统一处理 HTTPS、Let's Encrypt 证书申请与续期，并通过 Docker 内部网络反代到两个容器（`http://headscale:80`、`http://headscale-piying:80`）。headscale 在内网中**以明文 HTTP 运行**——不需要证书，也不需要任何证书同步脚本。

## 前提条件

- 已安装 [Docker](https://docs.docker.com/get-docker/) 与 Docker Compose
- 已部署 `traefik`（外部网络 `traefik`）
- 已启用证书解析器（如 `letsenc`，HTTP-01 挑战走 `:80`）
- 已准备域名（如：`your.web.site`）并解析到本机

## 步骤一：准备目录与 headscale 配置

```bash
mkdir -p ./headscale/{config,lib}
cd ./headscale
```

创建 `config/config.yaml`（可从[官方示例](https://github.com/juanfont/headscale/blob/main/config-example.yaml)复制），至少修改：

```yaml
server_url: https://your.web.site        # 客户端访问的公网地址（TLS 由 Traefik 提供）
listen_addr: 0.0.0.0:80                  # 容器网络内明文 HTTP

metrics_listen_addr: 0.0.0.0:9090

# 不要设置 tls_cert_path / tls_key_path
# 不要设置 tls_letsencrypt_hostname（80 端口归 Traefik，证书统一由 Traefik 申请）
tls_letsencrypt_hostname: ""

derp:
  server:
    enabled: true
    stun_listen_addr: "0.0.0.0:3478"     # 必须与 compose 中发布的 STUN 端口一致
  paths: []                              # 需要纯私有网络时关闭官方公共 DERP
```

> 启动日志中的 `listening without TLS but ServerURL does not start with http://`
> 是 TLS 终结反代模式下的**预期提示**，忽略即可。

## 步骤二：启动容器

将 `docker/docker-compose.yml` 放到 `config/` 的同级目录后执行：

```bash
docker-compose up -d
```

| 容器 | 宿主机发布端口 | Traefik 反代地址 |
|---|---|---|
| `headscale` | `3478/udp`（STUN）、`127.0.0.1:9090`（metrics） | `http://headscale:80` |
| `headscale-piying` | 无 | `http://headscale-piying:80` |

端口说明：

- **API / UI / DERP**：全部复用 Traefik 已有的 `80`/`443`。DERP 通过 HTTPS 上的
  `Upgrade: derp` 连接传输，Traefik 会透明转发，无需额外公网端口。
- **STUN（`3478/udp`）**：必须**容器内外端口号一致**地发布，headscale 会把该端口号
  通过 DERP map 下发给每一个节点。
- **`randomizeClientPort`**（策略项）：纯客户端行为，容器化无需任何处理。

## 步骤三：部署 `traefik` 动态配置

修改 `traefik/headscale-piying.yml`：

- 将 `your.web.site` 替换为你的域名
- 将证书解析器 `letsenc` 替换为你自己配置的名称

关键改动——headscale 后端直接指向内网容器（不再走公网域名回环）：

```yml
services:
  headscale:
    loadBalancer:
      servers:
        - url: 'http://headscale:80/'    # 不再需要 https://域名:4443 的 hairpin
```

然后将该文件复制到 Traefik 的动态配置挂载目录：

```yml
volumes:
  - ./dynamic:/dynamic   # 见你的 traefik 容器定义
```

## 验证

```bash
docker compose ps                           # headscale 应为 (healthy)
curl -k https://your.web.site/api/v1/user   # 返回 401 即路由正常
tailscale netcheck                          # 应能看到自建 DERP 区域的延迟
```

## 运维备注

- **命令行管理**：`docker exec headscale headscale nodes list`（走 unix socket）。
  镜像为 distroless，无 shell；需要 shell 时换用 `docker.io/headscale/headscale:0.29.9-debug`。
- **备份**：`/var/lib/headscale/{db.sqlite,noise_private.key,derp_server_private.key}`
  即整个 tailnet 的身份，务必备份；密钥丢失等于全部节点重置。
- **证书**：Let's Encrypt 的申请与续期完全由 Traefik 负责（到期前约 21 天自动续），
  headscale 侧永远不需要再同步证书。
