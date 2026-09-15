# APEX end-to-end smoke tests

Playwright smoke suite for the deployed APEX/ORDS apps. Complements the
utPLSQL suites (PL/SQL logic) — this layer only proves the app is served
and the login flow is intact.

## Prerequisites

Environment variables:

| Variable            | Purpose                                                              |
| ------------------- | -------------------------------------------------------------------- |
| `APEX_E2E_BASE_URL` | ORDS base URL, e.g. `https://apex.example.com/ords/r/apex/workspace` |
| `APEX_E2E_USER`     | workspace test user (optional; skips the login test when unset)      |
| `APEX_E2E_PASSWORD` | workspace test user password                                         |

## Run

```bash
cd packages/services/apex/e2e
npm ci
npx playwright install chromium
npx playwright test
```

## CI

The `apex-e2e` job (manual, allow_failure) in the orchestrator
`.gitlab-ci.yml` runs this suite with the Playwright image. Deep page
logic should be tested in utPLSQL (`../scripts/sql/ut/`) instead — keep
this suite shallow and fast.
