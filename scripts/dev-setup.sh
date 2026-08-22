#!/usr/bin/env bash
# F-P5-004: validate prerequisites and prepare a local development environment.
set -euo pipefail

REQUIRED_NODE=22

echo "=== Homelab Orchestrator dev setup ==="

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is not installed. Install Node ${REQUIRED_NODE} first."
  exit 1
fi

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [[ "$NODE_MAJOR" -lt "$REQUIRED_NODE" ]]; then
  echo "ERROR: Node.js ${NODE_MAJOR} is too old. Node ${REQUIRED_NODE}+ is required."
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "INFO: pnpm not found. Enabling via corepack..."
  corepack enable && corepack prepare pnpm@9 --activate
fi

if ! command -v docker >/dev/null 2>&1 && ! command -v podman >/dev/null 2>&1; then
  echo "ERROR: Docker or Podman is required for docker-compose.dev.yml."
  exit 1
fi

if [[ ! -f .env.dev ]]; then
  if [[ -f .env.dev.example ]]; then
    cp .env.dev.example .env.dev
    echo "INFO: Created .env.dev from .env.dev.example. Review non-sensitive configuration;"
    echo "      dev secrets should go into secrets/ or a dev SecretsBackend project."
  else
    echo "ERROR: .env.dev.example is missing."
    exit 1
  fi
fi

echo "INFO: Installing dependencies..."
pnpm install

echo "INFO: Generating Prisma client..."
pnpm --filter @homelab/api exec prisma generate

echo "=== Setup complete ==="
echo "Start the stack with: pnpm dev:compose"
echo "Or run locally against docker-compose services:"
echo "  DATABASE_URL=postgresql://orchestrator:orchestrator_dev@localhost:5432/homelab_orchestrator"
echo "  REDIS_URL=redis://localhost:6379"
echo "  pnpm dev"
