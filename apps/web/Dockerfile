# =============================================================================
# Stage 1: Dependencies
# =============================================================================
FROM node:22-alpine AS deps
RUN corepack enable && corepack prepare pnpm@9 --activate
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

RUN pnpm install

# =============================================================================
# Stage 2: Build
# =============================================================================
FROM deps AS build

COPY tsconfig.json ./
COPY packages/shared/ packages/shared/
COPY apps/web/ apps/web/

# API URL defaults to /api (nginx proxies to API container)
ARG VITE_API_URL=/api
ENV VITE_API_URL=$VITE_API_URL

RUN pnpm --filter @homelab/shared build
RUN pnpm --filter @homelab/web build

# Inject build timestamp into index.html so browsers always fetch fresh HTML
RUN BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%S) && \
    awk -v bt="$BUILD_TIME" '{
      if (/<\/head>/) print "  <meta name=\"build-time\" content=\"" bt "Z\" />";
      print
    }' /app/apps/web/dist/index.html > /tmp/index.html && \
    mv /tmp/index.html /app/apps/web/dist/index.html

# =============================================================================
# Stage 3: Runtime — nginx
# =============================================================================
FROM nginx:1.27-alpine
RUN apk upgrade --no-cache && apk add --no-cache curl

COPY --from=build /app/apps/web/dist/ /usr/share/nginx/html/
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf

# Security headers in nginx config
RUN sed -i '/location \/ {/a \        add_header X-Frame-Options "SAMEORIGIN" always;\n        add_header X-Content-Type-Options "nosniff" always;\n        add_header Referrer-Policy "strict-origin-when-cross-origin" always;\n        add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;' /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD curl -f http://localhost:80/ || exit 1
