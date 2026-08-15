#!/bin/bash
set -euo pipefail

# Build the API Docker image with homelab-core Terraform modules baked in.
#
# Usage:
#   ./scripts/build-api.sh [tag]
#
# The script expects the sibling homelab-core repository at ../homelab-core.
# It creates a temporary build context that includes both repos so the
# Dockerfile can COPY the modules into the image (F-P1-006).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
HOMELAB_CORE_PATH="${HOMELAB_CORE_PATH:-${PROJECT_ROOT}/../homelab-core}"
TAG="${1:-localhost/orchestrator_api:latest}"

if [[ ! -d "${HOMELAB_CORE_PATH}/infrastructure/terraform/modules" ]]; then
  echo "ERROR: homelab-core modules not found at ${HOMELAB_CORE_PATH}/infrastructure/terraform/modules" >&2
  echo "Set HOMELAB_CORE_PATH to the location of the homelab-core repository." >&2
  exit 1
fi

BUILD_CONTEXT=$(mktemp -d)
trap 'rm -rf "${BUILD_CONTEXT}"' EXIT

# Copy the orchestrator repo into the build context root.
cp -a "${PROJECT_ROOT}/." "${BUILD_CONTEXT}/"

# Copy homelab-core modules into the build context so the Dockerfile can COPY them.
mkdir -p "${BUILD_CONTEXT}/homelab-core/infrastructure/terraform"
cp -a "${HOMELAB_CORE_PATH}/infrastructure/terraform/modules" \
  "${BUILD_CONTEXT}/homelab-core/infrastructure/terraform/modules"

# Run the build from the build context root.
cd "${BUILD_CONTEXT}"
docker build \
  -f "apps/api/Dockerfile" \
  -t "${TAG}" \
  .

echo "Built ${TAG}"
