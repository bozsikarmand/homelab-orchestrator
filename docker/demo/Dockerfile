# Reviewer demo image. NOT the production image (see apps/api/Dockerfile and
# apps/web/Dockerfile): it builds API and web from this checkout alone, with
# no homelab-core sibling repository, no OpenTofu and no secrets. Proxmox and
# OpenBao are replaced by the e2e stubs in apps/web/e2e/.
#
# Used by docker-compose.demo.yml; see "Reviewer quick start" in README.md.

# node:22-alpine (same digest as apps/api/Dockerfile)
FROM node:22-alpine@sha256:76789712cd1ae89a1225eac9077010d68987a423588042dac30446f502f1858c

# Native build toolchain for ssh2/cpu-features and argon2 (as in CI)
RUN apk add --no-cache python3 make g++

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

WORKDIR /app
COPY . .

RUN pnpm install --frozen-lockfile

RUN pnpm --filter @homelab/shared build \
 && pnpm --filter @homelab/api build \
 && cp apps/api/src/openapi.json apps/api/dist/openapi.json \
 && pnpm --filter @homelab/web build

ENV NODE_ENV=development \
    API_HOST=0.0.0.0 \
    API_PORT=3001

EXPOSE 3001 8080
CMD ["sh", "docker/demo/start.sh"]
