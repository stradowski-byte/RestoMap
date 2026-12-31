import dns from 'node:dns/promises';
import net from 'node:net';
import type { ParserFailureCode, ParserLogEntry } from '../src/types/app';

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
    // Reject non-http(s) explicit schemes like javascript:, file:, data:, ftp:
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

  // Strip fragment for fetching
  parsed.hash = '';
  return parsed;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleanIp = ip.replace(/^\[|\]$/g, '');
  const version = net.isIP(cleanIp);
  if (version === 4) {
    const parts = cleanIp.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (version === 6) {
    const lower = cleanIp.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    // IPv4-mapped IPv6 address ::ffff:a.b.c.d
    const v4Mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Mapped) {
      return isPrivateOrReservedIp(v4Mapped[1]);
    }
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (lower.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

export async function assertSafePublicUrl(url: URL): Promise<string[]> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTNAMES.has(hostname.toLowerCase())) {
    throw new Error('Dostęp do lokalnego lub zastrzeżonego adresu jest zablokowany.');
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Dostęp do prywatnego adresu IP jest zablokowany.');
    }
    return [hostname];
  }

  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error(`Nie udało się rozpoznać domeny: ${hostname}`);
  }

  if (!records.length) {
    throw new Error(`Brak rekordów DNS dla domeny: ${hostname}`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error('Docelowy adres wskazuje na sieć prywatną lub lokalną.');
    }
  }

  return records.map((r) => r.address);
}

function probeTcpConnect(host: string, port: number, timeoutMs = 2500): Promise<'open' | 'timeout' | 'error'> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: timeoutMs });
    let settled = false;
    const finish = (result: 'open' | 'timeout' | 'error') => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.once('connect', () => finish('open'));
    socket.once('timeout', () => finish('timeout'));
    socket.once('error', () => finish('error'));
  });
}

