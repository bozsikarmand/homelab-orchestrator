#!/bin/sh
# ci-storage-guard.sh — pre-build storage guard for the homelab CI runner.
#
# The runner builds container images tagged per commit; without cleanup the
# rootless podman store grows until builds fail with "no space left on
# device" during image export (observed 2026-09-15: 94% full root FS after
# a day of coverage-round pushes). This guard runs at the start of every
# container build job, counts the images on the HOST store through the
# podman socket mounted at /var/run/docker.sock, and prunes unused images
# when the count exceeds the threshold. In-use images (running containers,
# the current build) are never touched by `image prune -a`.
#
# Usage: sh scripts/ci-storage-guard.sh   (from a job with the socket mounted)
set -eu

LIMIT="${CI_GUARD_IMAGE_LIMIT:-30}"
HARD_LIMIT="${CI_GUARD_HARD_LIMIT:-60}"

if ! docker info >/dev/null 2>&1; then
  echo "storage-guard: docker socket unreachable — skipping guard"
  exit 0
fi

count=$(docker images -q | wc -l | tr -d ' ')
echo "storage-guard: host image store holds ${count} images (prune limit: ${LIMIT})"
docker system df 2>/dev/null || true

if [ "$count" -gt "$LIMIT" ]; then
  echo "storage-guard: pruning unused images from previous builds..."
  docker image prune -a -f
  count=$(docker images -q | wc -l | tr -d ' ')
  echo "storage-guard: ${count} images remain after prune"
fi

if [ "$count" -gt "$HARD_LIMIT" ]; then
  echo "storage-guard: ERROR: still ${count} images after pruning — host storage needs manual attention" >&2
  exit 1
fi
