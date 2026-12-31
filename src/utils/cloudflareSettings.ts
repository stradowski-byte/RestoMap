const WORKER_URL_KEY = 'menumapa.cloudflare_worker_url';
const WORKER_TOKEN_KEY = 'menumapa.cloudflare_worker_token';

export interface CloudflareSettings {
  workerUrl: string;
  authToken: string;
}

export function getCloudflareSettings(): CloudflareSettings {
  try {
    return {
      workerUrl: (window.localStorage.getItem(WORKER_URL_KEY) || '').trim().replace(/\/+$/, ''),
      authToken: (window.localStorage.getItem(WORKER_TOKEN_KEY) || '').trim(),
    };
  } catch {
    return { workerUrl: '', authToken: '' };
  }
}

export function validateWorkerUrlInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null; // optional
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Podaj pełny adres URL, np. https://menumapa-parser.twoj-nick.workers.dev';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return 'Adres Workera musi zaczynać się od https:// lub http://';
  }
  if (parsed.username || parsed.password) {
    return 'Nie umieszczaj loginu ani hasła w adresie URL — użyj pola tokena Bearer.';
  }
  return null;
}

export function saveCloudflareSettings(settings: CloudflareSettings): CloudflareSettings {
  const cleanUrl = settings.workerUrl.trim().replace(/\/+$/, '');
  const cleanToken = settings.authToken.trim();
  try {
    if (cleanUrl) {
      window.localStorage.setItem(WORKER_URL_KEY, cleanUrl);
    } else {
      window.localStorage.removeItem(WORKER_URL_KEY);
    }
    if (cleanToken && cleanUrl) {
      window.localStorage.setItem(WORKER_TOKEN_KEY, cleanToken);
    } else {
      window.localStorage.removeItem(WORKER_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return { workerUrl: cleanUrl, authToken: cleanUrl ? cleanToken : '' };
}

export function clearCloudflareSettings(): void {
  try {
    window.localStorage.removeItem(WORKER_URL_KEY);
    window.localStorage.removeItem(WORKER_TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

export function isPreviewOrLocalHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.run.app')
  );
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export async function testCloudflareConnection(
  rawUrl: string,
  rawToken: string
): Promise<{ ok: boolean; message: string }> {
  const urlErr = validateWorkerUrlInput(rawUrl);
  if (urlErr) {
    return { ok: false, message: urlErr };
  }
  const cleanUrl = rawUrl.trim().replace(/\/+$/, '');
  if (!cleanUrl) {
    return { ok: false, message: 'Najpierw wpisz adres URL Cloudflare Workera.' };
  }
  const cleanToken = rawToken.trim();
  const headers: Record<string, string> = {};
  if (cleanToken) {
    headers.Authorization = `Bearer ${cleanToken}`;
  }

  try {
    const res = await fetch(`${cleanUrl}/api/health`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 401) {
      return {
        ok: false,
        message: 'Worker odpowiedział 401 — brakujący lub błędny token Bearer.',
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        message: `Worker odpowiedział błędem HTTP ${res.status}.`,
      };
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        ok: false,
        message: 'Podany adres nie zwrócił JSON — sprawdź, czy to poprawny Worker MenuMapa.',
      };
    }
    const data = (await res.json()) as { ok?: boolean; authRequired?: boolean };
    if (!data?.ok) {
      return { ok: false, message: 'Worker odpowiedział, ale zgłosił błąd stanu.' };
    }
    return {
      ok: true,
      message: data.authRequired
        ? 'Połączenie OK — Worker chroniony tokenem Bearer działa poprawnie.'
        : 'Połączenie OK — Worker odpowiada poprawnie.',
    };
  } catch (err) {
    const msg = (err as Error)?.message || '';
    if (/timeout|aborted/i.test(msg)) {
      return { ok: false, message: 'Przekroczono czas oczekiwania (8 s).' };
    }
    return {
      ok: false,
      message:
        'Nie udało się połączyć z Workerem (sprawdź adres URL oraz ustawienie ALLOWED_ORIGINS / CORS w panelu Cloudflare).',
    };
  }
}
