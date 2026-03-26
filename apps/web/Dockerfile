# =============================================================================
# Stage 1: Dependencies
# =============================================================================
FROM node:22-alpine AS deps
RUN corepack enable && corepack prepare pnpm@9 --activate
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --frozen-lockfile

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

# =============================================================================
# Stage 3: Runtime — nginx
# =============================================================================
FROM nginx:1.27-alpine
RUN apk upgrade --no-cache

COPY --from=build /app/apps/web/dist/ /usr/share/nginx/html/
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD curl -f http://localhost:80/ || exit 1
