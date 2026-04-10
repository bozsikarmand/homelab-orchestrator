#!/bin/bash
# Emergency: re-enable bootstrap login when Keycloak is unreachable.
#
# Use case: Keycloak is down and no one can log into the orchestrator.
# This script disables Keycloak auth by flipping the `enabled` flag in
# the system_config table, restoring direct email+password login.
#
# Run from the orchestrator VM (192.168.100.100):
#   sudo -u deploy /opt/orchestrator/scripts/emergency-bootstrap-mode.sh
#
# Or remotely via SSH:
#   ssh deploy@192.168.100.100 '/opt/orchestrator/scripts/emergency-bootstrap-mode.sh'
#
# To re-enable Keycloak after it's back: go to Settings > Authentication
# in the orchestrator UI and toggle it on, or run with --restore.

set -euo pipefail

ACTION="${1:-disable}"
COMPOSE_DIR="${COMPOSE_DIR:-/opt/orchestrator}"

if [[ "$ACTION" == "--restore" || "$ACTION" == "restore" ]]; then
  echo "Re-enabling Keycloak authentication..."
  podman exec homelab-db psql -U orchestrator homelab_orchestrator -c "
    UPDATE system_config
       SET value = jsonb_set(value::jsonb, '{enabled}', 'true')
     WHERE key = 'auth.keycloak';
  "
  echo "Done. Keycloak authentication re-enabled."
  echo "Reload the orchestrator UI to apply."
else
  echo "EMERGENCY: Disabling Keycloak authentication..."
  echo "This re-enables direct email+password login."
  echo ""

  podman exec homelab-db psql -U orchestrator homelab_orchestrator -c "
    UPDATE system_config
       SET value = jsonb_set(value::jsonb, '{enabled}', 'false')
     WHERE key = 'auth.keycloak';
  "

  echo ""
  echo "Done. Bootstrap login is now available."
  echo "Go to the orchestrator UI and log in with your email+password."
  echo ""
  echo "To re-enable Keycloak later, run:"
  echo "  $0 --restore"
fi
