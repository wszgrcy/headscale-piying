FROM nginx:1.31.11-alpine AS builder

COPY dist/. /usr/share/nginx/html

COPY ./build/docker-asset/nginx /etc/nginx

ENV LOCALE=default
EXPOSE 80
