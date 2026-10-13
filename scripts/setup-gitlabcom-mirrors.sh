#!/bin/bash
#
# Set up local -> gitlab.com push mirrors (Remote mirrors) for the two
# source-of-truth repos on the self-hosted GitLab. Auth on the gitlab.com
# side is a per-project DEPLOY TOKEN (write_repository) — free-tier safe,
# no API scope, minimal blast radius.
#
# Prereq: create a deploy token per gitlab.com project
#   (Settings -> Repository -> Deploy tokens: name "push-mirror",
#    scope write_repository), then write them into a 600 env file:
#
#     GITLABCOM_CORE_USER="+deploytoken-push-mirror"
#     GITLABCOM_CORE_TOKEN="gldt-..."
#     GITLABCOM_ORCH_USER="+deploytoken-push-mirror"
#     GITLABCOM_ORCH_TOKEN="gldt-..."
#
# Usage: scripts/setup-gitlabcom-mirrors.sh <env-file>
# Runs the self-hosted API calls over SSH on the GitLab CE VM; the tokens
# travel in the env file only (never argv). Idempotent: existing mirrors
# are updated in place.
set -euo pipefail

ENV_FILE="${1:?usage: setup-gitlabcom-mirrors.sh <env-file>}"
[[ -f "$ENV_FILE" ]] || { echo "env file not found: $ENV_FILE" >&2; exit 1; }

GITLAB_CE_IP="${GITLAB_CE_IP:-192.168.100.116}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/terraform-deploy}"
SSH_JUMP="${SSH_JUMP:-root@192.168.1.156}"

# shellcheck disable=SC1090
. "$ENV_FILE"
: "${GITLABCOM_CORE_USER:?set GITLABCOM_CORE_USER in the env file}"
: "${GITLABCOM_CORE_TOKEN:?set GITLABCOM_CORE_TOKEN in the env file}"
: "${GITLABCOM_ORCH_USER:?set GITLABCOM_ORCH_USER in the env file}"
: "${GITLABCOM_ORCH_TOKEN:?set GITLABCOM_ORCH_TOKEN in the env file}"

ssh -i "$SSH_KEY" -o BatchMode=yes -o StrictHostKeyChecking=accept-new \
    -o UserKnownHostsFile=/dev/null \
    -o "ProxyCommand=ssh -i $SSH_KEY -W %h:%p $SSH_JUMP" \
    "deploy@$GITLAB_CE_IP" 'bash -s' <<REMOTE
set -euo pipefail
# mint a short-lived root PAT (>= 2 days: expires_at is date-granular and a
# same-day token is treated as expired at the next auth check)
T=\$(sudo podman exec gitlab-ce gitlab-rails runner '
u = User.admins.first
t = u.personal_access_tokens.build(name: "mirror-setup", scopes: [:api])
t.set_token("glpat-" + SecureRandom.hex(20))
t.expires_at = 2.days.from_now
t.save!
puts t.token' 2>/dev/null | tail -1)
[ -n "\$T" ] || { echo "PAT-MINT-FAIL"; exit 1; }
API="http://localhost:8080/api/v4"

setup_mirror() {
  local proj_enc="\$1" gl_user="\$2" gl_tok="\$3" gl_path="\$4"
  local pid url code
  pid=\$(curl -sf -H "PRIVATE-TOKEN: \$T" "\$API/projects/\$proj_enc" | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])')
  url="https://\$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "\$gl_user"):\$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "\$gl_tok")@gitlab.com/\$gl_path.git"
  local existing
  existing=\$(curl -sf -H "PRIVATE-TOKEN: \$T" "\$API/projects/\$pid/remote_mirrors" | python3 -c 'import sys,json;ms=json.load(sys.stdin);print(ms[0]["id"] if ms else "")' 2>/dev/null || true)
  if [ -n "\$existing" ]; then
    code=\$(curl -s -o /dev/null -w "%{http_code}" -X PUT -H "PRIVATE-TOKEN: \$T" "\$API/projects/\$pid/remote_mirrors/\$existing" --data-urlencode "url=\$url" --data-urlencode "enabled=true")
    echo "\$gl_path: mirror updated (HTTP \$code)"
  else
    code=\$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "PRIVATE-TOKEN: \$T" "\$API/projects/\$pid/remote_mirrors" --data-urlencode "url=\$url" --data-urlencode "enabled=true" --data-urlencode "only_protected_branches=false")
    echo "\$gl_path: mirror created (HTTP \$code)"
  fi
  [ "\$code" = "200" ] || [ "\$code" = "201" ] || { echo "MIRROR-FAIL \$gl_path (HTTP \$code)"; exit 1; }
}

setup_mirror "homelab%2Fhomelab-core" "$GITLABCOM_CORE_USER" "$GITLABCOM_CORE_TOKEN" "homelab3964716/homelab-core"
setup_mirror "homelab%2Fhomelab-orchestrator" "$GITLABCOM_ORCH_USER" "$GITLABCOM_ORCH_TOKEN" "homelab3964716/homelab-orchestrator"

PAT_ID=\$(curl -sf -H "PRIVATE-TOKEN: \$T" "\$API/personal_access_tokens/self" | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])')
curl -s -o /dev/null -X DELETE -H "PRIVATE-TOKEN: \$T" "\$API/personal_access_tokens/\$PAT_ID" && echo "root PAT revoked"
REMOTE
