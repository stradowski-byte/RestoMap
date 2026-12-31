import {
  fetchAndParseItemDetails,
  fetchAndParseMenu,
  parseMenuFromHtml,
} from '../../server/menuParser';
import { normalizeInputUrl } from './urlSafety.worker';
import type { ParsedMenuResult } from '../../src/types/app';

export interface Env {
  /** Comma-separated allowed origins (e.g. "https://user.github.io,http://localhost:3000") or "*". */
  ALLOWED_ORIGINS?: string;
  /** Optional shared Bearer token secret set in Cloudflare Worker Settings -> Variables and Secrets. */
  WORKER_AUTH_TOKEN?: string;
}

function constantTimeEquals(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function isAuthorized(request: Request, env: Env): boolean {
  const requiredToken = (env.WORKER_AUTH_TOKEN || '').trim();
  if (!requiredToken) return true;
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice(7).trim();
  if (!provided) return false;
  return constantTimeEquals(provided, requiredToken);
}

function getCorsHeaders(request: Request, env: Env): HeadersInit {
  const origin = request.headers.get('Origin') || '';
  const rawAllow = (env.ALLOWED_ORIGINS || '*').trim();
  const hasAuth = Boolean((env.WORKER_AUTH_TOKEN || '').trim());

  let allowOrigin = '';
  if (rawAllow === '*') {
    // Never emit wildcard "*" on authenticated endpoints; echo request origin only when present.
    allowOrigin = hasAuth ? origin : origin || '*';
  } else {
    const allowedList = rawAllow
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    if (origin && allowedList.includes(origin.replace(/\/+$/, ''))) {
      allowOrigin = origin;
    }
  }

  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
  }
  return headers;
}

function jsonResponse(
  data: unknown,
  status: number,
  request: Request,
  env: Env
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getCorsHeaders(request, env),
    },
  });
}

async function readJsonBody(request: Request, maxBytes: number): Promise<Record<string, unknown> | null> {
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (contentLength > maxBytes) return null;
  const text = await request.text();
  if (text.length > maxBytes) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: getCorsHeaders(request, env),
      });
    }

    if (!isAuthorized(request, env)) {
      return jsonResponse(
        {
          ok: false,
          error: 'Nieprawidłowy lub brakujący token dostępu (Authorization: Bearer).',
        },
        401,
        request,
        env
      );
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return jsonResponse(
        {
          ok: true,
          runtime: 'cloudflare-worker',
          authRequired: Boolean((env.WORKER_AUTH_TOKEN || '').trim()),
        },
        200,
        request,
        env
      );
    }

    if (url.pathname === '/api/parse-menu' && request.method === 'POST') {
      const body = await readJsonBody(request, 32_768);
      const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
      const normalized = normalizeInputUrl(rawUrl);
      if (!normalized) {
        return jsonResponse(
          {
            ok: false,
            error: 'Podaj poprawny publiczny adres strony (np. https://example.com).',
          },
          400,
          request,
          env
        );
      }

      const result = await fetchAndParseMenu(normalized.toString());
      return jsonResponse(result, result.ok ? 200 : 502, request, env);
    }

    if (url.pathname === '/api/parse-item-details' && request.method === 'POST') {
      const body = await readJsonBody(request, 32_768);
      const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
      const normalized = normalizeInputUrl(rawUrl);
      if (!normalized) {
        return jsonResponse(
          {
            ok: false,
            url: rawUrl,
            components: [],
            tags: [],
            error: 'Nieprawidłowy adres URL pozycji menu.',
            parseTimeMs: 0,
          },
          400,
          request,
          env
        );
      }

      const result = await fetchAndParseItemDetails(normalized.toString());
      return jsonResponse(result, result.ok ? 200 : 502, request, env);
    }

    if (url.pathname === '/api/parse-html' && request.method === 'POST') {
      const startedAt = Date.now();
      const body = await readJsonBody(request, 2_000_000);
      const rawHtml = typeof body?.html === 'string' ? body.html : '';
      const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
      if (rawHtml.trim().length < 20) {
        return jsonResponse(
          {
            ok: false,
            error: 'Wklej pełniejszy kod HTML strony (minimum 20 znaków).',
          },
          400,
          request,
          env
        );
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
          htmlBytes: new TextEncoder().encode(rawHtml).byteLength,
          steps: [
            {
              stage: 'Tryb offline (wklejony HTML)',
              detail: `Przetworzono lokalnie w Cloudflare Worker (${(new TextEncoder().encode(rawHtml).byteLength / 1024).toFixed(1)} KB)`,
              status: 'ok',
              elapsedMs: 0,
            },
            ...(parsed.diagnostics?.steps || []),
          ],
        },
      };
      return jsonResponse(result, 200, request, env);
    }

    return jsonResponse({ ok: false, error: 'Not Found' }, 404, request, env);
  },
};
