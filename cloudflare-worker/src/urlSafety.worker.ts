import type { ParserFailureCode, ParserLogEntry } from '../../src/types/app';

export interface SafeFetchResult {
  finalUrl: string;
  status: number;
  contentType: string;
  isPdf: boolean;
  html: string;
  htmlBytes: number;
  redirects: string[];
  steps: ParserLogEntry[];
}

export interface SafeFetchOptions {
  allowJson?: boolean;
  timeoutMs?: number;
}

export class SafeFetchError extends Error {
  failureCode: ParserFailureCode;
  finalUrl: string;
  httpStatus?: number;
  contentType?: string;
  redirects: string[];
  timeoutMs?: number;
  steps: ParserLogEntry[];

  constructor(params: {
    message: string;
    failureCode: ParserFailureCode;
    finalUrl: string;
    httpStatus?: number;
    contentType?: string;
    redirects?: string[];
    timeoutMs?: number;
    steps?: ParserLogEntry[];
  }) {
    super(params.message);
    this.name = 'SafeFetchError';
    this.failureCode = params.failureCode;
    this.finalUrl = params.finalUrl;
    this.httpStatus = params.httpStatus;
    this.contentType = params.contentType;
    this.redirects = params.redirects || [];
    this.timeoutMs = params.timeoutMs;
    this.steps = params.steps || [];
  }
}

const MAX_REDIRECTS = 4;
const MAX_BODY_BYTES = 2_500_000; // 2.5 MB
export const FETCH_TIMEOUT_MS = 12000;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
]);

export function normalizeInputUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
      return null;
    }
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    return null;
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (
    BLOCKED_HOSTNAMES.has(hostLower) ||
    hostLower.endsWith('.localhost') ||
    hostLower.endsWith('.local') ||
    hostLower.endsWith('.internal')
  ) {
    return null;
  }

  parsed.hash = '';
  return parsed;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleanIp = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(cleanIp)) {
    const parts = cleanIp.split('.').map(Number);
    if (parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && parts[2] === 2) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (cleanIp.includes(':')) {
    if (cleanIp === '::' || cleanIp === '::1') return true;
    if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true;
    if (cleanIp.startsWith('fe80:')) return true;
    if (cleanIp.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(cleanIp.slice(7));
    }
  }
  return false;
}

