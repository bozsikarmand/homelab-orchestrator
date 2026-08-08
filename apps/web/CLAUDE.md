# apps/web

React + Vite frontend for Homelab Orchestrator.

## Web-specific build/test commands

- `pnpm --filter @homelab/web build` — `tsc -b && vite build`.
- `pnpm --filter @homelab/web test` — currently minimal; e2e via Playwright in `e2e/`.
- `pnpm --filter @homelab/web dev` — Vite dev server.

## Module boundaries

- `src/pages/` — top-level page components (ServerDetail, ServiceDetail, Marketplace, etc.).
- `src/components/` — reusable UI components and page-specific panels.
- `src/components/service-detail/` — panels used by `ServiceDetail.tsx`.
- `src/hooks/` — TanStack Query hooks and custom hooks like `useJobLogs`.
- `src/lib/` — API client, auth, toast, i18n setup.
- `src/locales/` — translation files.

## Web hard rules

- **DO NOT change route definitions in `src/App.tsx`** without checking backend route existence.
- **DO NOT change the API response parsing in `src/lib/api.ts`** without verifying backend contract.
- **DO NOT rename TanStack Query query keys** without checking all `invalidateQueries` callers.
- Keep service deploy form rendering in `src/pages/Marketplace.tsx` in sync with `packages/services/*/service.yaml` variable schemas.
- When adding new job-status polling, reuse `useJobLogs` or follow its SSE/REST fallback pattern.
