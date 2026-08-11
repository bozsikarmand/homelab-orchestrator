# Titokkezelési és működési szabályok

## Cél

A Homelab Orchestrator és a hozzá kapcsolódó infrastruktúra kezelése során
**semilyen körülmények között nem szabad jelszavakat, API tokeneket,
privát kulcsokat vagy más titkokat kinyomtatni** a konzolra, logokba,
chat üzenetekbe, vagy verziókövetésbe.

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

## Ellenőrzőlista új környezet telepítésekor

- [ ] `.env` létrehozva, `0640` jogosultsággal
- [ ] `secrets/` könyvtár létrehozva, `0700` jogosultsággal
- [ ] `POSTGRES_PASSWORD`, `JWT_SECRET`, `CONFIG_ENCRYPTION_KEY`,
      `REDIS_PASSWORD` generálva
- [ ] `PVE_INSECURE_TLS=false`
- [ ] Proxmox CA cert betöltve a `secrets/` könyvtárba
- [ ] `OPENBAO_TLS_SKIP_VERIFY=false`
- [ ] SSH `StrictHostKeyChecking` nincs kikapcsolva
