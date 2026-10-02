# High-Availability Deployment

The orchestrator can run with multiple API and web replicas behind an in-stack
nginx load balancer.

## Topology

```
                 +-------+
   Internet ---->|  LB   |----> web replicas (2+)
                 | nginx |----> api replicas (2+)
                 +-------+
                    |
              shared services
            postgres (1)  redis (1)
```

- API replicas are stateless. Job workers run inside every replica; BullMQ
  deduplicates job execution via Redis.
- PostgreSQL and Redis are still single-instance in this compose topology. For
  full database/cache availability, run them as an external managed HA cluster
  and point the API replicas at those endpoints.

## Usage

```bash
docker compose -f docker-compose.yml -f docker-compose.ha.yml up -d
```

Tune replica counts via environment variables:

```bash
API_REPLICAS=3 WEB_REPLICAS=3 LB_HTTP_PORT=80 LB_API_PORT=3003 \
  docker compose -f docker-compose.yml -f docker-compose.ha.yml up -d
```

## What changed

- Fixed container names are removed so Compose can scale `api` and `web`.
- Host ports are removed from `api` and `web`; the `lb` service exposes
  `LB_HTTP_PORT` and `LB_API_PORT`.
- An `lb` service balances traffic across healthy replicas.

## Limitations

- Rolling updates restart all replicas simultaneously unless you use
  `docker compose up -d --scale api=3` separately.
- SSH/Terraform state volumes are shared; only one replica should run a
  specific job at a time (enforced by BullMQ job locks).

## Fleet datastores — current state and the PostgreSQL HA gap (2026-10-02)

Measured during the FDE fleet redeploy: the two cluster workspaces are both
multi-node-capable templates, but the chain instantiates them differently:

| Service                                    | Chain behaviour                                               | Actual topology                                               |
| ------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------------------- |
| Redis Cluster                              | workspace copied per node (106-108), cluster formed on node 0 | 3-node real cluster                                           |
| PostgreSQL HA (`workspaces/postgresql-ha`) | invoked **once** (`TF_VAR_vm_id=105`)                         | single-node Patroni — HA architecture with no failover target |

The "HA" in the Postgres name refers to the Patroni/etcd/HAProxy design, not
the deployed topology. Today's data protection for the Keycloak, orchestrator
and PowerDNS databases is the PITR/backup path (`pitr.md`, WAL archive +
restic), **not** redundancy: losing VM 105 stops all three databases until a
restore (RTO hours, RPO = last archive).

### Plan to close the gap (follow-up)

1. Two additional VM slots (118+) sized like 105 (4 GB RAM, 80 GB disk + FDE).
2. DCS: etcd on each Postgres node (the workspace already supports it) —
   3 nodes is the minimum sane quorum.
3. Chain: instantiate `postgresql-ha` per node like the Redis loop
   (`deploy-from-bootstrap.sh`), with patroni bootstrap + failover test.
4. Client path: HAProxy/pgBouncer endpoint, orchestrator `.env` re-point,
   app-level reconnect verification.
5. Backup story changes: PITR stays, plus WAL archiving from the leader only.
