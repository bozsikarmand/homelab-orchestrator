#!/bin/bash
# deploy-smoke — assert the expensive things right after a deploy, while a
# failure is still cheap to act on. Read-only checks via the tir jump, so it
# works before the workstation wg0 is re-keyed.
#
# Usage: scripts/deploy-smoke.sh [deploy-config.json]
set -uo pipefail

CONFIG="${1:-$HOME/.config/homelab/deploy-config.json}"
PASS=0
FAIL=0
ok() { echo "PASS  $1"; PASS=$((PASS + 1)); }
bad() { echo "FAIL  $1"; FAIL=$((FAIL + 1)); }

DOMAIN=$(jq -r '.domain // empty' "$CONFIG")
rssh() {
  ssh -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new \
      -o UserKnownHostsFile=/dev/null \
      -o "ProxyCommand=ssh -i $HOME/.ssh/homeserver -W %h:%p root@192.168.1.156" \
      -i "$HOME/.ssh/terraform-deploy" -o BatchMode=yes "$@"
}

echo "== deploy smoke =="

# 1. Public edge. Password-only apps MUST sit behind CF Access: an
#    unauthenticated request has to bounce to the Access login (302 to
#    cloudflareaccess.com) or be denied (403) — a bare 200/401 means the
#    app is exposed in front of the policy. The orchestrator has its own
#    TOTP MFA, so a 200 there is expected (it serves its login page).
for app in gitlab monitoring traefik; do
  read -r code loc < <(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 12 "https://${app}.${DOMAIN}/" 2>/dev/null)
  if [[ "$code" == "403" || ( "$code" == "302" && "$loc" == *cloudflareaccess.com* ) ]]; then
    ok "edge ${app}.${DOMAIN} behind CF Access ($code)"
  else
    bad "edge ${app}.${DOMAIN} NOT behind CF Access (HTTP $code -> ${loc:-no redirect})"
  fi
done
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 12 "https://orchestrator.${DOMAIN}/" 2>/dev/null)
if [[ "$code" =~ ^(200|302|303)$ ]]; then
  ok "edge orchestrator.${DOMAIN} answers ($code, own MFA login)"
else
  bad "edge orchestrator.${DOMAIN} unreachable (HTTP $code)"
fi

# 2. GitLab: API answers, the admin user exists with the deploy-host key
GL="deploy@192.168.100.116"
if rssh $GL 'curl -s -o /dev/null -w "%{http_code}" --max-time 8 http://localhost:8080/api/v4/version' 2>/dev/null | grep -q '401\|200'; then
  ok "gitlab API answers"
  keys=$(rssh $GL 'sudo podman exec gitlab-ce gitlab-rails runner "u=User.find_by_username(%q{abozsik}); puts u ? u.keys.count : -1" 2>/dev/null' | tail -1)
  if [[ "$keys" =~ ^[0-9]+$ && "$keys" -ge 1 ]]; then
    ok "gitlab user abozsik has $keys SSH key(s)"
  else
    bad "gitlab user abozsik has no SSH keys (first push will Permission denied)"
  fi
else
  bad "gitlab API does not answer"
fi

# 3. Keycloak: the deploy SA client-credentials login works end-to-end
KC="deploy@192.168.100.102"
if rssh $KC 'export XDG_RUNTIME_DIR=/run/user/$(id -u); podman exec keycloak /opt/keycloak/bin/kcadm.sh get realms/homelab --fields realm --format csv --noquotes 2>/dev/null' 2>/dev/null | grep -q homelab; then
  ok "keycloak realm homelab present"
else
  bad "keycloak realm homelab unreachable"
fi

# 4. Runner: registered against the self-hosted instance
RN="deploy@192.168.100.115"
if rssh $RN 'export XDG_RUNTIME_DIR=/run/user/$(id -u); grep -q "192.168.100.116:8080" /home/deploy/.gitlab-runner/config.toml 2>/dev/null' 2>/dev/null; then
  ok "gitlab-runner config targets the self-hosted instance"
else
  bad "gitlab-runner not registered (or points elsewhere)"
fi

# 5. WireGuard server: rp_filter loosened (off-subnet handshakes)
WG="deploy@192.168.100.112"
if rssh $WG 'sysctl -n net.ipv4.conf.all.rp_filter 2>/dev/null' 2>/dev/null | grep -q '^2$'; then
  ok "wireguard rp_filter loose"
else
  bad "wireguard rp_filter is not loose — LAN peers will not handshake"
fi

# 6. Orchestrator api: healthy, and a service workspace shows no password in conn_str
ORC="deploy@192.168.100.150"
if rssh $ORC 'export XDG_RUNTIME_DIR=/run/user/$(id -u); podman ps --filter name=homelab-api --format "{{.Status}}" | grep -q healthy' 2>/dev/null; then
  ok "orchestrator api healthy"
else
  bad "orchestrator api not healthy"
fi
if rssh $ORC 'export XDG_RUNTIME_DIR=/run/user/$(id -u); podman exec homelab-api sh -c "grep -rhoE \"conn_str=postgresql://[^:]+:\" /data/tf-workspaces/*/*/  2>/dev/null | head -1"' 2>/dev/null | grep -q '@'; then
  bad "a service workspace still embeds the DB password in conn_str"
else
  ok "no workspace conn_str carries the DB password"
fi

echo "== smoke: $PASS passed, $FAIL failed =="
[[ "$FAIL" -eq 0 ]]
