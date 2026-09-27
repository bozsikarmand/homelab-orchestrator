#!/bin/bash
# sync-ui-to-vm — ship web/api code changes to the orchestrator VM and
# rebuild the containers. The SAFE path: no --delete, and secrets/, .env,
# docker-compose.override.yml and terraform state are never touched.
#
# Why this exists (2026-09-27 incident): a manual `rsync --delete` of the
# repo to the live VM wiped its secrets/ directory and
# docker-compose.override.yml, taking the api down until everything was
# re-materialised from OpenBao / the openbao VM / the Proxmox CA. Those
# files are created by the deploy and owned by the MACHINE, not the repo.
set -euo pipefail

VM="${VM:-deploy@192.168.100.150}"
REPO="${REPO:-$HOME/Projects/homelab-orchestrator}"
CORE_REPO="$HOME/Projects/homelab-core"
WHAT="${1:-web}" # web | api | both

SSH_OPTS=(-o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -o "ProxyCommand=ssh -i $HOME/.ssh/homeserver -W %h:%p root@192.168.1.156" -i "$HOME/.ssh/terraform-deploy" -o BatchMode=yes)
RSYNC_RSH="ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new -o 'ProxyCommand=ssh -i $HOME/.ssh/homeserver -W %h:%p root@192.168.1.156' -i $HOME/.ssh/terraform-deploy -o BatchMode=yes"

EXCLUDES=(--exclude=.git --exclude=node_modules --exclude=.terraform --exclude='*.tfstate*' --exclude=.env --exclude=dist --exclude=secrets --exclude=docker-compose.override.yml)

echo ">> syncing homelab-orchestrator to $VM (no --delete, live-state excluded)"
rsync -az "${EXCLUDES[@]}" -e "$RSYNC_RSH" "$REPO/" "$VM:/home/deploy/Projects/homelab-orchestrator/"

if [[ "$WHAT" == "api" || "$WHAT" == "both" ]]; then
  echo ">> syncing homelab-core (api image bakes its modules)"
  rsync -az --exclude=.git --exclude=.terraform -e "ssh ${SSH_OPTS[*]}" "$CORE_REPO/" "$VM:/home/deploy/Projects/homelab-core/"
  ssh "${SSH_OPTS[@]}" "$VM" 'rm -rf ~/Projects/homelab-orchestrator/homelab-core && cp -r ~/Projects/homelab-core ~/Projects/homelab-orchestrator/homelab-core'
fi

echo ">> rebuilding: $WHAT"
ssh "${SSH_OPTS[@]}" "$VM" "export XDG_RUNTIME_DIR=/run/user/\$(id -u); cd ~/Projects/homelab-orchestrator && podman compose build $WHAT 2>&1 | tail -1 && podman compose up -d --force-recreate --no-deps $WHAT 2>&1 | tail -1 && sleep 10 && podman ps --filter name=homelab --format '{{.Names}} {{.Status}}'"
