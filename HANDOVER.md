# HANDOVER — MenuMapa (RestoMap)

Session continuity file. Update only the block between `STATE:START` and `STATE:END` on handover.

<!-- STATE:START -->
## Current State
- **Hosting Model:** Public GitHub repository (`RestoMap`) deploying static installable PWA to **GitHub Pages** (no Firebase, no database, zero GitHub Secrets).
- **Onboarding & BYOK Flow:**
  1. `PWAGate` enforces PWA installation in normal browser tabs; shows `Pomiń (podgląd testowy AI Studio)` strictly on `*.run.app`, `localhost`, or `127.0.0.1`.
  2. `ApiKeyModal` collects Google Maps API key (required) and optional Cloudflare Worker URL + optional Bearer token, stored strictly in device `localStorage`. Includes direct Google Cloud & Cloudflare links, `/api/health` connection tester, downloadable `menumapa-worker.js`, and inline two-step clear-all confirmation.
- **Parser Engine (Verified Benchmarks):**
  - Nova Sushi (`novasushi.com.pl`): 132 items (`Schema.org JSON-LD`) + lazy `Skład` dropdown.
  - Wytwórnia Sushi (`wytworniasushi.pl` -> `menu.wytworniasushi.pl`): 217 items (`ChoiceQR API`).
  - KokuSushi (`kokusushi.pl` -> `/menu/` -> Heyzine flipbook PDF): 179 items (`unpdf` 2-column extraction).
- **Cloudflare Worker (`cloudflare-worker/`):**
  - Bundles cleanly via `node cloudflare-worker/build.mjs` into `cloudflare-worker/dist/worker.js` and `public/menumapa-worker.js` (~1.8 MB raw / ~585 KB gzip).
  - Supports optional constant-time `WORKER_AUTH_TOKEN` Bearer auth with strict CORS (no wildcard `*` when auth is enabled).
- **Recent Fixes Verified:**
  - Removed all env secret lookups (`VITE_GOOGLE_MAPS_API_KEY`, `VITE_PARSER_API_BASE`, `GEMINI_API_KEY`) from client code, `.env.example`, and workflow.
  - Upgraded `esbuild` in `package.json` from `^0.25.0` to `^0.28.0` to resolve `vite@8.4.6` `ERESOLVE` conflict in GitHub Actions.
  - Fixed Vite 8 HMR WebSocket error in Cloud Run preview (`server.ts`: `hmr: false, ws: false` + lightweight `/@vite/client` stub when `K_SERVICE` or `DISABLE_HMR=true`).
  - Deleted leftover screenshots from `/public/assets/aistudio/` and added `rm -rf public/assets` to GitHub Pages build.
  - Switched `.github/workflows/deploy-pages.yml` to `ubuntu-24.04` with native git checkout (no `actions/checkout@v4` or `actions/setup-node@v4`).
  - Added `redactSensitiveText()` (`src/utils/redact.ts`) wrapping diagnostic reports in `MenuDrawer`.
  - Added inline two-step confirmation for clearing all BYOK credentials in `ApiKeyModal`.
- **Verification Status:**
  - `tsc --noEmit`: passing
  - `compile_applet` / `vite build`: passing
  - `node cloudflare-worker/build.mjs`: passing
  - Unit tests (`server/menuParser.test.ts`, `server/urlSafety.test.ts`, `src/utils/filters.test.ts`): 21/21 passing
  - Clean `npm install --dry-run` (empty dir with `package.json` only): exit code 0
  - Live Chromium check: 0 console errors, 0 warnings, `PORT_24678_CLOSED`

## Known Residual / Next Steps
- Push latest changes to GitHub and verify the `Deploy MenuMapa PWA to GitHub Pages` action completes green on `ubuntu-24.04`.
- User action (manual, optional): deploy `menumapa-worker.js` to Cloudflare Workers, set `ALLOWED_ORIGINS = https://<user>.github.io` and optional `WORKER_AUTH_TOKEN`, then paste Worker URL (+ token) into MenuMapa settings.
- Minor parser edge case: first dish on KokuSushi PDF page 3 (`i smażonymi pierożkami gyoza z kaczką`) has its leading line clipped from top-heading merge.
- User action (manual): remove any previously entered unused secrets in AI Studio Secrets or GitHub repository Secrets panels.
<!-- STATE:END -->
