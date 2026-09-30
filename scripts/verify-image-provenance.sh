#!/bin/bash
# verify-image-provenance — cosign verification of a CI-built image:
# signature + SLSA provenance attestation, signed with the static repo key
# pair (public Fulcio does not trust the self-hosted GitLab OIDC issuer, so
# keyless would need a self-hosted Fulcio/Rekor — see security-follow-ups).
# This is the verification half — run it before any digest-pinned pull.
#
# Usage:
#   scripts/verify-image-provenance.sh <image:tag|image@sha256:...>
# Env:
#   COSIGN_VERSION        pinned cosign release (default 2.4.1)
#   REGISTRY_USER/PASSWORD  registry read creds when the project is private
#   COSIGN_PUBLIC_KEY     path to the public key (default: security/cosign.pub
#                         next to the repo root this script lives in)
set -euo pipefail

IMAGE="${1:?usage: verify-image-provenance.sh <image>}"
COSIGN_VERSION="${COSIGN_VERSION:-2.4.1}"
COSIGN_BIN="${COSIGN_BIN:-/tmp/opencode/cosign}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COSIGN_PUBLIC_KEY="${COSIGN_PUBLIC_KEY:-$SCRIPT_DIR/../security/cosign.pub}"

if [[ ! -x "$COSIGN_BIN" ]]; then
  mkdir -p "$(dirname "$COSIGN_BIN")"
  curl -fsSL "https://github.com/sigstore/cosign/releases/download/v${COSIGN_VERSION}/cosign-linux-amd64" -o "$COSIGN_BIN"
  chmod +x "$COSIGN_BIN"
fi

if [[ -n "${REGISTRY_USER:-}" ]]; then
  echo "$REGISTRY_PASSWORD" | "$COSIGN_BIN" login --username "$REGISTRY_USER" --password-stdin \
    "$(echo "$IMAGE" | cut -d/ -f1)" >/dev/null 2>&1 || true
fi

# Plain-HTTP registry (LAN-internal address): set ALLOW_INSECURE_REGISTRY=true.
COSIGN_INSECURE=()
if [[ "${ALLOW_INSECURE_REGISTRY:-}" == "true" ]]; then
  COSIGN_INSECURE=(--allow-insecure-registry)
fi

echo "== cosign verify (signature): $IMAGE"
"$COSIGN_BIN" verify "$IMAGE" \
  --key "$COSIGN_PUBLIC_KEY" \
  "${COSIGN_INSECURE[@]}"

echo "== cosign verify-attestation (slsaprovenance): $IMAGE"
"$COSIGN_BIN" verify-attestation "$IMAGE" \
  --type slsaprovenance \
  --key "$COSIGN_PUBLIC_KEY" \
  "${COSIGN_INSECURE[@]}"

echo "PROVENANCE-VERIFIED: $IMAGE"
