# Titokkezelési és működési szabályok

## Cél

A Homelab Orchestrator és a hozzá kapcsolódó infrastruktúra kezelése során
**semilyen körülmények között nem szabad jelszavakat, API tokeneket,
privát kulcsokat vagy más titkokat kinyomtatni** a konzolra, logokba,
chat üzenetekbe, vagy verziókövetésbe.

## Cél

## Két széf modell (2026-09-25-től)

- **Bitwarden (BWS)** = **kizárólag a deploy elindításához kellő** bootstrap-kit:
  SSH kulcsok (`homelab-ssh-*`), a deploy-config blob (`homelab-deploy-config`),
  Cloudflare tunnel token, GitLab runner token, R2/restic kulcsok. Ez a
  minimális készlet, ami egy üres gépet deploy-hosttá tesz; a
  `bws-secrets.sh push/fetch` szinkronizálja (lásd lent).
- **OpenBao** = **minden egyéb titok**: a deploy által generált gépi
  jelszavak, tokenek, SA secretjek ÉS az admin jelszavak is (orchestrator,
  grafana, gitlab-ce, keycloak) — ezeket a rendszer generálja
  (`ensure_secret`, CSPRNG), és azonnal a backendbe tárolja. Emberi
  hozzáférésük szükség esetén a vaultból (admin jelszavak) vagy a
  szolgáltatás saját bejelentkezéséből történik.
- Szabály: **ha egy titok nem a deploy elindításához kell, Bitwardenben sem
  tároljuk** — generálódik és OpenBao-ban él.

## Alapszabályok

1. **Soha ne írj ki titkot**
   - Ne nyomtasd ki a `.env` fájl tartalmát.
   - Ne másold be teljes konfigurációkat, amelyek titkokat tartalmaznak.
   - Ne használj `echo`, `cat`, `env`, `printenv` parancsokat titkok
     megjelenítésére.

2. **Maszkolás minden kimeneten**
   - Ha parancs kimenetét meg kell osztani, szűrd ki a titkokat:
     ```bash
     some-command 2>&1 | grep -vE 'PASSWORD|SECRET|KEY|TOKEN|PASS'
     ```
   - Használj helyettesítő karaktereket (pl. `***`) ahol csak lehetséges.

3. **Csak biztonságos csatornákon kommunikálj titkokat**
   - Jelszavak cseréje csak privát, titkosított csatornán történhet.
   - Soha ne küldj titkot emailben, chatben vagy verziókövetésben.

4. **Fájlok és jogosultságok**
   - Privát kulcsok: `0600`
   - `.env` fájl: `0640`, csak a szükséges felhasználóknak
   - CA certek és egyéb nem-privát kulcsok: `0644`

5. **Szivárgás eseti eljárás**
   - Ha egy titok véletlenül kikerült, azonnal:
     1. Forgasd le (rotate) az érintett titkot.
     2. Ellenőrizd a kapcsolódó szolgáltatásokat.
     3. Jegyezd fel az esetet a rendelkezésre álló incidens-kezelő
        folyamatban.

## Elfogadott parancsminták

### Jelszó generálása

```bash
openssl rand -hex 32
```

A hex formátumú jelszó biztonságos az SQL és shell parancsokban is.

### `.env` frissítése titok nélkül

```bash
sed -i 's/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=<új_jelszó>/' .env
```

Az `<új_jelszó>` helyére a generált értéket írd, de ne nyomtasd ki.

### PostgreSQL jelszó csere

```bash
podman exec -i homelab-db psql -U orchestrator -d homelab_orchestrator <<PSQL
ALTER USER orchestrator WITH PASSWORD '<új_jelszó>';
PSQL
```

### CA cert lekérdezése

```bash
ssh root@proxmox 'cat /etc/pve/pve-root-ca.pem' > secrets/pve-ca.crt
chmod 600 secrets/pve-ca.crt
```

## Tiltott parancsok

- `cat .env`
- `env | grep PASS`
- `podman exec homelab-api env`
- `echo $POSTGRES_PASSWORD`
- `psql -c "... PASSWORD '$JELSZO' ..."` közvetlenül a terminálban

## Mentés és visszaállítás

- Adatbázis backup titkosítása ajánlott.
- Backup fájlok ne tartalmazzanak plaintext titkokat, ha lehetséges.
- Régi backupokat rendszeresen törölni kell.

