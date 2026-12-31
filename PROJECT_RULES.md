# PROJECT_RULES — MenuMapa (RestoMap)

## 1. Zero-Secret & BYOK Security Policy (CRITICAL)
- Never commit API keys (`AIza...`), OAuth tokens (`ya29...`), Cloudflare tokens, passwords, or private email addresses to source code, `.env.example`, or Git.
- Keep `.env*` (except empty `.env.example`), `local.secrets.*`, `cloudflare-worker/dist/`, and `public/menumapa-worker.js` strictly in `.gitignore`.
- **No GitHub Actions Secrets:** The repository is public and deploys via GitHub Pages with **zero** repository secrets (`VITE_GOOGLE_MAPS_API_KEY` and `VITE_PARSER_API_BASE` must never be read from `import.meta.env` in client code).
- **100% Client-Side BYOK (`localStorage`):**
  - Users enter their own Google Maps API key (required) and optional Cloudflare Worker URL + optional Bearer token strictly inside the app after PWA installation.
  - All credentials stay in device `localStorage` (`menumapa.google_maps_api_key`, `menumapa.cloudflare_worker_url`, `menumapa.cloudflare_worker_token`) and are never logged or exported.
- **Log Redaction:** All diagnostic reports shown or copied in `MenuDrawer` must pass through `redactSensitiveText()` (`src/utils/redact.ts`).
- **Zero-Screenshot Policy:** Never commit or leave temporary uploaded screenshots in `/public/assets` (both locally and during CI build).

## 2. Hosting & Infrastructure (GitHub Pages + Optional Cloudflare Worker)
- **No Firebase / No Database:** Do not introduce Firebase, Firestore, or database dependencies unless explicitly requested.
- **Protected CI/CD Workflow (`/.github/workflows/deploy-pages.yml`):**
  - Runs on `ubuntu-24.04` using native `git init` / `git fetch` / `git checkout --force "${GITHUB_SHA}"` (no `actions/checkout@v4` or `actions/setup-node@v4` Node 20 deprecation warnings).
  - Removes `public/assets`, runs `node cloudflare-worker/build.mjs` (emitting downloadable `public/menumapa-worker.js` with zero secrets), builds static PWA via `npx vite build` with `VITE_BASE_PATH: /${{ github.event.repository.name }}/`, copies `dist/index.html` to `dist/404.html`, adds `.nojekyll`, and deploys to GitHub Pages.
- **Cloudflare Worker (`cloudflare-worker/`):**
  - Must reuse `server/menuParser.ts` + `server/pdfMenuParser.ts` via `urlSafety.worker.ts` (pure Web APIs, no `node:dns`/`node:net`).
  - Supports optional `WORKER_AUTH_TOKEN` verified with constant-time comparison and never emits `Access-Control-Allow-Origin: *` on authenticated endpoints.
  - Excluded from Workbox precache (`globIgnores: ['**/menumapa-worker.js']`) so PWA installs remain lightweight.
- **No Paid AI APIs:** Menu parsing uses deterministic code only (Schema.org JSON-LD, ChoiceQR JSON API, embedded JSON, HTML tables/dl, Cheerio DOM, regex, and `unpdf` PDF/Heyzine coordinate extraction).

## 3. Product, UI & Language Rules
- **UI Language:** Polish (`pl`) by default.
- **Project Files & Code Language:** Write documentation (`/PROJECT_RULES.md`, `/ARCHITECTURE.md`, `/HANDOVER.md`), code identifiers, and technical comments exclusively in English.
- **Visual Discipline:**
  - Palette: `slate-50`/`slate-100` surfaces, `white` cards, `emerald-700` primary accent, `Plus Jakarta Sans` / `DM Sans` / `JetBrains Mono`.
  - Zero-Pill discipline for static metadata (unboxed text separated by `·`) and `tabular-nums` on ratings, counts, prices, and timings.
- **Destructive Actions:** Clearing saved BYOK keys/settings must use inline two-step confirmation (`Potwierdź usunięcie` / `Anuluj`). Never use `window.alert`, `window.confirm`, or `window.open`.
- **Mandatory Onboarding Flow:**
  1. `PWAGate` (blocks regular browser tabs; preview bypass allowed strictly on `*.run.app`, `localhost`, or `127.0.0.1`).
  2. `ApiKeyModal` (Step 2 BYOK setup with direct Google Cloud and Cloudflare links, connection tester, and downloadable `menumapa-worker.js`).

## 4. Verification & Continuity Rules
- Always keep `/ARCHITECTURE.md` synchronized when system boundaries or modules change.
- Update only the `STATE:START`..`STATE:END` block in `/HANDOVER.md` on handover.
- Keep `server/menuParser.test.ts`, `server/urlSafety.test.ts`, and `src/utils/filters.test.ts` green alongside `tsc --noEmit`, `vite build`, and `node cloudflare-worker/build.mjs`.
