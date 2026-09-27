#!/bin/bash
# install-wg-watchdog — systemd watchdog that re-establishes the atlas wg0
# tunnel when the handshake goes stale. The tunnel died silently ~5 times
# in one week (sleep/resume, stop-races, session expiry) — this makes those
# self-healing instead of a manual discovery.
#
# Run with sudo: scripts/install-wg-watchdog.sh
set -euo pipefail

[[ $EUID -eq 0 ]] || { echo "run with sudo"; exit 1; }

USER_NAME="${SUDO_USER:-abozsik}"
HOME_DIR="/var/home/$USER_NAME"

cat > "$HOME_DIR/.local/bin/wg-watchdog" <<'EOF'
#!/bin/bash
# Re-key the wg0 tunnel via wg-refresh when the handshake is older than 3
# minutes (or the interface is gone). Logs to the journal.
HS=$(sudo -n wg show wg0 latest-handshake 2>/dev/null || echo 0)
NOW=$(date +%s)
if [[ "$HS" -eq 0 ]] || (( NOW - HS > 180 )); then
  logger -t wg-watchdog "stale or missing handshake (age $((NOW-HS))s) — re-keying"
  "$HOME/.local/bin/wg-refresh" >/dev/null 2>&1 \
    && logger -t wg-watchdog "re-keyed successfully" \
    || logger -t wg-watchdog "ERROR: wg-refresh failed"
fi
EOF
chmod 755 "$HOME_DIR/.local/bin/wg-watchdog"
chown "$USER_NAME:$USER_NAME" "$HOME_DIR/.local/bin/wg-watchdog"

cat > /etc/systemd/system/wg-watchdog.service <<'EOF'
[Unit]
Description=wg0 tunnel watchdog — re-key when the handshake goes stale
After=network-online.target

[Service]
Type=oneshot
User=abozsik
ExecStart=/var/home/abozsik/.local/bin/wg-watchdog
EOF

cat > /etc/systemd/system/wg-watchdog.timer <<'EOF'
[Unit]
Description=wg0 watchdog every 2 minutes

[Timer]
OnBootSec=90
OnUnitActiveSec=120
Unit=wg-watchdog.service

[Install]
WantedBy=timers.target
EOF

cat > /etc/sudoers.d/wg-watchdog <<'EOF'
# The watchdog (and wg-refresh) re-keys the tunnel without a human present.
# Scoped to exactly the commands they run as root.
abozsik ALL=(root) NOPASSWD: /usr/bin/wg, /usr/bin/wg-quick, /usr/bin/ip, /bin/cp, /bin/sed, /usr/bin/tee, /usr/bin/systemctl start wg-quick@wg0, /usr/bin/systemctl stop wg-quick@wg0, /usr/bin/systemctl restart wg-quick@wg0
EOF
chmod 440 /etc/sudoers.d/wg-watchdog
visudo -cf /etc/sudoers.d/wg-watchdog >/dev/null

systemctl daemon-reload
systemctl enable --now wg-watchdog.timer

echo "wg-watchdog installed and armed (every 2 minutes; first check 90s after boot)"