### Terraform state-ek munkaállomás-mentése (2026-09-25-től)

A `deploy-homelab.sh` a futás alatt 60 másodpercenként menti a workspace
state-eket a bootstrap VM-ről. **Plaintext mappamentés nincs többé:**
a state-ek egy `mktemp -d` (0700) ideiglenes könyvtárba érkeznek, onnan a
`restic` egy titkosított repóba (`~/.local/state/homelab/state-backup.repo`,
alapértelmezett) snapshotol, majd az ideiglenes könyvtár törlődik. A repó
jelszava a `$SECRETS_DIR/state-backup-password` fájlban (0600, generálódik
az első futáskor). Ha a restic vagy a jelszó nem elérhető, a mentés
**kihagyódik** — szándékosan nincs plaintext tartalék.

- Visszaállítás: `RESTIC_PASSWORD=$(cat /tmp/opencode/state-backup-password) restic -r ~/.local/state/homelab/state-backup.repo restore <snapshot> --target <cel>`
- A korábbi `infrastructure/terraform/workspaces-state-backup/` plaintext
  könyvtár (élő admin-jelszavakkal a state-ekben) törölve; egyetlen
  titkosított snapshot őrzi a történelmét.

### At-rest plaintext leltár és kiosztás (2026-09-25 audit)

Cél: titkítatlan jelszó sehol ne pihenjen; köztes fájl csak tmpfs-en (RAM).

| Felület                                    | Állapot                                                                                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Munkaállomás SECRETS_DIR (`/tmp/opencode`) | ✅ tmpfs + 0600 — rebootkor elvész                                                                                                             |
| Orchestrator VM `secrets/` + `.env`        | ✅ 0600; `.env` szándékosan titokmentes                                                                                                        |
| Bootstrap env + workspace state-ek         | ✅ env 0600; tfstate terraform alap 0600; a gép deploy végén megsemmisül                                                                       |
| Service state-ek a pg backendben           | ✅ a conn_str jelszó nélküli; hitelesítés `PGUSER/PGPASSWORD` env-ből (a jelszó nem kerül argv-be, logba vagy workspace state-be) — `cfac826b` |
| State-mentések a munkaállomáson            | ✅ restic-titkosítva, plaintext tartalék nincs                                                                                                 |
| Deploy-logok                               | ✅ maszkolva (`96babfd4`) + hot-patch az élő containeren                                                                                       |

Kiosztásra vár (tmpfs-render minta: OpenBao agent template → `/run/<svc>/`,
a szolgáltatás onnan olvas, lemezen sosem jelenik meg):

- [ ] **grafana `admin-credentials.json`** (monitoring VM) — provisioner írja → agent-render
- [ ] **gitlab-ce `backup.env`** (116) — cron source-olja → boot-time render egység + `/run/gitlab-ce/backup.env`
- [ ] **wireguard `peers/*.conf`** (112) — kliens privát kulcsok → a szerver oldali privát kulcs törlése átadás után / tárolás OpenBao-ban, render igény szerint
- [ ] mysql/mongodb modulok — nincsenek telepítve; újratelepítés előtt agent-render mintával

**Implementációs terv (a deploy adja az AppRole-t a VM-eknek):** a
`deploy-from-bootstrap.sh` már rendelkezik az OpenBao AppRole
hitelesítőkkel az orchestrator számára — ugyanaz a két fájl kerül a
gitlab/monitoring/wg VM-ekre is (`run_on` + printf, 600), minden modul
kap egy boot-time render-egységet (agent template → `/run/<svc>/`), a
cron/systemd pedig onnan olvas. A `wg-refresh` ezután a laptop-configot
a vaultból tölti le, nem a VM-ről. Ciklus-validálással: egy friss deploy
után ellenőrizni, hogy a fájlok csak tmpfs-en léteznek.

## Ellenőrzőlista új környezet telepítésekor

- [ ] `.env` létrehozva, `0640` jogosultsággal
- [ ] `secrets/` könyvtár létrehozva, `0700` jogosultsággal
- [ ] `./scripts/generate-secrets.sh` lefuttatva a Docker secret fájlokhoz
      (`secrets/postgres_password`, `secrets/redis_password`)
