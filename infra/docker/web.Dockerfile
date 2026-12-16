# Образ web: сборка SPA + Caddy. Контекст сборки — корень репозитория:
#   docker build -f infra/docker/web.Dockerfile .
# syntax=docker/dockerfile:1

FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM caddy:2-alpine
COPY infra/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
EXPOSE 80 443
