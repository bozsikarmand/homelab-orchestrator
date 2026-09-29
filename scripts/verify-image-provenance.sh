#!/bin/bash
# verify-image-provenance — cosign keyless verification of a CI-built image:
# signature + SLSA provenance attestation. The CI signs and attests on main
# (container-api/container-web); consumption has so far trusted implicitly.
# This is the verification half — run it before any future digest-pinned pull.
#
# Usage:
#   scripts/verify-image-provenance.sh <image:tag|image@sha256:...>
# Env:
#   COSIGN_VERSION        pinned cosign release (default 2.4.1)
#   REGISTRY_USER/PASSWORD  registry read creds when the project is private
#   CERT_IDENTITY         expected certificate identity regexp
#   CERT_OIDC_ISSUER      expected OIDC issuer (GitLab self-hosted URL)
set -euo pipefail

IMAGE="${1:?usage: verify-image-provenance.sh <image>}"
COSIGN_VERSION="${COSIGN_VERSION:-2.4.1}"
COSIGN_BIN="${COSIGN_BIN:-/tmp/opencode/cosign}"

# GitLab keyless identity: the CI job ref inside this repo.
CERT_IDENTITY="${CERT_IDENTITY:-https://gitlab\.armands\.dev/homelab/homelab-orchestrator//\.gitlab-ci\.yml@.*}"
CERT_OIDC_ISSUER="${CERT_OIDC_ISSUER:-https://gitlab.armands.dev}"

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
  --certificate-identity-regexp "$CERT_IDENTITY" \
  --certificate-oidc-issuer "$CERT_OIDC_ISSUER" \
  "${COSIGN_INSECURE[@]}"

echo "== cosign verify-attestation (slsaprovenance): $IMAGE"
"$COSIGN_BIN" verify-attestation "$IMAGE" \
  --type slsaprovenance \
  --certificate-identity-regexp "$CERT_IDENTITY" \
  --certificate-oidc-issuer "$CERT_OIDC_ISSUER" \
  "${COSIGN_INSECURE[@]}"

echo "PROVENANCE-VERIFIED: $IMAGE"
