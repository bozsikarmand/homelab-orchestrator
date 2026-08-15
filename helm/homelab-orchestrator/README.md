# Homelab Orchestrator Helm Chart

Deploys the Homelab Orchestrator API and Web UI on Kubernetes.

## Prerequisites

- Kubernetes 1.28+
- Helm 3.12+
- A `CONFIG_ENCRYPTION_KEY` (32+ byte hex/base64 string)

## Install

```bash
helm upgrade --install homelab-orchestrator ./helm/homelab-orchestrator \
  --namespace homelab --create-namespace \
  --set secrets.configEncryptionKey="$(openssl rand -hex 32)" \
  --set secrets.postgresPassword="$(openssl rand -base64 24)" \
  --set secrets.redisPassword="$(openssl rand -base64 24)" \
  --set image.api.tag=latest \
  --set image.web.tag=latest
```

## Production notes

- Set `postgresql.enabled=false` and `redis.enabled=false` and point to external
  managed Postgres/Redis clusters for high availability.
- Use `ingress.enabled=true` with your Ingress controller (e.g. Traefik, NGINX).
- Use `persistence.tfWorkspaces.storageClass` with a `ReadWriteMany` capable
  storage class if you run more than one API replica.
- Supply secrets via `secrets.existingSecret` instead of plain values.
