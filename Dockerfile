# ---- Stage 1: build web SPA + bundle server -------------------------------
FROM node:24-alpine AS build
WORKDIR /app

# Install deps first for layer caching (root + workspace manifests).
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci

# Build: web -> web/dist, server -> server/dist/server.js (esbuild bundle,
# --packages=bundle, so no runtime node_modules are needed).
COPY . .
RUN npm run build

# ---- Stage 2: minimal runtime ----------------------------------------------
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
# Default port; docker-compose sets PORT=8080 explicitly too.
ENV PORT=8080

COPY --from=build /app/server/dist/server.js ./server.js
COPY --from=build /app/web/dist ./public

RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-8080}/healthz" || exit 1

CMD ["node", "server.js"]
