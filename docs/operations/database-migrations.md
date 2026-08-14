# Database Migrations

Database schema changes are managed with [Prisma Migrate](https://www.prisma.io/docs/orm/prisma-migrate). The `scripts/migrate.sh` helper automates the release migration flow.

## Running migrations

Set `DATABASE_URL` and run the helper from the project root:

```bash
DATABASE_URL="postgresql://user:password@host:5432/homelab_orchestrator" ./scripts/migrate.sh
```

The script performs the following steps in order:

1. Generates the Prisma client (`prisma generate`).
2. Applies pending migrations (`prisma migrate deploy`).
3. Validates the Prisma schema (`prisma validate`).
4. Checks migration status and reports the latest applied migration.

## During releases

For a production release:

1. Build the API container image.
2. Start the new container. The entrypoint runs `prisma migrate deploy` automatically before starting the server.
3. If you need to run migrations manually (e.g. during a maintenance window or before rolling out the new container), use `scripts/migrate.sh`.

## Creating a new migration

After changing `apps/api/prisma/schema.prisma`, run:

```bash
cd apps/api
pnpm exec prisma migrate dev --name <descriptive_name>
```

Review the generated migration SQL before committing it.

## Verification

`scripts/migrate.sh` fails if:

- `DATABASE_URL` is not set.
- Any migration fails to apply.
- Prisma schema validation fails.
- There are pending migrations after the deploy step.
