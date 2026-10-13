# AGENTS.md — Operating rules for coding agents (and humans)

This project is developed largely through AI agents. These rules keep the
codebase production-quality. The docs are the source of truth: read
`docs/design.md` and the relevant ADR (`docs/adr/`) before architectural work.

## Workflow (per feature)

1. **Plan first** — for anything beyond a trivial fix, write the plan down
   (issue, MR description, or a doc in `docs/`). Poke holes in it before
   implementing: security, failure modes, rollback.
2. **One feature per MR** — small, reviewable diffs. Never batch unrelated
   changes.
3. **Test before done** — colocated `*.test.ts` (vitest, globals on). New
   behavior needs a failing test first, then the fix. Run
   `pnpm --filter @homelab/api test -- --run` (and `/web`) before committing.
4. **Docs follow code** — changing deploy behavior → update
   `docs/operations/runbook.md`; changing secret handling →
   `docs/operations/secret-handling.md`; architectural decision → new ADR in
   `docs/adr/`; user-facing change → `CHANGELOG.md`.
5. **i18n** — new UI strings need keys in all three locales
   (`apps/web/src/locales/{en,hu-formal,hu-informal}.json`).

## Hard security rules (no exceptions)

- Never print secret values (API keys, tokens, passwords, private keys) into
  chat, logs, or command output — not even truncated. Length/hash/≤4-char
  prefixes only. A partial leak of a high-entropy secret is still a leak:
  rotate, don't truncate-trust.
- Never print key material of ANY kind into chat/history — public keys
  included. Fingerprints (sha256) are the only acceptable identifier. Key
  content travels in files (chmod 600) or clipboard-by-file; the human opens
  the file. (Rule learned 2026-10-13 after a deploy-key PUBLIC half was
  pasted into the transcript and a repo doc.)
- Move secrets in files (`chmod 600`), stdin, or rsync — never on command
  lines.
- If a secret leaks anyway: say so immediately and rotate (new → distribute →
  revoke old).
- Updating a JSON column (provider credentials, system_config): MERGE with
  `jsonb_set` / `||` — never replace the whole object. Unknown keys are easy
  to clobber and break later calls with errors far from the cause.
- `.env` must never contain secrets (production: only bootstrap non-sensitive
  config; the rest lives in the SecretsBackend / Docker secrets).

## Code conventions

- Validate all external input with zod; throw `AppError` with a stable `code`.
- Audit-log security-relevant actions (`audit`/`auditRequest`).
- Platform secrets are read via the SecretsBackend abstraction
  (`ConfigService`, OpenBao-first); never hardcode fallbacks to local AES.
- Coverage thresholds in the vitest configs are ratchets: raise them when you
  add tests, never lower.
- `scripts/verify-pinning.mjs` must keep passing: no floating tags in the
  service catalogue, no `curl | bash` without checksum verification.

## Known invariants (learned the hard way — do not regress)

- **Deploy chain launch**: run `deploy-from-bootstrap.sh` as a systemd **user** unit (`systemd-run --user`, linger enabled) — plain `nohup` children die with the ssh session's logind scope, and system-level units run in an SELinux context where `rsync_t` cannot exec ssh (repo-copy rsyncs fail with IPC code 14).
- **Phases run as tiered parallel batches** (foundation → git-stack → consumers), one log per phase under `/home/deploy/phase-logs-*/`. A failed phase aborts later tiers and points at its log file — tail those, not the main log, when debugging. The DAG itself is declarative (`PHASE_DAG` in the script); `scripts/check-deploy-chain.sh` (CI gate) asserts it stays in sync with the phase functions, enforces the VM memory floor, and runs the whole chain in `DRY_RUN` mode (every remote op stubbed) so fresh-cycle failure modes surface in CI, not on the next deploy.
- **GitLab PAT `expires_at` is DATE-granular and dies at midnight**: a token minted with `expires_at = 1.hour.from_now` (same calendar day) is already expired at the next auth check — the API answers 401 `token_expired`. Always mint with `2.days.from_now` or more. (Learned 2026-10-13.)
- **Fresh cycle orchestrator images**: the self-hosted GitLab has no green pipeline yet, so the chain auto-falls back to LOCAL_BUILD (loud WARN). Re-deploy after the first green pipeline to restore digest pinning + provenance; provenance failures are a hard gate, never a fallback.
- **VM memory floor**: 1024 MB VMs OOM-kill cloud-final's dnf at first boot (wireguard/traefik hit this; now 2048 MB). Keep new workspaces at ≥2048.

