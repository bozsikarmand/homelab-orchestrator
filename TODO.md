# Javítandók

## Hibák

- [ ] **Szerver státusz nem frissül automatikusan adopt után** — A ServerDetail oldalon az adopt job befejezése után a státusz nem frissül, kézi F5 szükséges. Megoldás: SSE/polling a job státusz figyeléséhez, és az adatok újratöltése befejezéskor.

- [ ] **Szerver státusz CONNECTED marad READY helyett** — Az adopt job után a szerver "Connected" státusszal jelenik meg "Ready" helyett. Az adopt handler vagy a státuszátmenet logika nem állítja READY-re.

- [ ] **MFA TOTP issuer név** — Az authenticator appban nem a beállított MFA_ISSUER ("Homelab Orchestrator") jelenik meg. Valószínűleg az app cache-eli a korábbi regisztrációt, de érdemes ellenőrizni az otpauth URI generálást.

## Hiányzó implementáció

- [ ] **Harden: Ansible playbook bekötése** — A `harden-server.ts` handler stubbolva van, csak megjelöli a szervert hardenedként. Az `infrastructure/ansible/playbooks/harden-proxmox.yaml` playbook futtatását be kell kötni (SSH-n keresztül, az Ansible runneren át).

## Megjegyzések

- Dev környezet: Podman (PostgreSQL 16 + Redis 7), API :3001, Web :5173
- Proxmox: 192.168.1.156:8006, node: tir
- Self-signed cert kezelés: NODE_TLS_REJECT_UNAUTHORIZED='0' (ideiglenes, prodban cert trust kell)
