import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchAndParseItemDetails,
  fetchAndParseMenu,
  parseMenuFromHtml,
} from './server/menuParser';
import { normalizeInputUrl } from './server/urlSafety';
import type { ParsedItemDetailsResult, ParsedMenuResult } from './src/types/app';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Simple bounded in-memory cache (5 min TTL, max 80 entries)
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 80;
const menuCache = new Map<string, { expiresAt: number; data: ParsedMenuResult }>();

function getCachedMenu(key: string): ParsedMenuResult | null {
  const entry = menuCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    menuCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCachedMenu(key: string, data: ParsedMenuResult): void {
  if (menuCache.size >= CACHE_MAX) {
    const oldestKey = menuCache.keys().next().value;
    if (oldestKey) menuCache.delete(oldestKey);
  }
  menuCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data });
}

const ITEM_CACHE_MAX = 160;
const itemCache = new Map<string, { expiresAt: number; data: ParsedItemDetailsResult }>();

function getCachedItem(key: string): ParsedItemDetailsResult | null {
  const entry = itemCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    itemCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCachedItem(key: string, data: ParsedItemDetailsResult): void {
  if (itemCache.size >= ITEM_CACHE_MAX) {
    const oldestKey = itemCache.keys().next().value;
    if (oldestKey) itemCache.delete(oldestKey);
  }
  itemCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data });
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '32kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/parse-menu', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const skipCache = req.body?.refresh === true;

    const normalized = normalizeInputUrl(rawUrl);
    if (!normalized) {
      res.status(400).json({
        ok: false,
        error: 'Podaj poprawny publiczny adres strony (np. https://example.com).',
      });
      return;
    }

    const cacheKey = normalized.toString();
    if (!skipCache) {
      const cached = getCachedMenu(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }
    }

    const result = await fetchAndParseMenu(cacheKey);
    if (result.ok) {
      setCachedMenu(cacheKey, result);
    }
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/parse-item-details', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const normalized = normalizeInputUrl(rawUrl);
    if (!normalized) {
      res.status(400).json({
        ok: false,
        url: rawUrl,
        components: [],
        tags: [],
        error: 'Nieprawidłowy adres URL pozycji menu.',
        parseTimeMs: 0,
      });
      return;
    }
    const cacheKey = normalized.toString();
    const cached = getCachedItem(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }
    const result = await fetchAndParseItemDetails(cacheKey);
    if (result.ok) {
      setCachedItem(cacheKey, result);
    }
    res.status(result.ok ? 200 : 502).json(result);
  });

  // Offline HTML fallback parser (for geo-blocked or bot-protected sites)
  app.post('/api/parse-html', express.json({ limit: '2mb' }), (req, res) => {
    const startedAt = Date.now();
    const rawHtml = typeof req.body?.html === 'string' ? req.body.html : '';
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';

    if (rawHtml.trim().length < 20) {
      res.status(400).json({
        ok: false,
        error: 'Wklej pełniejszy kod HTML strony (minimum 20 znaków).',
      });
      return;
    }

    const normalized = rawUrl ? normalizeInputUrl(rawUrl) : null;
    const baseUrl = normalized ? normalized.toString() : 'https://wklejony-html.local/';
    const parsed = parseMenuFromHtml(rawHtml, baseUrl);
    const parseTimeMs = Date.now() - startedAt;

    const result: ParsedMenuResult = {
      ...parsed,
      ok: true,
      fetchedPages: 0,
      parseTimeMs,
      diagnostics: {
        ...parsed.diagnostics,
        redirects: [],
        htmlBytes: Buffer.byteLength(rawHtml, 'utf8'),
        steps: [
          {
            stage: 'Tryb offline (wklejony HTML)',
            detail: `Przetworzono lokalnie bez pobierania z sieci (${(Buffer.byteLength(rawHtml, 'utf8') / 1024).toFixed(1)} KB)`,
            status: 'ok',
            elapsedMs: 0,
          },
          ...(parsed.diagnostics?.steps || []),
        ],
      },
    };
    res.json(result);
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr =
      process.env.DISABLE_HMR === 'true' || Boolean(process.env.K_SERVICE);
    if (disableHmr) {
      process.env.DISABLE_HMR = 'true';
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url) { return url; }
export function createHotContext() {
  return {
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
    data: {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(disableHmr ? { hmr: false, ws: false } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MenuMapa server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