function detectCharset(contentType: string, bytes: Uint8Array): string {
  const headerMatch = contentType.match(/charset=([\w-]+)/i);
  if (headerMatch?.[1]) {
    return headerMatch[1].toLowerCase();
  }
  // Peek at first 2048 bytes as ASCII for <meta charset="...">
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 2048));
  const metaMatch =
    head.match(/<meta[^>]+charset=["']?([\w-]+)/i) ||
    head.match(/charset=([\w-]+)/i);
  if (metaMatch?.[1]) {
    return metaMatch[1].toLowerCase();
  }
  return 'utf-8';
}

function decodeHtmlBytes(bytes: Uint8Array, contentType: string): string {
  const charset = detectCharset(contentType, bytes);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

async function readBodyWithLimit(response: Response, limitBytes: number): Promise<Uint8Array> {
  const contentLength = Number(response.headers.get('content-length') || '0');
  if (contentLength > limitBytes) {
    throw new Error('Strona jest zbyt duża do przetworzenia (limit 2,5 MB).');
  }

  if (!response.body) {
    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > limitBytes) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export interface SafeFetchOptions {
  allowJson?: boolean;
  timeoutMs?: number;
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
    steps.push({
      stage: 'Walidacja URL',
      detail: `Nieprawidłowy lub niedozwolony adres: ${rawUrl}`,
      status: 'error',
      elapsedMs: elapsed(),
    });
    throw new SafeFetchError({
      message: 'Nieprawidłowy adres URL. Podaj poprawny adres http:// lub https://.',
      failureCode: 'ssrf_blocked',
      finalUrl: rawUrl,
      redirects,
      steps,
    });
  }

  steps.push({
    stage: 'Walidacja URL',
    detail: `Adres zaakceptowany: ${currentUrl.toString()}`,
    status: 'ok',
    elapsedMs: elapsed(),
  });

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let resolvedIps: string[] = [];
    try {
      resolvedIps = await assertSafePublicUrl(currentUrl);
      const ipSummary = resolvedIps.length > 0 ? ` → ${resolvedIps.slice(0, 3).join(', ')}` : '';
      steps.push({
        stage: 'Weryfikacja DNS',
        detail: `Domena ${currentUrl.hostname}${ipSummary} (publiczny, krok ${hop + 1})`,
        status: 'ok',
        elapsedMs: elapsed(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Błąd weryfikacji DNS.';
      const isSsrf = /lokaln|prywatn|zastrzeżon/i.test(msg);
      steps.push({
        stage: 'Weryfikacja DNS',
        detail: msg,
        status: 'error',
        elapsedMs: elapsed(),
      });
      throw new SafeFetchError({
        message: msg,
        failureCode: isSsrf ? 'ssrf_blocked' : 'dns',
        finalUrl: currentUrl.toString(),
        redirects,
        steps,
      });
    }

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
            ? 'application/json, text/plain, */*'
            : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7',
          'Cache-Control': 'no-cache',
        },
      });
    } catch (err) {
      const errObj = err as Error & { cause?: { code?: string } };
      const isTimeout =
        errObj?.name === 'TimeoutError' ||
        errObj?.name === 'AbortError' ||
        /timed?\s?out|aborted/i.test(errObj?.message || '');

      let detail: string;
      let userMessage: string;

      if (isTimeout) {
        const port = currentUrl.port
          ? Number(currentUrl.port)
          : currentUrl.protocol === 'https:'
            ? 443
            : 80;
        const targetIp = resolvedIps[0] || currentUrl.hostname;
        const tcpState = await probeTcpConnect(targetIp, port, 2500);
        steps.push({
          stage: 'Diagnostyka TCP',
          detail:
            tcpState === 'timeout'
              ? `Port ${targetIp}:${port} nie odpowiada na TCP (pakiety odrzucane przez firewall / blokada IP chmury lub geo-blokada).`
              : tcpState === 'open'
                ? `Połączenie TCP ${targetIp}:${port} otwarte, ale brak odpowiedzi HTTP.`
                : `Nie udało się nawiązać połączenia TCP z ${targetIp}:${port}.`,
          status: tcpState === 'open' ? 'warn' : 'error',
          elapsedMs: elapsed(),
        });

        if (tcpState === 'timeout') {
          detail = `Timeout TCP na ${targetIp}:${port} po ${effectiveTimeoutMs} ms (prawdopodobna blokada IP chmury / geo-blokada lub firewall hostingu).`;
          userMessage =
            'Serwer nie przyjmuje połączenia z naszego serwera chmurowego (częsta blokada geograficzna lub firewall hostingu dla zagranicznych IP). Strona prawdopodobnie działa normalnie w Twojej przeglądarce — możesz ją otworzyć lub wkleić jej kod HTML poniżej.';
        } else if (tcpState === 'open') {
          detail = `Połączenie TCP działa, ale serwer nie zwrócił odpowiedzi HTTP w ciągu ${effectiveTimeoutMs} ms.`;
          userMessage = `Serwer przyjął połączenie, ale nie zwrócił odpowiedzi HTTP w ciągu ${Math.round(effectiveTimeoutMs / 1000)} s (wolny hosting lub ochrona antybotowa).`;
        } else {
          detail = `Serwer nie odpowiedział w ciągu ${effectiveTimeoutMs} ms (timeout na ${currentUrl.toString()}).`;
          userMessage = `Przekroczono limit czasu (${Math.round(effectiveTimeoutMs / 1000)} s) podczas oczekiwania na odpowiedź serwera.`;
        }
      } else {
        detail = `Błąd połączenia z ${currentUrl.hostname}: ${errObj?.message || 'network error'}${errObj?.cause?.code ? ` (${errObj.cause.code})` : ''}`;
        userMessage = detail;
      }

      steps.push({
        stage: 'Pobieranie HTTP',
        detail,
        status: 'error',
        elapsedMs: elapsed(),
      });

      throw new SafeFetchError({
        message: userMessage,
        failureCode: isTimeout ? 'timeout' : 'network',
        finalUrl: currentUrl.toString(),
        redirects,
        timeoutMs: isTimeout ? effectiveTimeoutMs : undefined,
        steps,
      });
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        steps.push({
          stage: 'Przekierowanie',
          detail: `HTTP ${response.status} bez nagłówka Location`,
          status: 'error',
          elapsedMs: elapsed(),
        });
        throw new SafeFetchError({
          message: 'Strona zwróciła nieprawidłowe przekierowanie.',
          failureCode: 'http_error',
          finalUrl: currentUrl.toString(),
          httpStatus: response.status,
          redirects,
          steps,
        });
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new SafeFetchError({
          message: 'Nieprawidłowy adres przekierowania.',
          failureCode: 'http_error',
          finalUrl: currentUrl.toString(),
          httpStatus: response.status,
          redirects,
          steps,
        });
      }
      if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
        throw new SafeFetchError({
          message: 'Zablokowano przekierowanie na niedozwolony protokół.',
          failureCode: 'ssrf_blocked',
          finalUrl: currentUrl.toString(),
          httpStatus: response.status,
          redirects,
          steps,
        });
      }
      redirects.push(`${response.status} -> ${nextUrl.toString()}`);
      steps.push({
        stage: 'Przekierowanie',
        detail: `HTTP ${response.status} → ${nextUrl.toString()}`,
        status: 'ok',
        elapsedMs: elapsed(),
      });
      currentUrl = nextUrl;
      continue;
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const isPdf =
      contentType.includes('application/pdf') ||
      currentUrl.pathname.toLowerCase().endsWith('.pdf');

    steps.push({
      stage: 'Odpowiedź HTTP',
      detail: `HTTP ${response.status} · Content-Type: ${contentType.split(';')[0] || 'brak'}`,
      status: response.ok ? 'ok' : 'error',
      elapsedMs: elapsed(),
    });

    if (!response.ok) {
      const isBotBlock = response.status === 403 || response.status === 429 || response.status === 503;
      const msg = isBotBlock
        ? `Strona zablokowała automatyczne pobranie (HTTP ${response.status} — prawdopodobnie Cloudflare lub zabezpieczenie przed botami).`
        : `Strona odpowiedziała błędem HTTP ${response.status}.`;
      throw new SafeFetchError({
        message: msg,
        failureCode: isBotBlock ? 'blocked_bot' : 'http_error',
        finalUrl: currentUrl.toString(),
        httpStatus: response.status,
        contentType,
        redirects,
        steps,
      });
    }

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

    if (
      contentType &&
      !contentType.includes('text/html') &&
      !contentType.includes('application/xhtml') &&
      !contentType.includes('text/plain') &&
      !(options?.allowJson && contentType.includes('application/json'))
    ) {
      throw new SafeFetchError({
        message: `Nieobsługiwany format odpowiedzi: ${contentType.split(';')[0]}`,
        failureCode: 'unsupported_content',
        finalUrl: currentUrl.toString(),
        httpStatus: response.status,
        contentType,
        redirects,
        steps,
      });
    }

    let bytes: Uint8Array;
    try {
      bytes = await readBodyWithLimit(response, MAX_BODY_BYTES);
    } catch (err) {
      const errObj = err as Error;
      const isTimeout = errObj?.name === 'TimeoutError' || errObj?.name === 'AbortError';
      steps.push({
        stage: 'Odczyt treści',
        detail: isTimeout
          ? `Timeout podczas pobierania treści strony (${FETCH_TIMEOUT_MS} ms).`
          : errObj?.message || 'Błąd odczytu ciała odpowiedzi.',
        status: 'error',
        elapsedMs: elapsed(),
      });
      throw new SafeFetchError({
        message: isTimeout
          ? `Przekroczono limit czasu (${Math.round(FETCH_TIMEOUT_MS / 1000)} s) podczas pobierania treści strony.`
          : errObj?.message || 'Błąd odczytu treści strony.',
        failureCode: isTimeout ? 'timeout' : 'network',
        finalUrl: currentUrl.toString(),
        httpStatus: response.status,
        contentType,
        redirects,
        timeoutMs: isTimeout ? FETCH_TIMEOUT_MS : undefined,
        steps,
      });
    }

    const html = decodeHtmlBytes(bytes, contentType);
    steps.push({
      stage: 'Pobrano HTML',
      detail: `${(bytes.byteLength / 1024).toFixed(1)} KB (${html.length} znaków)`,
      status: 'ok',
      elapsedMs: elapsed(),
    });

    return {
      finalUrl: currentUrl.toString(),
      status: response.status,
      contentType,
      isPdf: false,
      html,
      htmlBytes: bytes.byteLength,
      redirects,
      steps,
    };
  }

  steps.push({
    stage: 'Przekierowanie',
    detail: `Przekroczono limit ${MAX_REDIRECTS} przekierowań`,
    status: 'error',
    elapsedMs: elapsed(),
  });
  throw new SafeFetchError({
    message: 'Zbyt wiele przekierowań podczas otwierania strony.',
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
    await assertSafePublicUrl(currentUrl);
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
      throw new Error(`Plik PDF jest zbyt duży (${(contentLength / 1024 / 1024).toFixed(1)} MB, limit ${(maxBytes / 1024 / 1024).toFixed(0)} MB).`);
    }

    return await readBodyWithLimit(response, maxBytes);
  }

  throw new Error('Zbyt wiele przekierowań podczas pobierania PDF.');
}
