# =============================================================================
# Stage 1: Dependencies
# =============================================================================
# node:22-alpine
FROM node:22-alpine@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c AS deps
RUN corepack enable && corepack prepare pnpm@9 --activate
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

# Persistent pnpm store cache: survives --no-cache rebuilds.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --store-dir=/pnpm/store

# =============================================================================
# Stage 2: Build
# =============================================================================
FROM deps AS build

COPY tsconfig.json ./
COPY packages/shared/ packages/shared/
COPY apps/web/ apps/web/

# API URL defaults to /api (nginx proxies to API container)
ARG VITE_API_URL=/api
# Optional deterministic build timestamp (e.g. Git commit timestamp supplied by CI)
ARG BUILD_TIME
ENV VITE_API_URL=$VITE_API_URL

RUN pnpm --filter @homelab/shared build
RUN pnpm --filter @homelab/web build

# Inject optional build timestamp into index.html so browsers always fetch fresh HTML.
# When BUILD_TIME is omitted the meta tag is not added, keeping the layer reproducible.
RUN if [ -n "$BUILD_TIME" ]; then \
      sed -i "s|</head>|  <meta name=\"build-time\" content=\"${BUILD_TIME}\" /></head>|" /app/apps/web/dist/index.html; \
    fi

# =============================================================================
# Stage 3: Runtime — nginx
# =============================================================================
# nginx:1.27-alpine
FROM nginx:1.27-alpine@sha256:62223d644fa234c3a1cc785ee14242ec47a77364226f1c811d2f669f96dc2ac8
RUN apk upgrade --no-cache && apk add --no-cache curl

COPY --from=build /app/apps/web/dist/ /usr/share/nginx/html/
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf

# Security headers in nginx config
RUN sed -i '/location \/ {/a \        add_header X-Frame-Options "SAMEORIGIN" always;\n        add_header X-Content-Type-Options "nosniff" always;\n        add_header Referrer-Policy "strict-origin-when-cross-origin" always;\n        add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;' /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD curl -f http://localhost:80/ || exit 1
