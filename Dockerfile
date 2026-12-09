# Build the static site, then serve it from an unprivileged nginx.
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY vendor ./vendor
COPY packages ./packages
COPY apps ./apps
COPY tsconfig.base.json tsconfig.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
