# Headscale-Piying `traefik` 部署指南

## 概述

本指南介绍如何使用 Docker Compose 部署 `headscale-piying` 服务，并通过 `traefik` 进行反向代理与 HTTPS 加密访问。

## 前提条件

- 已安装 [Docker](https://docs.docker.com/get-docker/)
- 已部署`traefik`（外部网络 `traefik`）
- 已启用证书解析器 (`letsenc`)
- 已准备域名（如：`your.web.site`）
- 将`docs/server-config`中的配置复制到指定位置

## 步骤一：启动 Headscale-Piying 容器

- 将`docker/docker-compose.yml`复制到服务器中并进入
- 执行`docker-compose  up -d`

## 步骤二：部署`traefik`动态配置

### 修改`traefik/headscale-piying.yml`

- 将`your.web.site`替换为你的网站
- 将`https://your.web.site:4443/`中的`4443`替换为你监听的端口
  > 监听地址可以在`headscale`的配置文件中找到

```yml
listen_addr: 0.0.0.0:4443
```

- 修改证书解析`letsenc`为你配置的解析
  > 可以在`traefik`静态配置中找到

```yml
certificatesResolvers:
  letsenc:
    acme:
      email: aaa@bbb.com
      storage: /cert/acme.json
      keyType: RSA2048
      httpChallenge:
        entryPoint: web
```

### 移动

- 将`traefik`的动态路由配置文件复制到 Traefik 的`挂载目录`中
  > 挂在目录可以在`traefik`容器配置中找到

```yml
volumes:
  # 挂载目录
  - ./dynamic:/dynamic
```
