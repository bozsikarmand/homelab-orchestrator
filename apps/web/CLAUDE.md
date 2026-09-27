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

## Design system (de-vibe-coding baseline)

Every UI change MUST follow this baseline — it exists so generated code
cannot drift into generic AI-visual convergence (neon palettes, decorative
glows, emoji icons, card-in-card nesting, rainbow accent tabs, meaningless
status dots). The detailed rationale lives in the ui-design skill; the
rules below are the enforcement contract.

- **Tokens:** the only accent is the `accent` ramp (teal) in `src/index.css`
  `@theme`; neutrals are `zinc` ONLY. Never introduce another hue. Semantic
  status colors come from muted emerald/amber/red pairs. Dark mode is surface
  levels + typography — gradients/glows are forbidden.
- **Existing components are the style guide.** For any new surface, match
  `PageHeader`, `src/components/ui/Button.tsx`, `StatusBadge`. Do not invent
  ad-hoc styling for new components.
- **Motion:** the product has exactly three patterns: `transition`
  (colors+transform, 150ms), `animate-spin` (loading), `animate-pulse`
  (skeletons). Buttons add tactile `active:scale-[0.96]` (never below 0.95).
  No other animation, no `transition-all`, no custom durations.
- **Data in mono:** IDs, IPs, tokens, timestamps, versions render with
  `font-mono`.
- **Contrast (WCAG 2.2 AA):** body text ≥4.5:1 — hence `text-zinc-500` is
  the floor for small text (never `zinc-400` on light surfaces); UI borders
  and focus rings ≥3:1. Status colors never carry meaning alone — pair with
  icon or label (`StatusBadge` is the only dot source).
- **Layout:** app shell is fixed (240px sidebar, 1200px content). Desktop-
  first; no one-off breakpoint classes. Viewport height uses `h-dvh` /
  `min-h-dvh`, never `h-screen` (mobile dynamic-viewport bug).
- **i18n:** every user-facing string goes through `t()` with keys in all
  three locales; `src/locales/locales.test.ts` structurally guards coverage
  (run the tests — mocks hide locale bugs).
- **Empty states** tell the user what is missing and the ONE action that
  fills it — never a bare empty render, never grey "No data" text alone.
