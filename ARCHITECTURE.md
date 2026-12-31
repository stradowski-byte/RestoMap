# ARCHITECTURE — MenuMapa (RestoMap)

MenuMapa is a zero-secret, zero-AI Polish-UI Google Maps restaurant overlay PWA deployed statically to GitHub Pages, with an optional user-hosted Cloudflare Worker (and local Express dev server) providing CORS-free menu parsing.

## 1. System Topology

```text
+-------------------------------------------------------------------+
|                     User Device (Browser / PWA)                   |
|                                                                   |
|  App.tsx                                                          |
|   ├── [!standalone && !previewBypass] ──▶ PWAGate                 |
|   ├── [!mapsApiKey]                   ──▶ ApiKeyModal (Step 2)    |
|   └── [ready]                         ──▶ APIProvider + Workspace |
|                                            ├── MapCanvas          |
|                                            ├── SearchOverlay      |
|                                            ├── FilterPopover      |
|                                            ├── RestaurantListPanel|
|                                            ├── MenuDrawer         |
|                                            ├── UrlParserModal     |
|                                            ├── PWAInstallButton   |
|                                            └── OfflineIndicator   |
|                                                                   |
|  localStorage (BYOK only — never committed or sent to GitHub)     |
|   ├── menumapa.google_maps_api_key                                |
|   ├── menumapa.cloudflare_worker_url                              |
|   └── menumapa.cloudflare_worker_token                            |
+----------------+----------------------------------+---------------+
                 | (user's key)                     | (optional URL + Bearer)
                 ▼                                  ▼
   Google Maps JS & Places API         Parser Backend (same REST contract)
                                        ├── Cloudflare Worker (production)
                                        │   • cloudflare-worker/src/index.ts
                                        │   • urlSafety.worker.ts (Web APIs)
                                        │   • optional WORKER_AUTH_TOKEN
                                        │   • strict CORS allowlist
                                        └── Express Dev Server (local/preview)
                                            • server.ts (Vite middleware)
                                            • server/urlSafety.ts (DNS/TCP)
                                            • Cloud Run no-WS /@vite/client stub
```

## 2. Core Modules

### Frontend (`/src`)
- **`src/App.tsx`**: Root state machine enforcing `PWAGate` -> `ApiKeyModal` (required BYOK) -> `APIProvider` + `MenuMapaWorkspace`, plus `gmp-quota-exceeded` handling and reactive standalone/install listeners.
- **`src/components/PWAGate.tsx`**: Step 1 onboarding gate requiring PWA installation; exposes `Pomiń (podgląd testowy AI Studio)` strictly when `isPreviewOrLocalHost()` is true.
- **`src/components/ApiKeyModal.tsx`**: Step 2 BYOK onboarding and header settings modal with Google Maps key validation, optional Cloudflare Worker URL + Bearer token inputs, live `/api/health` connection tester, downloadable `menumapa-worker.js` link, external setup links, and inline two-step confirmation for clearing local data.
- **`src/components/MapCanvas.tsx`**, **`SearchOverlay.tsx`**, **`FilterPopover.tsx`**, **`RestaurantListPanel.tsx`**: Interactive Google Maps overlay, Places API (New) autocomplete and area search, rating/hours/price/diet filters, and quick actions (URL tester, API key settings, PWA install).
- **`src/components/MenuDrawer.tsx`**: Restaurant details (hours, reviews, contact links) and categorized menu viewer with expandable item ingredient dropdowns (lazy `/api/parse-item-details`), offline HTML paste fallback, Google search fallback, and redacted diagnostic reports (`redactSensitiveText`).
- **`src/components/PWAInstallButton.tsx`** & **`src/hooks/usePWAInstall.ts`**: Handles `beforeinstallprompt`, suppresses itself in standalone mode, and displays an iOS Safari installation guide modal.
- **`src/components/OfflineIndicator.tsx`**: Non-intrusive connectivity banner driven by `online`/`offline` events.
- **`src/utils/mapsKey.ts`**: `localStorage` persistence, validation, and masking for Google Maps API key (zero env fallbacks).
- **`src/utils/cloudflareSettings.ts`**: `localStorage` persistence for Worker URL and optional Bearer token, host detection (`isPreviewOrLocalHost`, `isStandalonePwa`), and `/api/health` connection check.
- **`src/utils/api.ts`**: Dynamic endpoint URL builder and `Authorization: Bearer` header injector backed strictly by `localStorage`.
- **`src/utils/redact.ts`**: Sanitizes `AIza...`, `ya29...`, `Bearer ...`, `Authorization:`, and key/token query parameters from diagnostic text.
- **`src/utils/filters.ts`**: Pure filtering, sorting, opening-hours computation, formatting, and `safeExternalHref()` helpers.

