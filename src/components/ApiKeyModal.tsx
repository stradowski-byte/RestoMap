import { useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  MapPin,
  ShieldCheck,
  Trash2,
  X,
  AlertCircle,
} from 'lucide-react';
import {
  clearMapsApiKey,
  getSavedMapsApiKey,
  maskApiKey,
  saveMapsApiKey,
  validateMapsApiKeyInput,
} from '../utils/mapsKey';
import {
  clearCloudflareSettings,
  getCloudflareSettings,
  saveCloudflareSettings,
  testCloudflareConnection,
  validateWorkerUrlInput,
} from '../utils/cloudflareSettings';

interface ApiKeyModalProps {
  /** True when rendered as full-screen onboarding step because no Google Maps key is saved yet. */
  required?: boolean;
  onSave: (nextMapsKey: string) => void;
  onClose?: () => void;
  onClearAll?: () => void;
}

const WORKER_DOWNLOAD_URL = `${import.meta.env.BASE_URL}menumapa-worker.js`;

export function ApiKeyModal({
  required = false,
  onSave,
  onClose,
  onClearAll,
}: ApiKeyModalProps) {
  const savedMapsKey = getSavedMapsApiKey();
  const savedCf = getCloudflareSettings();

  const [mapsInput, setMapsInput] = useState(savedMapsKey);
  const [workerUrlInput, setWorkerUrlInput] = useState(savedCf.workerUrl);
  const [workerTokenInput, setWorkerTokenInput] = useState(savedCf.authToken);

  const [mapsError, setMapsError] = useState<string | null>(null);
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [testingCf, setTestingCf] = useState(false);
  const [cfTestResult, setCfTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const persistAndContinue = (skipCloudflare = false) => {
    const mapsValidation = validateMapsApiKeyInput(mapsInput);
    if (mapsValidation) {
      setMapsError(mapsValidation);
      return;
    }
    setMapsError(null);

    if (skipCloudflare) {
      clearCloudflareSettings();
      setWorkerUrlInput('');
      setWorkerTokenInput('');
      setWorkerError(null);
      setCfTestResult(null);
    } else {
      const cfValidation = validateWorkerUrlInput(workerUrlInput);
      if (cfValidation) {
        setWorkerError(cfValidation);
        return;
      }
      setWorkerError(null);
      saveCloudflareSettings({
        workerUrl: workerUrlInput,
        authToken: workerTokenInput,
      });
    }

    const nextKey = saveMapsApiKey(mapsInput);
    onSave(nextKey);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    persistAndContinue(false);
  };

  const handleTestCloudflare = async () => {
    setWorkerError(null);
    setCfTestResult(null);
    setTestingCf(true);
    try {
      const res = await testCloudflareConnection(workerUrlInput, workerTokenInput);
      setCfTestResult(res);
    } finally {
      setTestingCf(false);
    }
  };

  const handleClearAll = () => {
    clearMapsApiKey();
    clearCloudflareSettings();
    setMapsInput('');
    setWorkerUrlInput('');
    setWorkerTokenInput('');
    setMapsError(null);
    setWorkerError(null);
    setCfTestResult(null);
    setConfirmClear(false);
    if (onClearAll) {
      onClearAll();
    } else {
      onSave('');
    }
  };

  const card = (
    <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-200/80 flex items-start justify-between gap-3 bg-slate-50/70 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-emerald-700 text-white flex items-center justify-center shrink-0">
            {required ? (
              <MapPin className="w-4.5 h-4.5" aria-hidden="true" />
            ) : (
              <KeyRound className="w-4.5 h-4.5" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            {required && (
              <p className="text-[11px] font-medium text-emerald-800 tracking-wide">
                Krok 2 z 2 · Twoje połączenia
              </p>
            )}
            <h1 className="font-display font-bold text-base text-slate-900 leading-tight">
              {required ? 'Skonfiguruj swoje klucze' : 'Ustawienia połączeń (BYOK)'}
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Zero sekretów w repozytorium GitHub · zapis wyłącznie lokalnie
            </p>
          </div>
        </div>
        {!required && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij ustawienia kluczy"
            className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Scrollable Body */}
      <form onSubmit={handleSubmit} className="p-5 space-y-5 overflow-y-auto overlay-scroll">
        <div className="flex items-start gap-2.5 p-3 rounded-lg bg-emerald-50 border border-emerald-200/80 text-xs text-emerald-950 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            Wszystkie klucze i tokeny zapisują się{' '}
            <strong>wyłącznie w pamięci tego urządzenia</strong> (
            <code className="font-mono text-[11px]">localStorage</code>). Nie trafiają na GitHub
            ani na żaden serwer pośredni.
          </p>
        </div>

        {/* Section 1: Google Maps API Key (required) */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-1.5">
            <h2 className="font-display font-semibold text-sm text-slate-900">
              Google Maps API Key
            </h2>
            <span className="text-[11px] font-medium text-emerald-800">Wymagane</span>
          </div>

          {savedMapsKey && (
            <p className="text-xs text-slate-600">
              Obecnie zapisany:{' '}
              <span className="font-mono font-semibold text-slate-800">
                {maskApiKey(savedMapsKey)}
              </span>
            </p>
          )}

          <div className="space-y-1.5">
            <label htmlFor="gmaps-api-key-input" className="sr-only">
              Google Maps API Key
            </label>
            <input
              id="gmaps-api-key-input"
              type="password"
              value={mapsInput}
              onChange={(e) => {
                setMapsInput(e.target.value);
                if (mapsError) setMapsError(null);
              }}
              placeholder="Wklej klucz Google Maps (AIza...)"
              autoComplete="off"
              spellCheck={false}
              className="w-full h-10 px-3 text-sm font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
            />
            {mapsError && <p className="text-xs font-medium text-red-700">{mapsError}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
            <a
              href="https://console.cloud.google.com/google/maps-apis/credentials"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
            >
              Utwórz / ogranicz klucz
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <a
              href="https://console.cloud.google.com/apis/library"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
            >
              Włącz Maps JS i Places (New)
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <a
              href="https://console.cloud.google.com/iam-admin/quotas"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
            >
              Ustaw limity (Quotas)
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            Google Maps wymaga karty w Google Cloud, ale ma darmowe limity (10 000 map/mies. i
            5 000–10 000 zapytań Places/mies.). Ustaw dzienne Quotas i ograniczenie HTTP referrer
            (<code className="font-mono">https://*.github.io/*</code>), aby nie przekroczyć progu.
          </p>
        </section>

        {/* Section 2: Cloudflare Worker (optional) */}
        <section className="space-y-3 pt-1">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-1.5">
            <h2 className="font-display font-semibold text-sm text-slate-900 flex items-center gap-1.5">
              <Cloud className="w-4 h-4 text-slate-600" aria-hidden="true" />
              Cloudflare Worker (parser menu)
            </h2>
            <span className="text-[11px] font-medium text-slate-500">Opcjonalne</span>
          </div>

          <p className="text-xs text-slate-600 leading-relaxed">
            Mapa działa również bez Cloudflare. Podaj własny Worker, jeśli chcesz automatycznie
            pobierać i parsować menu ze stron restauracji (bez blokady CORS).
          </p>

          <div className="space-y-2.5">
            <div className="space-y-1">
              <label
                htmlFor="cf-worker-url-input"
                className="block text-xs font-medium text-slate-700"
              >
                Adres URL Workera
              </label>
              <input
                id="cf-worker-url-input"
                type="url"
                value={workerUrlInput}
                onChange={(e) => {
                  setWorkerUrlInput(e.target.value);
                  setWorkerError(null);
                  setCfTestResult(null);
                }}
                placeholder="https://menumapa-parser.twoj-nick.workers.dev"
                autoComplete="off"
                spellCheck={false}
                className="w-full h-10 px-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
              />
              {workerError && <p className="text-xs font-medium text-red-700">{workerError}</p>}
            </div>

            <div className="space-y-1">
              <label
                htmlFor="cf-worker-token-input"
                className="block text-xs font-medium text-slate-700"
              >
                Token dostępu Bearer <span className="text-slate-400 font-normal">(opcjonalny)</span>
              </label>
              <input
                id="cf-worker-token-input"
                type="password"
                value={workerTokenInput}
                onChange={(e) => {
                  setWorkerTokenInput(e.target.value);
                  setCfTestResult(null);
                }}
                placeholder="Własny sekret WORKER_AUTH_TOKEN (jeśli ustawiłeś)"
                autoComplete="off"
                spellCheck={false}
                className="w-full h-10 px-3 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
              />
              {savedCf.authToken && (
                <p className="text-[11px] text-slate-500">
                  Zapisany token:{' '}
                  <span className="font-mono font-semibold text-slate-700">
                    {maskApiKey(savedCf.authToken)}
                  </span>
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleTestCloudflare()}
              disabled={testingCf || !workerUrlInput.trim()}
              className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {testingCf && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              Testuj połączenie
            </button>

            <a
              href={WORKER_DOWNLOAD_URL}
              download="menumapa-worker.js"
              className="h-9 px-3 rounded-lg border border-slate-300 bg-slate-50 text-xs font-medium text-slate-800 hover:bg-slate-100 inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Pobierz menumapa-worker.js
            </a>
          </div>

          {cfTestResult && (
            <div
              className={`flex items-start gap-2 p-2.5 rounded-lg border text-xs leading-relaxed ${
                cfTestResult.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {cfTestResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <span>{cfTestResult.message}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
            <a
              href="https://dash.cloudflare.com/?to=/:account/workers-and-pages"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
            >
              Cloudflare Workers &amp; Pages
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <a
              href="https://dash.cloudflare.com/profile/api-tokens"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-emerald-800 hover:underline"
            >
              Tokeny API (lokalny Wrangler)
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          </div>

          <details className="group pt-1">
            <summary className="text-xs font-semibold text-slate-700 hover:text-slate-900 cursor-pointer select-none">
              Jak uruchomić Workera w 1 minutę (zero sekretów w GitHubie)?
            </summary>
            <ol className="mt-2 space-y-1.5 text-xs text-slate-600 leading-relaxed list-decimal list-inside">
              <li>
                Kliknij <strong>Pobierz menumapa-worker.js</strong> powyżej (to sam kod parsera,
                zero kluczy).
              </li>
              <li>
                Otwórz <strong>Cloudflare → Workers &amp; Pages → Create Worker</strong>, wdróż
                szablon, a następnie w <strong>Edit Code</strong> wklej pobrany plik.
              </li>
              <li>
                W <strong>Settings → Variables and Secrets</strong> ustaw{' '}
                <code className="font-mono text-[11px]">ALLOWED_ORIGINS</code> na{' '}
                <code className="font-mono text-[11px]">https://twoj-nick.github.io</code> oraz
                (opcjonalnie) secret{' '}
                <code className="font-mono text-[11px]">WORKER_AUTH_TOKEN</code>.
              </li>
              <li>
                Wklej adres <code className="font-mono text-[11px]">https://...workers.dev</code>{' '}
                powyżej i kliknij <strong>Testuj połączenie</strong>.
              </li>
            </ol>
          </details>
        </section>

        {/* Actions */}
        <div className="pt-2 border-t border-slate-200/80 space-y-2.5">
          <button
            type="submit"
            className="w-full h-11 rounded-lg bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 transition-colors cursor-pointer"
          >
            {required ? 'Zapisz i uruchom MenuMapa' : 'Zapisz ustawienia'}
          </button>

          <div className="flex items-center justify-between gap-3">
            {required ? (
              <button
                type="button"
                onClick={() => persistAndContinue(true)}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
              >
                Pomiń Cloudflare na razie (sama mapa)
              </button>
            ) : (
              <span />
            )}

            {(savedMapsKey || savedCf.workerUrl || savedCf.authToken) &&
              (confirmClear ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-700 text-white text-xs font-semibold hover:bg-red-800 cursor-pointer"
                  >
                    Potwierdź usunięcie
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Anuluj
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-900 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Wyczyść wszystkie dane
                </button>
              ))}
          </div>
        </div>
      </form>
    </div>
  );

  if (required) {
    return (
      <div className="min-h-screen w-screen flex items-center justify-center bg-slate-100 p-4 overflow-y-auto">
        {card}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Ustawienia połączeń (BYOK)"
    >
      {card}
    </div>
  );
}
