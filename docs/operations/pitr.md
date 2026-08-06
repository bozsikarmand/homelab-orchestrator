# Point-in-Time Recovery (PITR) for the Orchestrator Database

The orchestrator stores all state in PostgreSQL. PITR combines:

1. **Weekly base backups** (`POSTGRES_BASEBACKUP` job) — a full `pg_basebackup`
   snapshot taken every Sunday at 01:00 UTC by default.
2. **Continuous WAL archiving** — every completed transaction is copied to
   `/wal-archive` inside the `homelab-db` container.

Together these allow restoring the database to any point in time from the
oldest available base backup up to the last archived WAL segment.

## Enabling PITR

New deployments already have WAL archiving enabled in `docker-compose.yml`.
For upgrades from older deployments, run:

```bash
./scripts/enable-pitr.sh
```

Then enable the `postgres-basebackup-weekly` schedule in
**Settings > Backup Schedules**.

## What is backed up

- `POSTGRES_BASEBACKUP` restic snapshot tags: `postgres-basebackup`, `ts:<iso>`
- The snapshot contains:
  - `base/` — gzipped tar base backup from `pg_basebackup -Ft -z -X stream`
  - `wal-archive/` — copy of archived WAL segments at backup time
  - `backup.manifest.json` — metadata for restore

## Restoring to a point in time

> ⚠️ This is a destructive operation. Stop the orchestrator API first and work
> on a clone if possible.

### 1. Stop the API and prepare a restore directory

```bash
docker compose stop api web
docker compose exec postgres bash
mkdir -p /tmp/pitr-restore/base /tmp/pitr-restore/wal
```

### 2. Restore the latest base backup snapshot

On the orchestrator host:

```bash
docker compose exec api restic restore latest --tag postgres-basebackup \
  --target /tmp/pitr-restore
```

Or restore a specific snapshot:

```bash
docker compose exec api restic snapshots --tag postgres-basebackup
docker compose exec api restic restore <snapshot-id> --target /tmp/pitr-restore
```

### 3. Extract the base backup

```bash
cd /tmp/pitr-restore
tar -xzf base/base.tar.gz -C /tmp/pitr-restore/newdata
```

### 4. Configure recovery

Create `newdata/recovery.signal` and edit `newdata/postgresql.auto.conf`:

```ini
restore_command = 'cp /wal-archive/%f %p'
recovery_target_time = '2026-08-05 14:30:00+00'
recovery_target_action = 'promote'
```

Remove `newdata/postmaster.pid` if it exists.

### 5. Start Postgres with the restored data

The cleanest approach is to replace the `postgres_data` Docker volume:

```bash
docker compose stop postgres
docker compose rm postgres
# Backup old data volume first
docker run --rm -v homelab-db_postgres_data:/source -v /tmp/old-postgres:/backup alpine tar czf /backup/old-postgres.tar.gz -C /source .
# Replace with restored data
docker run --rm -v homelab-orchestrator_postgres_data:/target -v /tmp/pitr-restore/newdata:/source alpine cp -a /source/. /target/
docker compose up -d postgres
```

Postgres will replay WAL segments until `recovery_target_time`, then promote
itself to read/write.

### 6. Verify and restart the stack

```bash
docker compose logs -f postgres
docker compose up -d api web
```

## Retention

- WAL archive lives in the named Docker volume `pg_wal_archive` and is
  included in every weekly base backup snapshot.
- Restic snapshots are pruned by the daily `backup-cleanup` job using the
  schedule's configured retention (default 28 days).
- The Docker WAL volume will grow continuously; monitor disk usage and
  prune old restic snapshots to free space.

## Limitations

- PITR only covers the orchestrator's own PostgreSQL database, not service VM
  data. Use `VM_SNAPSHOT`, `SERVICE_DATA`, or APEX-specific backups for those.
- Recovery target must be within the retention window of the oldest base backup.
- WAL archiving requires the `postgres` container to keep running; if the
  container is down for an extended period, WAL segments generated in that
  window are lost.