### Parser Engine (`/server` & `/cloudflare-worker`)
- **`server/menuParser.ts`**: Multi-strategy deterministic HTML/JSON parser:
  1. ChoiceQR public API (`/api/public/menu/full`, grosze pricing, split set `components[]`)
  2. Schema.org JSON-LD (`Menu` / `MenuSection` / `MenuItem`) + DOM enrichment (`detailsUrl`, descriptions)
  3. Embedded CMS/SPA JSON payloads
  4. HTML `<table>` / `<dl>` structures
  5. Cheerio DOM dish/price cards
  6. Unstructured regex price lines
  7. Internal `/menu` subpage discovery (including same-apex `menu.<apex>` / `karta.<apex>` fallback on timeout)
  8. Heyzine flipbook & direct PDF menu delegation
  9. `parseItemDetailsFromHtml()` for lazy ingredient dropdowns
- **`server/pdfMenuParser.ts`**: Pure-JS PDF text and two-column coordinate extractor using `unpdf` (`getDocumentProxy` with Y-row grouping and column splitting) plus Heyzine JSON-escaped CDN PDF URL discovery.
- **`server/urlSafety.ts`**: Node.js SSRF guard (`node:dns/promises` public IP verification, redirect validation, TCP connect probe on timeout, size limits for HTML/JSON/PDF).
- **`server.ts`**: Express server serving `/api/health`, `/api/parse-menu`, `/api/parse-item-details`, `/api/parse-html` with bounded in-memory TTL caches. In Cloud Run preview (`K_SERVICE` or `DISABLE_HMR=true`), disables Vite HMR/WS (`hmr: false, ws: false`) and serves a lightweight `/@vite/client` stub supporting `updateStyle`/`removeStyle` without WebSockets.
- **`cloudflare-worker/`**:
  - `src/index.ts`: Worker HTTP router with optional constant-time `WORKER_AUTH_TOKEN` Bearer auth and strict CORS (no wildcard `*` on authenticated endpoints).
  - `src/urlSafety.worker.ts`: Pure Web API replacement for `server/urlSafety.ts` (no Node built-ins).
  - `build.mjs`: `esbuild` bundler aliasing `../server/urlSafety` -> `src/urlSafety.worker.ts` to emit both `cloudflare-worker/dist/worker.js` and downloadable `public/menumapa-worker.js` (~1.8 MB raw / ~585 KB gzip).

## 3. PWA & CI/CD
- **`vite.config.ts`**: Dynamic `VITE_BASE_PATH` normalization (supports GitHub Pages project subpaths like `/RestoMap/`), `vite-plugin-pwa` manifest (`id`, `start_url`, `scope`, separate `any`/`maskable` PNG icons), Workbox precache excluding `menumapa-worker.js`, and Google Fonts `CacheFirst` runtime caching.
- **`public/`**: `icon.svg`, `pwa-192x192.png`, `pwa-512x512.png`, `pwa-maskable-512x512.png`, `apple-touch-icon.png` (180x180 PNG), plus gitignored build artifact `menumapa-worker.js`.
- **`.github/workflows/deploy-pages.yml`**: `ubuntu-24.04` native git checkout, `npm ci` (when `package-lock.json` exists) or `npm install --no-audit --no-fund`, removes `public/assets`, bundles `menumapa-worker.js`, builds static `dist/`, copies `404.html`, adds `.nojekyll`, and deploys to GitHub Pages with zero secrets.

## 4. API Contract (Shared by Express & Cloudflare Worker)
- `GET /api/health` -> `{ ok: true, runtime?, authRequired? }`
- `POST /api/parse-menu` `{ url, refresh? }` -> `ParsedMenuResult`
- `POST /api/parse-item-details` `{ url }` -> `ParsedItemDetailsResult`
- `POST /api/parse-html` `{ html, url? }` -> `ParsedMenuResult`
- When `WORKER_AUTH_TOKEN` is set on the Cloudflare Worker, all four endpoints require `Authorization: Bearer <token>` and return `401` otherwise.