function assertPublicHostLiteral(url: URL, redirects: string[], steps: ParserLogEntry[]): void {
  const host = url.hostname.toLowerCase();
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    isPrivateOrReservedIp(host)
  ) {
    steps.push({
      stage: 'Walidacja SSRF',
      detail: `Zablokowano adres wewnętrzny lub prywatny: ${url.hostname}`,
      status: 'error',
    });
    throw new SafeFetchError({
      message: 'Zablokowano adres wewnętrzny lub prywatny ze względów bezpieczeństwa.',
      failureCode: 'ssrf_blocked',
      finalUrl: url.toString(),
      redirects,
      steps,
    });
  }
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`Odpowiedź przekracza limit ${(maxBytes / 1024 / 1024).toFixed(1)} MB.`);
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Odpowiedź przekracza limit ${(maxBytes / 1024 / 1024).toFixed(1)} MB.`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function safeFetchHtml(
  rawUrl: string,
  options?: SafeFetchOptions
): Promise<SafeFetchResult> {
  const effectiveTimeoutMs = options?.timeoutMs ?? FETCH_TIMEOUT_MS;
  const startedAt = Date.now();
  const steps: ParserLogEntry[] = [];
  const redirects: string[] = [];
  const elapsed = () => Date.now() - startedAt;

  let currentUrl = normalizeInputUrl(rawUrl);
  if (!currentUrl) {
    throw new SafeFetchError({
      message: 'Nieprawidłowy lub niedozwolony adres URL.',
      failureCode: 'ssrf_blocked',
      finalUrl: rawUrl,
      steps: [
        {
          stage: 'Walidacja URL',
          detail: `Odrzucono adres: ${rawUrl}`,
          status: 'error',
          elapsedMs: elapsed(),
        },
      ],
    });
  }

  steps.push({
    stage: 'Walidacja URL',
    detail: `Adres zaakceptowany: ${currentUrl.toString()}`,
    status: 'ok',
    elapsedMs: elapsed(),
  });

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertPublicHostLiteral(currentUrl, redirects, steps);

    let response: Response;
    try {
      response = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(effectiveTimeoutMs),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: options?.allowJson
            ? 'application/json,text/html,*/*;q=0.8'
            : 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8',
          'Accept-Language': 'pl-PL,pl;q=0.9,en;q=0.8',
        },
      });
    } catch (err) {
      const msg = (err as Error)?.message || String(err);
      const isTimeout =
        (err as Error)?.name === 'TimeoutError' ||
        (err as Error)?.name === 'AbortError' ||
        /timeout|aborted/i.test(msg);
      steps.push({
        stage: 'Pobieranie HTTP',
        detail: isTimeout
          ? `Serwer nie odpowiedział w ciągu ${effectiveTimeoutMs} ms (${currentUrl.toString()}).`
          : `Błąd połączenia z ${currentUrl.hostname}: ${msg}`,
        status: 'error',
        elapsedMs: elapsed(),
      });
      throw new SafeFetchError({
        message: isTimeout
          ? `Przekroczono limit czasu (${Math.round(effectiveTimeoutMs / 1000)} s) podczas oczekiwania na odpowiedź serwera.`
          : `Nie udało się połączyć z serwerem (${msg}).`,
        failureCode: isTimeout ? 'timeout' : 'network',
        finalUrl: currentUrl.toString(),
        timeoutMs: isTimeout ? effectiveTimeoutMs : undefined,
        redirects,
        steps,
      });
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new SafeFetchError({
          message: `Przekierowanie HTTP ${response.status} bez nagłówka Location.`,
          failureCode: 'http_error',
          finalUrl: currentUrl.toString(),
          httpStatus: response.status,
          redirects,
          steps,
        });
      }
      const nextUrl = new URL(location, currentUrl);
      if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
        throw new SafeFetchError({
          message: 'Zablokowano przekierowanie na niedozwolony protokół.',
          failureCode: 'ssrf_blocked',
          finalUrl: currentUrl.toString(),
          redirects,
          steps,
        });
      }
      nextUrl.hash = '';
      redirects.push(`${currentUrl.toString()} -> ${nextUrl.toString()} (HTTP ${response.status})`);
      steps.push({
        stage: 'Przekierowanie HTTP',
        detail: `HTTP ${response.status} -> ${nextUrl.toString()}`,
        status: 'ok',
        elapsedMs: elapsed(),
      });
      currentUrl = nextUrl;
      continue;
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const isPdf = contentType.includes('application/pdf') || /\.pdf(\?|$)/i.test(currentUrl.pathname);

    if (!response.ok) {
      const isBotBlock = response.status === 403 || response.status === 429 || response.status === 503;
      steps.push({
        stage: 'Odpowiedź HTTP',
        detail: `HTTP ${response.status} · Content-Type: ${contentType || 'brak'}`,
        status: 'error',
        elapsedMs: elapsed(),
      });
      throw new SafeFetchError({
        message: isBotBlock
          ? `Strona zablokowała automatyczne pobieranie (HTTP ${response.status}).`
          : `Serwer zwrócił błąd HTTP ${response.status}.`,
        failureCode: isBotBlock ? 'blocked_bot' : 'http_error',
        finalUrl: currentUrl.toString(),
        httpStatus: response.status,
        contentType,
        redirects,
        steps,
      });
    }

    steps.push({
      stage: 'Odpowiedź HTTP',
      detail: `HTTP ${response.status} · Content-Type: ${contentType || 'brak'}`,
      status: 'ok',
      elapsedMs: elapsed(),
    });

    if (isPdf) {
      return {
        finalUrl: currentUrl.toString(),
        status: response.status,
        contentType,
        isPdf: true,
        html: '',
        htmlBytes: 0,
        redirects,
        steps,
      };
    }

    const isAllowed =
      contentType.includes('text/html') ||
      contentType.includes('application/xhtml') ||
      contentType.includes('text/plain') ||
      (options?.allowJson && contentType.includes('application/json')) ||
      !contentType;

    if (!isAllowed) {
      throw new SafeFetchError({
        message: `Nieobsługiwany typ treści: ${contentType}`,
        failureCode: 'unsupported_content',
        finalUrl: currentUrl.toString(),
        httpStatus: response.status,
        contentType,
        redirects,
        steps,
      });
    }

    const buf = await readBodyWithLimit(response, MAX_BODY_BYTES);
    const html = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    steps.push({
      stage: 'Pobrano treść',
      detail: `${(buf.byteLength / 1024).toFixed(1)} KB (${html.length} znaków)`,
      status: 'ok',
      elapsedMs: elapsed(),
    });

    return {
      finalUrl: currentUrl.toString(),
      status: response.status,
      contentType,
      isPdf: false,
      html,
      htmlBytes: buf.byteLength,
      redirects,
      steps,
    };
  }

  throw new SafeFetchError({
    message: 'Zbyt wiele przekierowań podczas pobierania strony.',
    failureCode: 'http_error',
    finalUrl: currentUrl.toString(),
    redirects,
    steps,
  });
}

export async function safeFetchPdfBuffer(
  rawUrl: string,
  maxBytes = 10_000_000,
  timeoutMs = 15_000
): Promise<Uint8Array> {
  let currentUrl = normalizeInputUrl(rawUrl);
  if (!currentUrl) {
    throw new Error('Nieprawidłowy adres pliku PDF.');
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertPublicHostLiteral(currentUrl, [], []);
    const response = await fetch(currentUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'application/pdf,*/*;q=0.8',
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('PDF zwrócił przekierowanie bez nagłówka Location.');
      const nextUrl = new URL(location, currentUrl);
      if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
        throw new Error('Zablokowano przekierowanie na niedozwolony protokół.');
      }
      currentUrl = nextUrl;
      continue;
    }

    if (!response.ok) {
      throw new Error(`Serwer PDF odpowiedział błędem HTTP ${response.status}.`);
    }

    const contentLength = Number(response.headers.get('content-length') || '0');
    if (contentLength > maxBytes) {
      throw new Error(
        `Plik PDF jest zbyt duży (${(contentLength / 1024 / 1024).toFixed(1)} MB, limit ${(maxBytes / 1024 / 1024).toFixed(0)} MB).`
      );
    }

    return await readBodyWithLimit(response, maxBytes);
  }

  throw new Error('Zbyt wiele przekierowań podczas pobierania PDF.');
}