- **MFA path matching**: `middleware/auth.ts` matches exempt paths against
  `req.originalUrl` (routers strip `/api` from `req.path`). Login/`/me`
  payloads must carry `orgs[].requireMfa` and `mfaEnrolled` or the enrollment
  gate never triggers.
- **SSH keys need the trailing newline**: `bws-secrets.sh` push preserves exact
  bytes (`$(cat)` strips trailing newlines; OpenSSH rejects key files without
  the final newline). Don't "simplify" that.
- **Orchestrator containers**: production uses external datastores
  (PostgreSQL HA + Redis cluster VMs); `podman compose up -d --no-deps api|web`
  is the way to restart app containers — a plain `up` tries to recreate
  services that no longer exist.
- **Deploy builds**: `--no-cache` builds orphan layers; the deploy prunes after
  itself. The pnpm store cache mount makes repeat builds fast.
- **Provider credentials shape**: `tokenId`, `tokenSecret`, `endpoint`,
  `insecureTls`, `defaultNode` (not `node`), `sshJumpHost` (`user@host`).

## CI

GitLab CI (`.gitlab-ci.yml`, self-hosted runner) runs: lint, typecheck,
pinning, OpenAPI sync, unit tests with coverage, builds, SBOM, Trivy image
scans, dependency-audit, SLSA provenance, release on tags. Quality
ratchets (see `docs/operations/code-quality.md`): circular-dependency
check (madge), module-boundary rules (dependency-cruiser), dead-code
check (knip); SonarQube scan is manual and activates only when the
`SONAR_HOST_URL` + `SONAR_TOKEN` CI variables exist. Renovate runs on a
weekly schedule (needs the `RENOVATE_TOKEN` CI variable + schedule). The
GitHub repo is a mirror — CI lives on GitLab.

Runner storage guard: container build jobs run `scripts/ci-storage-guard.sh`
first, which prunes the host podman store through the mounted socket when
per-commit images pile up (prevents "no space left on device" build
failures); both runner VMs (general 115 + dedicated build 117) additionally
have a weekly `runner-storage-prune` systemd timer (homelab-core
`provisioner-gitlab-runner`).

Runner isolation (security-follow-ups #1, 2026-09-30): two runner VMs, split
by tags — the general runner (115) runs `tags: [homelab, podman, ci]` jobs
(plus untagged), the build runner (117, `run_untagged=false`) runs only
`tags: [homelab, podman, build]` jobs (`container-api`, `container-web`,
`verify-provenance`, `trivy-*`). The `ci` tag matters: GitLab matches job
tags as a SUBSET of runner tags, so without it the build runner would also
absorb validate jobs. When touching job tags, keep the two sets disjoint. A
new runner must register exactly the tags its job class carries or those
jobs stall pending.

Oracle/APEX testing: utPLSQL suites live in
`packages/services/apex/terraform/modules/provisioner-db/scripts/sql/ut/`
(same dir as the LIB packages they test) and run via `scripts/run-utplsql.sh`
against the APEX DB VM over SSH. Clean separation: the framework installs
into its own UT3 schema, the test packages compile into LIB_TEST (grants +
synonyms), and the LIB application schema is never modified by the harness
(CI job `oracle-tests` — the homelab DB VM is not always up, so the job is
informational unless the project sets ORACLE_TESTS_BLOCKING=true, which
makes it a hard gate; needs the `ORACLE_TEST_SSH_KEY` +
`ORACLE_LIB_PASSWORD` CI variables). The harness supports two database
executors: UT_EXECUTOR=ssh for the homelab jump-host topology, and
UT_EXECUTOR=direct for a local sqlplus with direct network access
(ORACLE_SYS_CONNECT / ORACLE_TEST_CONNECT) — tenant setups.
APEX UI smoke tests (Playwright) live in `packages/services/apex/e2e/`
(manual `apex-e2e` CI job).
