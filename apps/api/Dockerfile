# =============================================================================
# Stage 1: Base — pnpm setup
# =============================================================================
FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9 --activate
WORKDIR /app

# =============================================================================
# Stage 2: Dependencies — install all (including devDeps for build)
# =============================================================================
FROM base AS deps

# Build tools for native modules (argon2, ssh2)
RUN apk add --no-cache build-base python3 make g++

# Copy workspace structure
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/services/package.json packages/services/

RUN pnpm install

# =============================================================================
# Stage 3: Build — compile TypeScript
# =============================================================================
FROM deps AS build

# Copy source
COPY tsconfig.json ./
COPY packages/shared/ packages/shared/
COPY apps/api/src/ apps/api/src/
COPY apps/api/tsconfig.json apps/api/
COPY apps/api/prisma.config.mjs apps/api/
COPY apps/api/prisma/ apps/api/prisma/

# Build shared first, then generate Prisma, then build API
RUN pnpm --filter @homelab/shared build
RUN pnpm --filter @homelab/api exec prisma generate
RUN pnpm --filter @homelab/api build

# =============================================================================
# Stage 4: Production dependencies — compile native modules with prod deps only
# =============================================================================
FROM deps AS prod-deps

RUN apk add --no-cache build-base python3 make g++ && \
    rm -rf node_modules apps/*/node_modules packages/*/node_modules && \
    pnpm install --prod --frozen-lockfile && \
    pnpm --filter @homelab/api exec prisma generate && \
    apk del build-base python3 make g++ && \
    rm -rf /root/.cache/pnpm /root/.local/share/pnpm/store && \
    rm -rf /app/node_modules/.pnpm/ssh2@*/node_modules/ssh2/test 2>/dev/null; \
    rm -rf /etc/ssh/ssh_host_* 2>/dev/null; true

# =============================================================================
# Stage 5: Production — minimal runtime
# =============================================================================
FROM node:22-alpine AS production

# Security patches + runtime dependencies
RUN apk upgrade --no-cache && apk add --no-cache \
  openssh-client \
  rsync \
  postgresql16-client \
  restic \
  curl \
  unzip \
  jq \
  git \
  su-exec \
  ansible

# Install OpenTofu (multi-arch)
ARG TOFU_VERSION=1.11.5
RUN ARCH=$(uname -m | sed 's/x86_64/amd64/' | sed 's/aarch64/arm64/') && \
    curl -fSL "https://github.com/opentofu/opentofu/releases/download/v${TOFU_VERSION}/tofu_${TOFU_VERSION}_linux_${ARCH}.zip" -o /tmp/tofu.zip && \
    unzip /tmp/tofu.zip -d /usr/local/bin/ tofu && \
    rm /tmp/tofu.zip && \
    tofu version

# Setup pnpm
RUN corepack enable && corepack prepare pnpm@9 --activate

WORKDIR /app

# Copy workspace structure
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/services/package.json packages/services/

# Copy pre-built prod dependencies (native modules already compiled)
COPY --from=prod-deps /app/node_modules/ node_modules/
COPY --from=prod-deps /app/apps/api/node_modules/ apps/api/node_modules/
COPY --from=prod-deps /app/packages/shared/node_modules/ packages/shared/node_modules/
COPY --from=prod-deps /app/packages/services/node_modules/ packages/services/node_modules/
COPY --from=prod-deps /app/apps/api/src/generated/prisma/ apps/api/src/generated/prisma/

# Copy built artifacts
COPY --from=build /app/apps/api/dist/ apps/api/dist/
COPY --from=build /app/apps/api/prisma/ apps/api/prisma/
COPY apps/api/prisma.config.mjs apps/api/
COPY --from=build /app/packages/shared/dist/ packages/shared/dist/

# Copy service catalog + terraform modules (needed at runtime)
COPY packages/services/ packages/services/

# Create non-root user
RUN addgroup -g 1001 app && adduser -D -u 1001 -G app app

# Create data directories with correct ownership
RUN mkdir -p /data/tf-workspaces /data/backups && \
    chown -R app:app /data /app

# Copy entrypoint
COPY apps/api/docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# SSH config dir for non-root user
RUN mkdir -p /home/app/.ssh && chown app:app /home/app/.ssh && chmod 700 /home/app/.ssh

# Runtime configuration
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=3001 \
    TF_WORKSPACE_DIR=/data/tf-workspaces \
    HOME=/home/app
EXPOSE 3001

# Entrypoint runs as root to fix SSH key permissions, then drops to app user via su-exec
# USER app is NOT set here — entrypoint handles the privilege drop

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -f http://localhost:3001/health || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "apps/api/dist/index.js"]
