# MenuMapa Parser — Cloudflare Worker (zero sekretów w GitHubie)

Darmowy pośrednik CORS i pełny parser menu (JSON-LD, ChoiceQR, HTML/DOM, regex, Heyzine PDF) działający na darmowym planie Cloudflare Workers (100 000 zapytań dziennie).

## Opcja A — Bez terminala (1 minuta w przeglądarce)

1. W zainstalowanej aplikacji **MenuMapa** kliknij **Pobierz `menumapa-worker.js`** (ten plik zawiera wyłącznie kod parsera — zero sekretów).
2. Wejdź do **Cloudflare Dashboard → Workers & Pages → Create Worker**, nazwij go np. `menumapa-parser`, kliknij **Deploy**, a potem **Edit Code** i wklej zawartość pliku `menumapa-worker.js`.
3. W zakładce **Settings → Variables and Secrets** ustaw:
   - `ALLOWED_ORIGINS` = `https://<twoj-nick>.github.io` (ogranicza CORS tylko do Twojej strony)
   - *(opcjonalnie)* Secret `WORKER_AUTH_TOKEN` = własne tajne hasło (chroni Worker przed obcymi wywołaniami)
4. Skopiuj adres `https://menumapa-parser.<subdomena>.workers.dev` i wklej go w aplikacji **MenuMapa** (razem z opcjonalnym `WORKER_AUTH_TOKEN`).

## Opcja B — Lokalnie z Twojego komputera (Wrangler)

```bash
npm install
node cloudflare-worker/build.mjs
cd cloudflare-worker
npx wrangler login
npx wrangler deploy
# Opcjonalnie ustaw tajny token Bearer bezpośrednio w Cloudflare:
npx wrangler secret put WORKER_AUTH_TOKEN
```

Logowanie i wszystkie sekrety zostają wyłącznie u Ciebie na komputerze i w panelu Cloudflare — nic nie trafia na GitHub.
