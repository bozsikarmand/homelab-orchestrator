# Exit Strategy and Vendor Lock-in Mitigation

This document describes how to move away from the Homelab Orchestrator while keeping control of your data and infrastructure.

## 1. Data Export

### PostgreSQL (orchestrator state)

Run a dump from inside the API container or from any host with `postgresql16-client`:

```bash
# From the VM running the orchestrator
podman exec -i homelab-api pg_dump \
  --host postgres --username ${POSTGRES_USER} --dbname ${POSTGRES_DB} \
  --clean --if-exists --no-owner --no-privileges \
  > homelab_orchestrator_$(date +%Y%m%d).sql
```

Store the dump in `RESTIC_REPOSITORY` or another off-site backup location. Restore on any Postgres 16+ instance:

```bash
psql -U orchestrator -d homelab_orchestrator < homelab_orchestrator_YYYYMMDD.sql
```

### OpenBao secrets

Export all KV v2 secrets from a client with a root or orchestrator token:

```bash
export VAULT_ADDR=https://openbao.<your-domain>
export VAULT_TOKEN=<token>
bao kv list -format=json secret/services/ > services-list.json
# Iterate and export each service instance
bao kv get -format=json secret/services/<slug>/<id> > <slug>-<id>.json
```

For a full backup, use the OpenBao raft snapshot API:

```bash
curl -H "X-Vault-Token: $VAULT_TOKEN" \
  "$VAULT_ADDR/v1/sys/storage/raft/snapshot" \
  -o openbao-raft-snapshot_$(date +%Y%m%d).snap
```

### DNS and Cloudflare records

The orchestrator manages Cloudflare DNS records via Terraform state stored in `/data/tf-workspaces/<orgId>/<svcId>/`. Export the relevant state files:

```bash
tar -czf tf-workspaces_$(date +%Y%m%d).tar.gz /data/tf-workspaces
```

Cloudflare records can also be exported through the Cloudflare dashboard or API:

```bash
curl "https://api.cloudflare.com/client/v4/zones/<zone_id>/dns_records?per_page=500" \
  -H "Authorization: Bearer <token>" > cloudflare-dns-records.json
```

## 2. Proxmox Alternative

The orchestrator automates Proxmox VMs, but the underlying infrastructure is plain:

- **VMs**: Proxmox VMs created by the orchestrator are standard QEMU/KVM guests. You can manage them directly in the Proxmox UI or migrate them to another hypervisor (oVirt, libvirt/KVM, VMware, or cloud instances) by exporting disks with `qemu-img`.
- **Containers**: Docker/Podman workloads run inside the VMs and can be moved by copying compose files, container images, and volumes.
- **Terraform modules**: Every service under `packages/services/*/terraform/` is vanilla OpenTofu/Terraform. You can run `tofu plan` and `tofu apply` outside the orchestrator using the exported workspace state.

## 3. Moving Away from the Orchestrator

1. **Stop the stack**: `podman compose -f docker-compose.yml down`
2. **Capture backups**: database dump, OpenBao raft snapshot, `/data/tf-workspaces`, `/data/backups`, and `secrets/`.
3. **Extract service configurations**: each service's effective configuration and outputs are stored in the database (`Service.outputs`, `Service.credentials`). Export them via the API or directly from Postgres.
4. **Run Terraform/OpenTofu independently**: point `tofu` at the exported workspace directories and manage resources without the orchestrator UI.
5. **Migrate DNS**: move Cloudflare (or any other) DNS records to a new provider using the exported records.
6. **Decommission**: delete the orchestrator VM, containers, and volumes once all services are migrated.

## 4. Key Files to Preserve

- `homelab_orchestrator_YYYYMMDD.sql`
- `openbao-raft-snapshot_YYYYMMDD.snap` or `secret/services/` JSON exports
- `/data/tf-workspaces/**/*.tfstate`
- `/data/backups/**/*`
- `secrets/` (SSH keys, CA certificates, encryption keys)
- `.env` (without secrets, as a reference for environment variables)
