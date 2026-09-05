# Production-Readiness Audit — homelab-orchestrator

**Dátum:** 2026-09-05 · **Módszer:** Architect Skill audit-first (kód változtatás nélkül) · **Verditek:** ✅ megfelel · ⚠️ részleges · ❌ hiányzik

## Összkép

A kódminőség **a vibe-coded kategóriához képest kivételesen magas** (CI/CD, supply-chain, authz, graceful shutdown kiemelkedő). A fő hiányok az érettségi utolsó lépcsői: frontend hibafelület, hibakövetés, CD automatizmus, korlátlan lekérdezések.

---

## 1. Titkok & konfiguráció — ✅ erős

- ✅ Nulla beégetett titok a forrásban; `.env.example` példányok; gitignore rendben
- ✅ Induláskori validáció: JWT_SECRET erősség-ellenőrzés (`utils/jwt.ts:42-54`), DATABASE_URL kötelező
- ⚠️ **Nincs központi, séma-validált env-modul** — a `process.env` 67 fájlban szétszórva, csendes defaultokkal (elütött env-név = néma degradáció)

## 2. Biztonsági alapvonal — ✅/⚠️

- ✅ CORS fehérlista; rate-limit rétegzett (auth 10/15p, exchange 5/15p) Redis-alapon, CF-Connecting-IP kulcsolással
- ✅ Argon2id (64MB, t=3); refresh token rotation; cookie-k httpOnly/secure/sameSite
- ✅ Szerveroldali, objektum-szintű autorizáció (`requireOrg`, `canAccessService`); zod a route-ok 80%-án
- ✅ CI: pnpm audit, Trivy (CRITICAL+HIGH blokkol), Semgrep, TruffleHog, SBOM, Cosign+SLSA provenance
- ❌ **Nincs Content-Security-Policy** (`index.ts:213-237`) — a fő XSS-védelmi réteg hiányzik
- ⚠️ **Shell-interpoláció titkokkal** (`services/apex/sso.ts:166`) — clientSecret/discoveryUrl escape-elés nélkül shell parancsba
- ⚠️ **Tokenek a JSON választestben is** (`session.ts:105,307`) — az httpOnly-cookie értékét csökkenti
- ⚠️ Webhook token query-paramban (`webhooks.ts:20,93`) — logokba/history-be szivárog
- ⚠️ Rate-limit azonosító spoofolható headereken múlik (biztonságos csak a Cloudflare-en keresztül)

## 3. Típusbiztonság & hibakezelés — ⚠️

- ✅ Központi error middleware, strukturált hibaforma, stack trace nem szivárog; zod integráció
- ✅ Kiemelkedő graceful shutdown (SIGTERM, BullMQ drain, 35m grace, `index.ts:322-364`)
- ✅ 89 tesztfájl; auth/MFA/rate-limit hibaútak jól fedettek
- ⚠️ **~621 `any`** (web 388, api 233), többsége indoklás nélkül — legforróbb: `ServiceDetail.tsx`, `Marketplace.tsx`, `monitor.ts`, `deploy-engine.ts`
- ❌ **Nincs Error Boundary** a frontenden; Dashboard/Servers **hibaállapot nélkül** (sikertelen query = csendes üres képernyő)
- ⚠️ **6 route-fájl body-validáció nélkül:** `session.ts`, `backchannel.ts`, `oidc.ts`, `invites.ts`, `billing.ts`, `webhooks.ts`
- ⚠️ **Nem-idempotens jobok vak retry-ja** (`attempts: 3` mindenhol: backup-create, deploy-service, vm-snapshot) + minden próbálkozásnál FAILED email
- ⚠️ OpenBao HTTP hívások és SMTP **timeout nélkül** (megakadt szolgáltatás = végtelen várakozás)

## 4. Adatbázis, teljesítmény, caching — ✅/⚠️

- ✅ 87 index, 54 modellen; migrációk verziózottak; CI migration-test; Prisma statement_timeout 30s + slow-query log
- ⚠️ **Korlátlan lekérdezések:** job log-ok (`jobs.ts:128`), SSE replay (`events.ts:80`), monitoring `/resources` (720 óra sor!), `/slo` (30 nap memóriában)
- ⚠️ `Job` táblán nincs `(orgId, createdAt)` összetett index a forró listához
- ⚠️ Cache: `setOrgSetting()` invalidáció nélkül (60s stale); `cacheAside`-ban nincs stampede-védelem; SCAN-alapú invalidáció a BullMQ-val közös Redisen
- ✅ Frontend kódhasítás + immutable asset cache + index.html no-cache

## 5. CI/CD & megfigyelhetőség — ✅/❌

- ✅ Pipeline: lint, typecheck, tesztek, e2e, SAST, migration-test minden MR-en; image-ek digestre pinelve
- ❌ **Nincs automatikus CD** — az élesítés kézi SSH + `--no-cache` build (a dokumentált cache-gödrökkel)
- ❌ **CI config hiba:** a `release` job `stage: release`-t deklarál, ami nincs a `stages:` listában → tagelt buildnél a pipeline el sem indul
- ❌ **Nincs hibakövetés (Sentry)** — a hibák csak konténer-logban (podman system reset-nél elvész)
- ⚠️ `/metrics` + alert-motor az app**on belül** van, amit monitoroz — független scrape/alert út nincs
- ⚠️ Web unit-tesztek sosem futnak CI-ban; bundle-budget script nincs bekötve
- ✅ Pino JSON log + correlation ID (AsyncLocalStorage) + redaction-lista; ops runbook-ok (`docs/operations/`)

---

## Top 10 teendő (súly szerint, fázisba rendezve)

| #   | Teendő                                                                         | Kockázat                           |
| --- | ------------------------------------------------------------------------------ | ---------------------------------- |
| 1   | CSP header + duplikált security-middleware takarítás                           | XSS-védelem                        |
| 2   | Frontend Error Boundary + hibaállapotok (Dashboard/Servers)                    | fehér képernyő élesben             |
| 3   | Sentry (kliens+szerver) + rollback a migrate-deploy hibára                     | vakság élesben                     |
| 4   | Korlátlan lekérdezések paginálása (job logs, /resources, /slo, SSE replay)     | idővel degradálódó API             |
| 5   | Idempotens job-kezelés: külön retry-policy, FAILED-email csak végső attemptnél | dupla backup/snapshot              |
| 6   | CD pipeline (a CI által épített, aláírt image-ből) + release-stage javítás     | emberi hiba, élesítési káosz       |
| 7   | Központi env-séma (zod-validáció induláskor)                                   | néma konfig-hibák                  |
| 8   | OpenBao/SMTP timeout-ok                                                        | megakadó requestek, worker-blokkok |
| 9   | `sso.ts` shell-interpoláció megszüntetése (env-átadás paraméterként)           | command injection potenciál        |
| 10  | `Job(orgId, createdAt)` index; `setOrgSetting` cache-invalidation              | lassulás, stale adat               |

_Az eredeti Architect Skill 5 fázisa (Config → Security → Robustness → Performance → Prod/Monitoring) ennek megfelelően kitölthető; a kapuk: 377+1 teszt zöld, CSP jelen, Sentry élő, EXPLAIN-ellenőrzés, CD-zöld pipeline._