- [ ] A konfigurált SecretsBackend (OpenBao/Infisical/Bitwarden) elérhető,
      és a platform titkok (`RESTIC_PASSWORD`, `AWS_*`, `STRIPE_*`,
      `LICENSE_SECRET`, `SMTP_PASS`, `PVE_API_TOKEN`, `MAXMIND_LICENSE_KEY`)
      betöltődnek onnan az induláskor. A bootstrap titkok
      (`JWT_SECRET`, `API_KEY_HASH_SECRET`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`)
      Docker secret fájlokból érkeznek.
- [ ] `PVE_INSECURE_TLS=false`
- [ ] Proxmox CA cert betöltve a `secrets/` könyvtárba
- [ ] `OPENBAO_TLS_SKIP_VERIFY=false`
- [ ] SSH `StrictHostKeyChecking` nincs kikapcsolva

## BWS (Bitwarden Secrets) gép-szinkron és kulcsrotálás

A `scripts/bws-secrets.sh` `push`/`fetch` parancsaival öt fájl szinkronizálódik
a BWS projektbe/ -ből (`~/.config/homelab/bws.env` gépi fiók tokennel):

| BWS kulcs                       | Helyi útvonal                          |
| ------------------------------- | -------------------------------------- |
| `homelab-deploy-config`         | `~/.config/homelab/deploy-config.json` |
| `homelab-ssh-homeserver`        | `~/.ssh/homeserver`                    |
| `homelab-ssh-terraform-deploy`  | `~/.ssh/terraform-deploy`              |
| `homelab-ssh-gitlab-deploy-key` | `~/.ssh/gitlab-deploy-key`             |
| `homelab-cf-tunnel-token`       | `/tmp/opencode/cf-tunnel-token`        |

Szabályok:

- A push **bájtosan őrzi** a fájlt (a `$(cat)` levágta a záró újsort, és az
  OpenSSH az END sor utáni `\n` nélkül visszautasította a kulcsot —
  javítva). A fetch után a kulcsfájlok azonnal használhatók.
- A pinned hivatalos `bws` CLI-t használja (auto-letöltés); a `bws secret
edit` `--value=` formában hívódik, mert a space-es forma a
  `-----BEGIN`-et zászlónak értelmezte.
- **Kulcsrotálás menete**: új kulcspár → `homeserver` pub fel a Proxmox
  `/root/.ssh/authorized_keys`-be → `terraform-deploy` pub fel a GitLab repók
  Deploy Keys oldalára (read-only, write nem kell — a VM-ek csak klónoznak) →
  `gitlab-deploy-key` pub fel a GitLab fiók SSH kulcsaihoz (auth key) →
  `bws-secrets.sh push`. A régi kulcsokat a GitLab UI-n és a Proxmoxról törölni.

## F-P2d-006: titkok betöltése a konfigurált SecretsBackend-ből

A magas érzékenységű titkokat a következő sorrendben kell kezelni:

1. **Bootstrap titkok** — ezeknek elérhetőnek kell lenniük a konténer
   indulása előtt:
   - `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `JWT_SECRET`, `API_KEY_HASH_SECRET`,
     `RESTIC_PASSWORD`: production környezetben Docker secret fájlban tárolandók
     (`secrets/postgres_password`, `secrets/redis_password`, `secrets/jwt_secret`,
     `secrets/api_key_hash_secret`, `secrets/restic_password`).
   - A SecretsBackend hitelesítési adatai (pl. `OPENBAO_URL`,
     `OPENBAO_ROLE_ID`, `OPENBAO_SECRET_ID` vagy Infisical/Bitwarden tokenek)
     szintén elérhetők kell legyenek env-ben vagy Docker secretben.
2. **Többi titok** — betöltődnek a konfigurált SecretsBackendből az
   `apps/api/src/scripts/load-backend-secrets.ts` segítségével, mielőtt a fő
   Node.js folyamat elindul. A `docker-entrypoint.sh` shell-alapú betöltőt
   használ OpenBao-hoz, Infisical/Bitwarden esetén pedig a Node.js scriptet.
   A környezeti változókban már szereplő értékek megőrzik az elsőbbséget.
3. **Rotáció** — a Platform Secrets UI vagy `/api/settings/platform-secrets`
   végponton keresztül végrehajtott rotáció frissíti a titkosított
   `SystemConfig` sort (OpenBao Transit), a SecretsBackend KV tükröt és a
   Docker secret fájlt (ha írható). A `POSTGRES_PASSWORD` és `REDIS_PASSWORD`
   esetében a Docker secret fájlokat a gazdagépen is frissíteni kell a
   konténer újraindítása előtt.

## Service-ek OpenBao-készsége

Az orchestrator repóban minden service definíció (`packages/services/*/service.yaml`)
deklarálja az `openbao_address`, `openbao_role_id` és `openbao_secret_id`
változókat, és a hozzá tartozó Terraform wrapper modulok is fogadják ezeket.
Ez azt jelenti, hogy az orchestrator készen áll arra, hogy bármely service-hez
OpenBao AppRole hitelesítést biztosítson.

### Agent-ready VM-ek

A helyi Terraform modulok (APEX `cloud-init-db`/`cloud-init-web`,
`container-service`, `docker-host`, `container-host`) a cloud-init `runcmd`
segítségével előkészítik a VM-et az OpenBao Agent fogadására:

- Létrehozzák az `openbao-agent` rendszerfelhasználót.
- Létrehozzák a `/etc/openbao-agent`, `/etc/openbao-agent/templates` és
  `/var/lib/openbao-agent/rendered` könyvtárakat.
- Letöltik és telepítik a `bao` binárist (`/usr/local/bin/bao`).

A tényleges AppRole credentialt és az agent konfigurációt az orchestrator
deploy engine adja át SSH-n a deploy után. Ezért **a Secret ID nem kerül a
Terraform state-be vagy a Proxmox cloud-init user_data-jába**.

Egyes service-eknél (`traefik`, `gitlab-ce`) az agent telepítése és a titkok
renderelése már magában a Terraform apply során megtörténik a
`homelab-core/provisioner-openbao-agent` modullal, így a service provisioner
a renderelt fájlokból olvashatja ki az értékeket.

### `openbaoAgentTemplates`

A `traefik` és `gitlab-ce` service-eknél már deklaráltuk az
`openbaoAgentTemplates` blokkokat. Ezek alapján a deploy engine automatikusan
rendereli a platform-titkokat a VM-re az alábbi útvonalakra:

| Service | Titok | Cél fájl |
|---|---|---|---|
| traefik | `cloudflare_token` | `/var/lib/openbao-agent/rendered/cloudflare-token` |
| gitlab-ce | `smtp_password` | `/var/lib/openbao-agent/rendered/smtp-password` |
| gitlab-ce | `restic_password` | `/var/lib/openbao-agent/rendered/restic-password` |
| gitlab-ce | `restic_aws_secret_access_key` | `/var/lib/openbao-agent/rendered/restic-aws-secret-access-key` |

Hosszabb távon az `apex` service-hez is hasonló template-ekkel kerülnek a
schema-jelszavak és egyéb runtime titkok a VM-re, az egységes orchestratoros
irány szerint.

### Downstream változtatások

A `homelab-core` moduljai (`provisioner-proxy`, `provisioner-gitlab-ce`,
`provisioner-openbao-agent`) módosítva lettek, hogy a titkokat ne Terraform
változókon, hanem az OpenBao Agent által renderelt fájlokból olvassák:

- `provisioner-proxy`: ha a `cloudflare_tunnel_token` Terraform változó üres,
  a `/var/lib/openbao-agent/rendered/cloudflare-token` fájlból tölti be a
  Cloudflare Tunnel tokent.
- `provisioner-gitlab-ce`: az `smtp_password`, `restic_password` és
  `restic_aws_secret_access_key` értékeket a megfelelő renderelt fájlokból
  olvassa be, ha a Terraform változók üresek.
- `provisioner-openbao-agent`: most már fogadja a `template_configs` listát,
  és a megadott template-eket telepíti az agentbe, majd elindítja azt.

#### Migráció meglévő telepítésekhez

A `traefik` és `gitlab-ce` service-eknél az érintett titkok már nem folynak
át a Terraform state-en az új deploy-oknál, mert az orchestrator
`variableMapping`-ből eltávolította őket. A meglévő VM-eken azonban a titkok
még lehetnek a régi helyen (pl. `/tmp/cf_tunnel_token.txt` vagy a
GitLab env-fájlban). Egy újra-deploy alkalmával az agent rendereli az új
fájlokat, és a provisioner onnan olvassa ki az értékeket.
