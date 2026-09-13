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
