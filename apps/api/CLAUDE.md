# apps/api

Express + Prisma + BullMQ backend and job worker for Homelab Orchestrator.

## API-specific build/test commands

- `pnpm --filter @homelab/api build` — `prisma generate && tsc`.
- `pnpm --filter @homelab/api test` — Vitest (currently minimal coverage).
- `pnpm --filter @homelab/api exec prisma generate` — regenerate Prisma client.
- `pnpm --filter @homelab/api exec prisma migrate dev` — create/run migrations.

## Module boundaries

- `src/index.ts` — app bootstrap and router wiring.
- `src/routes/` — Express routers. `src/routes/services/index.ts` is the entry point for `/api/services`; it mounts `core.ts`, `game.ts`, and `apex.ts`.
- `src/services/` — business logic and external integrations.
- `src/jobs/` — BullMQ worker setup and job handlers.
- `src/providers/` — Proxmox/VM provider abstraction.
- `src/lib/` — Prisma client, queue, config, etc.

## API hard rules

- **DO NOT add new top-level routes in `src/index.ts` without considering frontend route collision.**
- **DO NOT change job handler signatures** (`handleXxx(job: Job)`) without updating `src/jobs/processor.ts` registration.
- **DO NOT introduce new Python dependencies or shell out to python** in runtime code. Python is only available at native module build time.
- **DO NOT modify `src/services/deploy/ssh.ts` without end-to-end SSH verification** against both the dev jump host and the production VM.
- **DO NOT change `src/routes/events.ts` SSE event format** without updating `apps/web/src/hooks/useJobLogs.ts`.
- Keep route files under `src/routes/services/` organized: core logic in `core.ts`, game-server helpers in `game.ts`, APEX-specific in `apex.ts`.
