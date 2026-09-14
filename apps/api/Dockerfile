# =============================================================================
# Stage 1: Base — pnpm setup
# =============================================================================
# node:22-alpine
FROM node:22-alpine@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c AS base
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

# Persistent pnpm store cache: survives --no-cache rebuilds, cutting the
# dependency install from ~8 min to ~1 min on repeat builds.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --store-dir=/pnpm/store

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
    apk del build-base python3 make g++ && \
    rm -rf /root/.cache/pnpm /root/.local/share/pnpm/store && \
    rm -rf /app/node_modules/.pnpm/ssh2@*/node_modules/ssh2/test 2>/dev/null; \
    rm -rf /etc/ssh/ssh_host_* 2>/dev/null; true

# =============================================================================
# Stage 5: Production — minimal runtime
# =============================================================================
# node:22-alpine
FROM node:22-alpine@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c AS production

# Security patches + runtime dependencies
# F-P4-007: keep packages unpinned so the pinned base image digest still builds
# when Alpine repositories roll forward compatible patch releases.
RUN apk upgrade --no-cache && apk add --no-cache \
  openssh-client-default \
  rsync \
  postgresql16-client \
  restic \
  curl \
  unzip \
  jq \
  git \
  su-exec \
  ansible \
  ca-certificates \
  openssl

# Install Cosign (multi-arch) for optional runtime image signature verification (F-P4-003)
ARG COSIGN_VERSION=3.1.3
RUN cd /tmp && \
    ARCH=$(uname -m | sed 's/x86_64/amd64/' | sed 's/aarch64/arm64/') && \
    COSIGN_BIN="cosign-linux-${ARCH}" && \
    curl -fSL "https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}/${COSIGN_BIN}" -o /usr/local/bin/cosign && \
    chmod +x /usr/local/bin/cosign && \
    cosign version

# Install OpenTofu (multi-arch) with checksum verification
ARG TOFU_VERSION=1.12.6
RUN cd /tmp && \
    ARCH=$(uname -m | sed 's/x86_64/amd64/' | sed 's/aarch64/arm64/') && \
    TOFU_ZIP="tofu_${TOFU_VERSION}_linux_${ARCH}.zip" && \
    curl -fSL "https://github.com/opentofu/opentofu/releases/download/v${TOFU_VERSION}/${TOFU_ZIP}" -o "${TOFU_ZIP}" && \
    curl -fSL "https://github.com/opentofu/opentofu/releases/download/v${TOFU_VERSION}/tofu_${TOFU_VERSION}_SHA256SUMS" -o tofu_SHA256SUMS && \
    grep "${TOFU_ZIP}" tofu_SHA256SUMS | sha256sum -c - && \
    unzip "${TOFU_ZIP}" -d /usr/local/bin/ tofu && \
    rm "${TOFU_ZIP}" tofu_SHA256SUMS && \
    tofu version

# Setup pnpm
RUN corepack enable && corepack prepare pnpm@9 --activate

# The production image does not need the Node toolchain leftovers: the
# bundled npm and the corepack pnpm cache carry their own vulnerability
# surface (trivy flags them) and nothing uses them at runtime.
RUN rm -rf /usr/local/lib/node_modules/npm /root/.cache/node /root/.local/share/node

WORKDIR /app

# Copy workspace structure
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/services/package.json packages/services/

# Copy pre-built prod dependencies (native modules already compiled)
COPY --from=prod-deps /app/node_modules/ node_modules/
COPY --from=prod-deps /app/apps/api/node_modules/ apps/api/node_modules/
COPY --from=build /app/apps/api/src/generated/prisma/ apps/api/src/generated/prisma/

# Copy built artifacts
COPY --from=build /app/apps/api/dist/ apps/api/dist/
COPY --from=build /app/apps/api/prisma/ apps/api/prisma/
COPY apps/api/prisma.config.mjs apps/api/
COPY --from=build /app/packages/shared/dist/ packages/shared/dist/
COPY apps/api/src/openapi.json apps/api/dist/openapi.json

# Copy service catalog + terraform modules (needed at runtime)
COPY packages/services/ packages/services/

# Copy Ansible playbooks (used by harden-server job)
COPY infrastructure/ansible/playbooks/ infrastructure/ansible/playbooks/
COPY infrastructure/ansible/templates/ infrastructure/ansible/templates/

# F-P1-006: Bake homelab-core Terraform modules into the image so the runtime
# no longer depends on a source-directory bind mount. The build context must
# include a homelab-core/ directory with the modules (see scripts/build-api.sh).
COPY homelab-core/infrastructure/terraform/modules/ homelab-core/infrastructure/terraform/modules/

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
  CMD curl -f http://localhost:3001/health/live || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "apps/api/dist/index.js"]
