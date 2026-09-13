# Code quality tooling

Four ratchets guard maintainability and project structure. All run in CI
(`.gitlab-ci.yml`, `validate`/`test` stages) and locally via root scripts.
Like the coverage thresholds, they only ever tighten — never relax a gate
without a written reason.

## 1. Circular dependencies — madge

`pnpm run check:circular` (CI job `check-circular`)

Detects import cycles per workspace (api, web, shared, cli). The generated
Prisma client is excluded (machine-generated, intentionally
cross-referenced). Two historical "lazy cycles" that are deliberately
broken with dynamic `await import()` edges live in an allowlist inside
`scripts/check-circular.mjs`. **Never add new entries to that list** —
break the cycle (dynamic import or module extraction) instead.

## 2. Module boundaries — dependency-cruiser

`pnpm run check:boundaries` (CI job `check-boundaries`)

Enforces the layer rules from `apps/api/CLAUDE.md` as code:

- `providers/` is a leaf (no imports from app layers)
- `repositories/` are data access only (no services/routes/jobs/middleware)
- `services/` must not import routes or middleware; `jobs/log` (JobLogger)
  is the only allowed jobs import
- `routes/` must not touch jobs directly
- `lib/` must not import app layers
- web: `components|hooks|lib` must not import `pages` (tests exempt)

Rules live in `.dependency-cruiser.cjs`.

## 3. Dead code — knip

`pnpm run check:deadcode` (CI job `check-deadcode`)

Reports unused files, dependencies, devDependencies, unlisted and
duplicate dependencies. `knip.jsonc` lists the legitimate entry points
(ops scripts, container-entrypoint scripts, Playwright config) and a few
documented false positives (`@prisma/client` engines, `pino-pretty`
dynamic transport target, external binaries like `restic`).

**Ratchet follow-up:** unused _exports/types_ reporting is deliberately
disabled in `knip.jsonc` (`include` list) until the existing backlog is
cleaned; after the cleanup add `exports`, `nsExports`, `types`, `nsTypes`
to `include`.

## 4. SonarQube — maintainability dashboard

Self-hosted Community Edition. Optional: the `sonarqube` CI job is gated
on the `SONAR_HOST_URL` + `SONAR_TOKEN` variables and runs manually with
`allow_failure: true`, so it never blocks a pipeline.

Bring-up:

1. `SONAR_JDBC_PASSWORD=... docker compose -f docker/sonarqube/docker-compose.yml up -d`
   (put the password in `docker/sonarqube/.env` instead of the env var)
2. `ssh -L 9000:localhost:9000 <host>`, log in at `http://localhost:9000`
   (admin/admin → new password), create project `homelab-orchestrator`.
3. Generate a project token; set `SONAR_HOST_URL` and `SONAR_TOKEN` as
   masked CI variables (Settings → CI/CD → Variables).
4. The next pipeline offers the manual `sonarqube` job, fed with the
   unit-tests coverage artifacts (`sonar-project.properties` wires the
   lcov reports).

SonarQube CE computes the Maintainability Index, duplicated-block ratio
and code-smell counts per branch snapshot. Coverage correlation uses the
vitest lcov artifacts from the `unit-tests` job.
