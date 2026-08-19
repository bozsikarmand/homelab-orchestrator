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

## Rollback strategy

Prisma Migrate does not generate automatic down-migrations. Every migration committed to `apps/api/prisma/migrations/` must be paired with a manually-written rollback script in `apps/api/prisma/migrations_rollback/`. Naming convention:

```
apps/api/prisma/migrations_rollback/<migration_name>_rollback.sql
```

Example for migration `20260814231650_add_session_mfa_verified`:

```sql
-- apps/api/prisma/migrations/down/20260814231650_add_session_mfa_verified_rollback.sql
ALTER TABLE "Session" DROP COLUMN IF EXISTS "mfaVerified";
```

### Performing a rollback

1. Put the application into maintenance mode or stop the API containers.
2. Identify the last good migration name from `prisma migrate status` or `_prisma_migrations`.
3. Apply rollback scripts in reverse chronological order until the desired migration:

   ```bash
   psql "$DATABASE_URL" -f apps/api/prisma/migrations/down/<latest_migration>_rollback.sql
   ```

4. Remove the rolled-forward migration rows from `_prisma_migrations` so Prisma sees them as pending again:

   ```sql
   DELETE FROM _prisma_migrations WHERE migration_name = '20260814231650_add_session_mfa_verified';
   ```

5. Restore the previous application version (container image or source) and start the API.
6. Verify schema with `pnpm exec prisma migrate status` and run smoke tests.

### Staging validation

Test every new rollback script in a staging database before release:

```bash
# 1. Apply latest migrations
DATABASE_URL="$STAGING_DATABASE_URL" pnpm db:migrate:prod

# 2. Apply the new rollback script
psql "$STAGING_DATABASE_URL" -f apps/api/prisma/migrations/down/<migration>_rollback.sql

# 3. Verify schema reverts and app starts
DATABASE_URL="$STAGING_DATABASE_URL" pnpm --filter @homelab/api build
DATABASE_URL="$STAGING_DATABASE_URL" pnpm --filter @homelab/api start
```

## Production migration commands

- **Development / local:** `pnpm db:migrate` (runs `prisma migrate dev`)
- **Production / CI:** `pnpm db:migrate:prod` (runs `prisma migrate deploy`)
- **Status check:** `pnpm db:migrate:status`

## Verification

`scripts/migrate.sh` fails if:

- `DATABASE_URL` is not set.
- Any migration fails to apply.
- Prisma schema validation fails.
- There are pending migrations after the deploy step.

A new migration is considered complete only when both the forward SQL and the corresponding `down/` rollback SQL are committed and validated in staging.
