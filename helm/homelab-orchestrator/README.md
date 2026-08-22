# Homelab Orchestrator Helm Chart

Deploys the Homelab Orchestrator API and Web UI on Kubernetes.

## Prerequisites

- Kubernetes 1.28+
- Helm 3.12+
- A configured SecretsBackend (OpenBao, Infisical, or Bitwarden) holding platform secrets
- Bootstrap secrets: PostgreSQL password, Redis password, API key hash secret, restic password

## Install

```bash
helm upgrade --install homelab-orchestrator ./helm/homelab-orchestrator \
  --namespace homelab --create-namespace \
  --set config.secretsBackend=openbao \
  --set config.openbaoUrl=https://openbao.example.com:8200 \
  --set secrets.postgresPassword="$(openssl rand -base64 24)" \
  --set secrets.redisPassword="$(openssl rand -base64 24)" \
  --set secrets.apiKeyHashSecret="$(openssl rand -base64 32)" \
  --set secrets.resticPassword="$(openssl rand -base64 32)" \
  --set secrets.openbao.roleId="<openbao-approle-role-id>" \
  --set secrets.openbao.secretId="<openbao-approle-secret-id>" \
  --set image.api.tag=latest \
  --set image.web.tag=latest
```

Or use an OpenBao token instead of AppRole:

```bash
  --set secrets.openbao.token="<openbao-token>"
```

## Production notes

- Set `postgresql.enabled=false` and `redis.enabled=false` and point to external
  managed Postgres/Redis clusters for high availability.
- Use `ingress.enabled=true` with your Ingress controller (e.g. Traefik, NGINX).
- Use `persistence.tfWorkspaces.storageClass` with a `ReadWriteMany` capable
  storage class if you run more than one API replica.
- Supply secrets via `secrets.existingSecret` instead of plain values.
