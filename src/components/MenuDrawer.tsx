import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  MapPin,
  Phone,
  RefreshCw,
  Search,
  Star,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {
  DietTag,
  MenuItem,
  ParsedItemDetailsResult,
  ParsedMenuResult,
  ParserFailureCode,
  RestaurantPlace,
} from '../types/app';
import {
  formatDomainLabel,
  formatMenuAsPlainText,
  formatPriceLevel,
  safeExternalHref,
} from '../utils/filters';
import {
  buildParserHeaders,
  getApiUrl,
  hasConfiguredParserBackend,
  isJsonResponse,
} from '../utils/api';
import { redactSensitiveText } from '../utils/redact';

interface MenuDrawerProps {
  place: RestaurantPlace | null;
  standaloneUrl: string | null;
  detailsLoading: boolean;
  onClose: () => void;
  onOpenSettings?: () => void;
}

const CONFIDENCE_TEXT: Record<ParsedMenuResult['confidence'], string> = {
  high: 'Wysoka pewność',
  medium: 'Średnia pewność',
  low: 'Niska pewność',
  none: 'Brak pozycji',
};

const DIET_LABELS: Record<DietTag, string> = {
  veg: 'Wege',
  vegan: 'Wegańskie',
  spicy: 'Ostre',
  gf: 'Bez glutenu',
};

const FAILURE_CODE_LABELS: Record<ParserFailureCode, string> = {
  timeout: 'Timeout połączenia',
  dns: 'Błąd DNS / domena nie odpowiada',
  blocked_bot: 'Blokada antybotowa (403/429/Cloudflare)',
  http_error: 'Błąd odpowiedzi HTTP',
  ssrf_blocked: 'Zablokowany adres wewnętrzny',
  unsupported_content: 'Nieobsługiwany typ treści',
  empty_spa: 'Strona wymaga JavaScript (SPA)',
  no_items: 'Brak rozpoznanych pozycji menu',
  network: 'Błąd sieci / połączenia',
};

function buildDiagnosticReport(result: ParsedMenuResult): string {
  const diag = result.diagnostics;
  const lines: string[] = [
    '=== Raport diagnostyczny MenuMapa ===',
    `Źródło: ${result.sourceUrl}`,
    `Finalny URL: ${result.finalUrl}`,
  ];
  if (result.menuPageUrl && result.menuPageUrl !== result.finalUrl) {
    lines.push(`Strona menu: ${result.menuPageUrl}`);
  }
  lines.push(`Status OK: ${result.ok ? 'tak' : 'nie'}`);
  lines.push(`Strategia: ${result.strategyLabel} (${result.strategy})`);
  lines.push(`Pozycje: ${result.totalItems}`);
  lines.push(`Czas parsowania: ${result.parseTimeMs} ms`);
  lines.push(`Pobrane strony: ${result.fetchedPages}`);
  if (diag?.failureCode) {
    lines.push(`Kod błędu: ${diag.failureCode} (${FAILURE_CODE_LABELS[diag.failureCode] || diag.failureCode})`);
  }
  if (diag?.timeoutMs) lines.push(`Limit timeout: ${diag.timeoutMs} ms`);
  if (diag?.httpStatus) lines.push(`HTTP status: ${diag.httpStatus}`);
  if (diag?.contentType) lines.push(`Content-Type: ${diag.contentType}`);
  if (diag?.htmlBytes !== undefined) lines.push(`Rozmiar HTML: ${diag.htmlBytes} B`);
  if (result.error) lines.push(`Błąd: ${result.error}`);
  if (result.warning) lines.push(`Ostrzeżenie: ${result.warning}`);
  if (diag?.redirects && diag.redirects.length > 0) {
    lines.push(`Przekierowania (${diag.redirects.length}):`);
    for (const r of diag.redirects) lines.push(`  -> ${r}`);
  }
  if (diag?.counts) {
    const c = diag.counts;
    lines.push(
      `Wyniki etapów: JSON-LD=${c.jsonLdItems} (${c.jsonLdBlocks} bloków), EmbeddedJSON=${c.embeddedJsonItems}, Table/DL=${c.tableDlItems}, HTML/DOM=${c.htmlDomItems}, Regex=${c.regexItems}, PDF=${c.pdfLinks}, LinkiMenu=${c.menuLinks}`
    );
  }
  if (diag?.steps && diag.steps.length > 0) {
    lines.push('Przebieg parsera:');
    for (const step of diag.steps) {
      const icon = step.status === 'ok' ? 'OK' : step.status === 'warn' ? 'WARN' : 'ERR';
      const ms = step.elapsedMs !== undefined ? ` [${step.elapsedMs} ms]` : '';
      lines.push(`  [${icon}] ${step.stage}${ms}: ${step.detail}`);
    }
  }
  return redactSensitiveText(lines.join('\n'));
}

export function MenuDrawer({
  place,
  standaloneUrl,
  detailsLoading,
  onClose,
  onOpenSettings,
}: MenuDrawerProps) {
  const [menuResult, setMenuResult] = useState<ParsedMenuResult | null>(null);
  const [menuLoading, setMenuLoading] = useState(false);
  const [menuSearch, setMenuSearch] = useState('');
  const [dietFilter, setDietFilter] = useState<'all' | DietTag>('all');
  const [customUrl, setCustomUrl] = useState('');
  const [showHours, setShowHours] = useState(false);
  const [showReviews, setShowReviews] = useState(false);
  const [showRawLines, setShowRawLines] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showHtmlPaste, setShowHtmlPaste] = useState(false);
  const [pastedHtml, setPastedHtml] = useState('');
  const [htmlPasteError, setHtmlPasteError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  const [itemDetailsCache, setItemDetailsCache] = useState<
    Record<string, { loading: boolean; data?: ParsedItemDetailsResult }>
  >({});

  const abortRef = useRef<AbortController | null>(null);
  const lastAutoParsedRef = useRef<string>('');
  const activeUrl = standaloneUrl || place?.websiteURI || '';

  const runParse = async (targetUrl: string, refresh = false) => {
    const clean = targetUrl.trim();
    if (!clean) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setMenuLoading(true);
    setMenuResult(null);
    setMenuSearch('');
    setDietFilter('all');
    setShowRawLines(false);
    setShowDiagnostics(false);
    setShowHtmlPaste(false);
    setPastedHtml('');
    setHtmlPasteError(null);
    setDiagCopied(false);
    setExpandedItems({});
    setItemDetailsCache({});
    if (!hasConfiguredParserBackend()) {
      setMenuLoading(false);
      setMenuResult({
        ok: false,
        sourceUrl: clean,
        finalUrl: clean,
        strategy: 'none',
        strategyLabel: 'Cloudflare Worker nie skonfigurowany',
        confidence: 'none',
        totalItems: 0,
        sections: [],
        pdfLinks: [],
        rawLines: [],
        discoveredMenuLinks: [],
        error:
          'Parser menu wymaga własnego Cloudflare Workera (aby obejść blokadę CORS w przeglądarce). Możesz otworzyć stronę lokalu poniżej albo skonfigurować Worker w ustawieniach połączeń.',
        fetchedPages: 0,
        parseTimeMs: 0,
      });
      return;
    }

    try {
      const res = await fetch(getApiUrl('/api/parse-menu'), {
        method: 'POST',
        headers: buildParserHeaders(true),
        body: JSON.stringify({ url: clean, refresh }),
        signal: controller.signal,
      });
      if (res.status === 401) {
        if (!controller.signal.aborted) {
          setMenuResult({
            ok: false,
            sourceUrl: clean,
            finalUrl: clean,
            strategy: 'none',
            strategyLabel: 'Błąd autoryzacji Workera',
            confidence: 'none',
            totalItems: 0,
            sections: [],
            pdfLinks: [],
            rawLines: [],
            discoveredMenuLinks: [],
            error:
              'Cloudflare Worker odrzucił żądanie (401) — sprawdź token Bearer w ustawieniach połączeń.',
            fetchedPages: 0,
            parseTimeMs: 0,
          });
        }
        return;
      }
      if (!isJsonResponse(res)) {
        if (!controller.signal.aborted) {
          setMenuResult({
            ok: false,
            sourceUrl: clean,
            finalUrl: clean,
            strategy: 'none',
            strategyLabel: 'Brak aktywnego parsera',
            confidence: 'none',
            totalItems: 0,
            sections: [],
            pdfLinks: [],
            rawLines: [],
            discoveredMenuLinks: [],
            error:
              'Podany adres nie zwrócił odpowiedzi JSON parsera. Sprawdź URL swojego Cloudflare Workera w ustawieniach połączeń lub otwórz stronę lokalu poniżej.',
            fetchedPages: 0,
            parseTimeMs: 0,
            diagnostics: {
              failureCode: 'network',
              httpStatus: res.status,
              contentType: res.headers.get('content-type') || undefined,
              redirects: [],
              counts: {
                jsonLdBlocks: 0,
                jsonLdItems: 0,
                embeddedJsonItems: 0,
                tableDlItems: 0,
                htmlDomItems: 0,
                regexItems: 0,
                pdfLinks: 0,
                menuLinks: 0,
              },
              steps: [],
            },
          });
        }
        return;
      }
      const data = (await res.json()) as ParsedMenuResult;
      if (!controller.signal.aborted) {
        setMenuResult(data);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setMenuResult({
        ok: false,
        sourceUrl: clean,
        finalUrl: clean,
        strategy: 'none',
        strategyLabel: 'Błąd połączenia',
        confidence: 'none',
        totalItems: 0,
        sections: [],
        pdfLinks: [],
        rawLines: [],
        discoveredMenuLinks: [],
        error: 'Nie udało się połączyć z lokalnym serwerem parsera menu.',
        fetchedPages: 0,
        parseTimeMs: 0,
      });
    } finally {
      if (!controller.signal.aborted) {
        setMenuLoading(false);
      }
    }
  };

  const runParsePastedHtml = async (sourceUrl: string) => {
    const html = pastedHtml.trim();
    if (html.length < 20) {
      setHtmlPasteError('Wklej kod HTML strony (minimum 20 znaków).');
      return;
    }
    setHtmlPasteError(null);
    setMenuLoading(true);
    try {
      const res = await fetch(getApiUrl('/api/parse-html'), {
        method: 'POST',
        headers: buildParserHeaders(true),
        body: JSON.stringify({ html, url: sourceUrl }),
      });
      if (res.status === 401) {
        setHtmlPasteError('Błędny token Bearer Cloudflare Workera — sprawdź ustawienia połączeń.');
        return;
      }
      if (!isJsonResponse(res)) {
        setHtmlPasteError(
          'Parser HTML wymaga skonfigurowanego Cloudflare Workera w ustawieniach połączeń.'
        );
        return;
      }
      const data = (await res.json()) as ParsedMenuResult & { error?: string };
      if (!res.ok) {
        setHtmlPasteError(data.error || 'Nie udało się sparsować wklejonego HTML.');
        return;
      }
      setMenuResult(data);
      setShowHtmlPaste(false);
      setPastedHtml('');
      setExpandedItems({});
      setItemDetailsCache({});
    } catch {
      setHtmlPasteError('Nie udało się połączyć z lokalnym parserem HTML.');
    } finally {
      setMenuLoading(false);
    }
  };

  // Auto-parse whenever the active restaurant or standalone URL changes
  useEffect(() => {
    setShowHours(false);
    setShowReviews(false);
    setCustomUrl(activeUrl);
    if (!activeUrl) {
      lastAutoParsedRef.current = '';
      abortRef.current?.abort();
      setMenuResult(null);
      setMenuLoading(false);
      return;
    }
    const normalizedKey = `${place?.id || 'url'}|${activeUrl.replace(/\/$/, '')}`;
    if (lastAutoParsedRef.current === normalizedKey) return;
    lastAutoParsedRef.current = normalizedKey;
    void runParse(activeUrl, false);
  }, [place?.id, activeUrl]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const availableDietTags = useMemo(() => {
    const set = new Set<DietTag>();
    if (!menuResult) return [] as DietTag[];
    for (const sec of menuResult.sections) {
      for (const item of sec.items) {
        for (const tag of item.tags) set.add(tag);
      }
    }
    return Array.from(set);
  }, [menuResult]);

  const filteredSections = useMemo(() => {
    if (!menuResult) return [];
    const q = menuSearch.trim().toLowerCase();
    return menuResult.sections
      .map((sec) => ({
        ...sec,
        items: sec.items.filter((item) => {
          if (dietFilter !== 'all' && !item.tags.includes(dietFilter)) return false;
          if (!q) return true;
          const hay = `${item.name} ${item.description || ''} ${sec.title}`.toLowerCase();
          return hay.includes(q);
        }),
      }))
      .filter((sec) => sec.items.length > 0);
  }, [menuResult, menuSearch, dietFilter]);

  if (!place && !standaloneUrl) return null;

  const title = place ? place.name : formatDomainLabel(standaloneUrl || '') || 'Podgląd menu';
  const websiteHref = safeExternalHref(activeUrl);
  const mapsHref = safeExternalHref(place?.googleMapsURI);
  const priceLabel = formatPriceLevel(place?.priceLevel);

  const handleCopyMenu = async () => {
    if (!menuResult || filteredSections.length === 0) return;
    const text = formatMenuAsPlainText(title, filteredSections);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be blocked in restricted contexts
    }
  };

  const handleCopyDiagnostics = async () => {
    if (!menuResult) return;
    const report = buildDiagnosticReport(menuResult);
    try {
      await navigator.clipboard.writeText(report);
      setDiagCopied(true);
      window.setTimeout(() => setDiagCopied(false), 1800);
    } catch {
      // Clipboard API may be blocked in restricted contexts
    }
  };

  const toggleMenuItem = (itemKey: string, item: MenuItem) => {
    const nextOpen = !expandedItems[itemKey];
    setExpandedItems((prev) => ({ ...prev, [itemKey]: nextOpen }));
    if (nextOpen && item.detailsUrl && !itemDetailsCache[item.detailsUrl]) {
      const targetUrl = item.detailsUrl;
      setItemDetailsCache((prev) => ({
        ...prev,
        [targetUrl]: { loading: true },
      }));
      fetch(getApiUrl('/api/parse-item-details'), {
        method: 'POST',
        headers: buildParserHeaders(true),
        body: JSON.stringify({ url: targetUrl }),
      })
        .then(async (res) => {
          if (!isJsonResponse(res)) {
            throw new Error('Static host without parser backend');
          }
          const data = (await res.json()) as ParsedItemDetailsResult;
          setItemDetailsCache((prev) => ({
            ...prev,
            [targetUrl]: { loading: false, data },
          }));
        })
        .catch(() => {
          setItemDetailsCache((prev) => ({
            ...prev,
            [targetUrl]: {
              loading: false,
              data: {
                ok: false,
                url: targetUrl,
                components: [],
                tags: [],
                error: 'Nie udało się pobrać opisu tej pozycji ze strony.',
                parseTimeMs: 0,
              },
            },
          }));
        });
    }
  };

  return (
    <section
      aria-label={`Szczegóły i menu: ${title}`}
      className="fixed inset-y-0 right-0 md:top-3 md:bottom-3 md:right-3 z-40 w-full sm:w-[440px] md:w-[450px] bg-white border-l md:border border-slate-200/90 md:rounded-xl shadow-2xl flex flex-col overflow-hidden"
    >
      {/* Top Header */}
      <div className="px-4 py-3.5 border-b border-slate-200/80 flex items-start justify-between gap-3 shrink-0 bg-white">
        <div className="min-w-0">
          <h2 className="font-display font-bold text-lg text-slate-900 leading-snug break-words">
            {title}
          </h2>

          {place ? (
            <div className="mt-1 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-xs text-slate-600">
              {place.rating !== undefined && (
                <span className="inline-flex items-center gap-0.5 font-semibold text-slate-900 tabular-nums">
                  <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500" aria-hidden="true" />
                  {place.rating.toFixed(1).replace('.', ',')}
                  {place.userRatingCount !== undefined && (
                    <span className="text-slate-500 font-normal ml-0.5">
                      ({place.userRatingCount} opinii)
                    </span>
                  )}
                </span>
              )}
              {priceLabel && (
                <>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span>{priceLabel}</span>
                </>
              )}
              {place.primaryTypeDisplayName && (
                <>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span>{place.primaryTypeDisplayName}</span>
                </>
              )}
              {place.isOpenNow === true && (
                <>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span className="text-emerald-700 font-medium">Otwarte teraz</span>
                </>
              )}
              {place.isOpenNow === false && (
                <>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  <span className="text-slate-500 font-medium">Zamknięte</span>
                </>
              )}
            </div>
          ) : (
            <p className="mt-1 text-xs text-slate-500 truncate">
              Bezpośrednie parsowanie strony (HTML/DOM + regex)
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Zamknij szczegóły restauracji"
          className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto overlay-scroll">
        {/* Restaurant Metadata (only when opened from Google Maps pin) */}
        {place && (
          <div className="px-4 py-3 border-b border-slate-200/80 space-y-2.5 bg-slate-50/50">
            {place.formattedAddress && (
              <div className="flex items-start gap-2 text-xs text-slate-700">
                <MapPin className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" aria-hidden="true" />
                <span>{place.formattedAddress}</span>
              </div>
            )}

            {place.nationalPhoneNumber && (
              <div className="flex items-center gap-2 text-xs text-slate-700">
                <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                <a
                  href={`tel:${place.nationalPhoneNumber.replace(/\s+/g, '')}`}
                  className="hover:text-emerald-700 font-mono tabular-nums"
                >
                  {place.nationalPhoneNumber}
                </a>
              </div>
            )}

            {/* Quick external links */}
            <div className="flex items-center flex-wrap gap-2 pt-0.5">
              {mapsHref && (
                <a
                  href={mapsHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                >
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  Google Maps
                </a>
              )}
              {websiteHref && (
                <a
                  href={websiteHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors max-w-[230px]"
                >
                  <Globe className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{formatDomainLabel(websiteHref)}</span>
                </a>
              )}
              {place.weekdayDescriptions && place.weekdayDescriptions.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowHours((v) => !v)}
                  aria-expanded={showHours}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Clock className="w-3 h-3" aria-hidden="true" />
                  Godziny
                  {showHours ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>
              )}
              {(place.reviews?.length || detailsLoading) && (
                <button
                  type="button"
                  onClick={() => setShowReviews((v) => !v)}
                  aria-expanded={showReviews}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Star className="w-3 h-3" aria-hidden="true" />
                  Opinie{place.reviews ? ` (${place.reviews.length})` : ''}
                  {showReviews ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>
              )}
            </div>

            {showHours && place.weekdayDescriptions && (
              <ul className="pt-2 border-t border-slate-200/70 space-y-1 text-xs text-slate-600 tabular-nums">
                {place.weekdayDescriptions.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}

            {showReviews && (
              <div className="pt-2 border-t border-slate-200/70 space-y-3">
                {detailsLoading && !place.reviews?.length ? (
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Pobieranie opinii...
                  </div>
                ) : (
                  place.reviews?.map((rev, idx) => (
                    <div key={idx} className="text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2 text-slate-600">
                        {safeExternalHref(rev.authorUri) ? (
                          <a
                            href={safeExternalHref(rev.authorUri)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-semibold text-slate-800 hover:underline truncate"
                          >
                            {rev.authorName}
                          </a>
                        ) : (
                          <span className="font-semibold text-slate-800 truncate">
                            {rev.authorName}
                          </span>
                        )}
                        <span className="shrink-0 tabular-nums text-slate-500">
                          {rev.rating ? `${rev.rating}/5` : ''}
                          {rev.relativePublishTime ? ` · ${rev.relativePublishTime}` : ''}
                        </span>
                      </div>
                      <p className="text-slate-600 leading-relaxed line-clamp-4">
                        {rev.text}
                      </p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {/* Menu Parser Section */}
        <div className="p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <UtensilsCrossed className="w-4 h-4 text-emerald-700" aria-hidden="true" />
              <h3 className="font-display font-semibold text-sm text-slate-900">
                Menu ze strony
              </h3>
            </div>

            {menuResult && menuResult.sections.length > 0 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyMenu}
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-md hover:bg-slate-100 cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" />
                      Skopiowano
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Kopiuj
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void runParse(customUrl || activeUrl, true)}
                  disabled={menuLoading}
                  aria-label="Odśwież parsowanie menu"
                  className="inline-flex items-center justify-center w-7 h-7 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${menuLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            )}
          </div>

          {/* Manual URL override form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runParse(customUrl, true);
            }}
            className="flex items-center gap-1.5"
          >
            <label htmlFor="override-menu-url" className="sr-only">
              Adres strony z menu
            </label>
            <input
              id="override-menu-url"
              type="text"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="Wklej URL strony z menu..."
              className="flex-1 h-8 px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-800 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-emerald-700"
            />
            <button
              type="submit"
              disabled={menuLoading || !customUrl.trim()}
              className="h-8 px-3 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              Pobierz
            </button>
          </form>

          {/* No website state */}
          {!activeUrl && !menuResult && !menuLoading && (
            <div className="py-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700">
                Ten lokal nie ma strony WWW w Google Maps
              </p>
              <p className="text-xs text-slate-500">
                Jeśli znasz adres strony lub link do karty dań, wklej go w polu powyżej.
              </p>
            </div>
          )}

          {/* Loading state */}
          {menuLoading && (
            <div className="space-y-3 py-2" aria-label="Parsowanie strony restauracji">
              <div className="flex items-center gap-2 text-xs text-emerald-800 font-medium">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Skanuję stronę (HTML/DOM, JSON-LD, regex, linki /menu i PDF)...
              </div>
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="animate-pulse py-2 border-b border-slate-100 space-y-1.5">
                  <div className="flex justify-between">
                    <div className="h-3.5 bg-slate-200 rounded w-1/2" />
                    <div className="h-3.5 bg-slate-200 rounded w-14" />
                  </div>
                  <div className="h-3 bg-slate-100 rounded w-4/5" />
                </div>
              ))}
            </div>
          )}

          {/* Parsed Result */}
          {!menuLoading && menuResult && (
            <div className="space-y-4">
              {/* Quiet unboxed parser metadata */}
              <div className="text-xs text-slate-500 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 pb-2 border-b border-slate-100">
                <span className="font-medium text-slate-700">
                  {menuResult.strategyLabel}
                </span>
                {menuResult.totalItems > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{menuResult.totalItems} poz.</span>
                  </>
                )}
                {menuResult.confidence !== 'none' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{CONFIDENCE_TEXT[menuResult.confidence]}</span>
                  </>
                )}
                {menuResult.parseTimeMs > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{menuResult.parseTimeMs} ms</span>
                  </>
                )}
              </div>

              {/* Error banner with clickable URL & full diagnostic log */}
              {menuResult.error && (() => {
                const sourceHref = safeExternalHref(menuResult.sourceUrl) || websiteHref;
                const finalHref = safeExternalHref(menuResult.finalUrl);
                const hasDiffFinal = finalHref && sourceHref && finalHref !== sourceHref;
                const diag = menuResult.diagnostics;
                const codeLabel = diag?.failureCode
                  ? FAILURE_CODE_LABELS[diag.failureCode] || diag.failureCode
                  : null;
                return (
                  <div className="p-3 rounded-lg border border-red-200 bg-red-50/90 text-xs text-red-900 space-y-2.5">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0 space-y-1">
                        <p className="font-semibold text-red-900 leading-snug">
                          {codeLabel || 'Nie udało się pobrać menu'}
                        </p>
                        <p className="text-red-800 leading-relaxed">{menuResult.error}</p>
                        <p className="text-[11px] font-mono tabular-nums text-red-700">
                          {diag?.failureCode ? `kod: ${diag.failureCode}` : 'kod: error'}
                          {diag?.httpStatus ? ` · HTTP ${diag.httpStatus}` : ''}
                          {menuResult.parseTimeMs > 0 ? ` · ${menuResult.parseTimeMs} ms` : ''}
                          {diag?.timeoutMs ? ` (limit ${diag.timeoutMs} ms)` : ''}
                        </p>
                      </div>
                    </div>

                    {/* Direct clickable website links + Google menu fallback */}
                    {(sourceHref || hasDiffFinal || onOpenSettings) && (
                      <div className="pt-2 border-t border-red-200/70 space-y-1.5">
                        {onOpenSettings &&
                          (!hasConfiguredParserBackend() ||
                            menuResult.strategyLabel.includes('autoryzacji') ||
                            menuResult.strategyLabel.includes('parsera')) && (
                            <div>
                              <button
                                type="button"
                                onClick={onOpenSettings}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold bg-emerald-700 text-white rounded-md hover:bg-emerald-800 cursor-pointer"
                              >
                                Skonfiguruj Cloudflare Workera
                              </button>
                            </div>
                          )}
                        {sourceHref && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <a
                              href={sourceHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 font-medium text-red-950 underline break-all"
                            >
                              <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                              <span>{menuResult.sourceUrl}</span>
                            </a>
                            <a
                              href={`https://www.google.com/search?q=${encodeURIComponent(`${formatDomainLabel(sourceHref)} menu`)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-800 hover:text-slate-950 underline whitespace-nowrap"
                            >
                              <Search className="w-3 h-3 shrink-0" aria-hidden="true" />
                              Szukaj menu w Google
                            </a>
                          </div>
                        )}
                        {hasDiffFinal && finalHref && (
                          <div className="text-[11px] text-red-800">
                            Przekierowano do:{' '}
                            <a
                              href={finalHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline break-all font-medium"
                            >
                              {menuResult.finalUrl}
                            </a>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Offline HTML paste fallback for geo-blocked / Cloudflare sites */}
                    <div className="pt-2 border-t border-red-200/70 space-y-2">
                      <button
                        type="button"
                        onClick={() => setShowHtmlPaste((v) => !v)}
                        aria-expanded={showHtmlPaste}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-950 hover:underline cursor-pointer"
                      >
                        {showHtmlPaste ? (
                          <ChevronUp className="w-3 h-3" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="w-3 h-3" aria-hidden="true" />
                        )}
                        Wklej HTML strony (pomiń blokadę IP / firewalla)
                      </button>
                      {showHtmlPaste && (
                        <div className="space-y-2">
                          <p className="text-[11px] text-red-800 leading-relaxed">
                            Otwórz stronę w swojej przeglądarce, skopiuj jej źródło (Ctrl+U / DevTools) i wklej poniżej — parser przeanalizuje je lokalnie bez połączenia z siecią.
                          </p>
                          <textarea
                            value={pastedHtml}
                            onChange={(e) => setPastedHtml(e.target.value)}
                            placeholder="<html>...</html>"
                            aria-label="Kod HTML strony z menu"
                            rows={4}
                            className="w-full p-2 text-[11px] font-mono bg-white border border-red-200 rounded text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-emerald-700"
                          />
                          {htmlPasteError && (
                            <p className="text-[11px] text-red-900 font-medium">{htmlPasteError}</p>
                          )}
                          <button
                            type="button"
                            onClick={() => void runParsePastedHtml(menuResult.finalUrl || menuResult.sourceUrl)}
                            disabled={menuLoading || pastedHtml.trim().length < 20}
                            className="h-7 px-3 text-[11px] font-medium bg-slate-900 text-white rounded hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                          >
                            Parsuj wklejony HTML
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Diagnostic log block (always expanded on error) */}
                    {diag && (diag.steps.length > 0 || diag.redirects.length > 0) && (
                      <div className="pt-2 border-t border-red-200/70 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-red-900 whitespace-nowrap">
                            Log parsera
                          </span>
                          <button
                            type="button"
                            onClick={handleCopyDiagnostics}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-white border border-red-200 rounded text-red-900 hover:bg-red-100 cursor-pointer whitespace-nowrap shrink-0"
                          >
                            {diagCopied ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-700" />
                                Skopiowano raport
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                Kopiuj raport
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="p-2 bg-white/80 border border-red-200/80 rounded text-[11px] font-mono text-slate-800 whitespace-pre-wrap break-words max-h-56 overflow-y-auto overlay-scroll leading-relaxed">
                          {buildDiagnosticReport(menuResult)}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Warning banner */}
              {!menuResult.error && menuResult.warning && (
                <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-900 space-y-1.5">
                  <p className="leading-relaxed">{menuResult.warning}</p>
                  <div className="flex items-center flex-wrap gap-3">
                    {websiteHref && (
                      <a
                        href={websiteHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-amber-950 underline"
                      >
                        Zobacz oryginalną stronę
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    {menuResult.diagnostics && (
                      <button
                        type="button"
                        onClick={() => setShowDiagnostics(true)}
                        className="text-amber-950 underline font-medium cursor-pointer"
                      >
                        Zobacz log parsera
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* PDF Menu links */}
              {menuResult.pdfLinks.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-slate-700">
                    Znalezione pliki PDF z menu:
                  </p>
                  <div className="flex flex-col gap-1.5">
                    {menuResult.pdfLinks.map((pdf) => {
                      const href = safeExternalHref(pdf.url);
                      if (!href) return null;
                      return (
                        <a
                          key={pdf.url}
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-lg hover:bg-emerald-100 transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{pdf.label}</span>
                          </span>
                          <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Discovered subpage links */}
              {menuResult.discoveredMenuLinks.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs text-slate-500">
                    Wykryte podstrony menu na tej witrynie:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {menuResult.discoveredMenuLinks.map((link) => {
                      const isCurrent =
                        menuResult.menuPageUrl &&
                        link.url.replace(/\/$/, '') ===
                          menuResult.menuPageUrl.replace(/\/$/, '');
                      return (
                        <button
                          key={link.url}
                          type="button"
                          onClick={() => {
                            setCustomUrl(link.url);
                            void runParse(link.url, false);
                          }}
                          className={`px-2.5 py-1 text-xs rounded-md border transition-colors cursor-pointer ${
                            isCurrent
                              ? 'bg-emerald-700 text-white border-emerald-700'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {link.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* In-menu search & diet filter */}
              {menuResult.sections.length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="relative flex items-center">
                    <Search
                      className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none"
                      aria-hidden="true"
                    />
                    <label htmlFor="menu-dish-search" className="sr-only">
                      Szukaj dania w menu
                    </label>
                    <input
                      id="menu-dish-search"
                      type="text"
                      value={menuSearch}
                      onChange={(e) => setMenuSearch(e.target.value)}
                      placeholder="Szukaj dania lub składnika..."
                      className="w-full h-8 pl-8 pr-2.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-emerald-700"
                    />
                  </div>

                  {availableDietTags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDietFilter('all')}
                        className={`px-2 py-1 text-xs rounded-md border cursor-pointer ${
                          dietFilter === 'all'
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        Wszystkie
                      </button>
                      {availableDietTags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setDietFilter(tag)}
                          className={`px-2 py-1 text-xs rounded-md border cursor-pointer ${
                            dietFilter === tag
                              ? 'bg-emerald-700 text-white border-emerald-700'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {DIET_LABELS[tag]}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Categorized Dish List with expandable dropdown per item */}
              {filteredSections.length > 0 ? (
                <div className="space-y-5 pt-1">
                  {filteredSections.map((section) => (
                    <div key={section.title} className="space-y-1">
                      <h4 className="font-display font-semibold text-xs text-emerald-800 tracking-wide pb-1.5 border-b border-slate-200">
                        {section.title}
                      </h4>
                      <ul className="divide-y divide-slate-100">
                        {section.items.map((item, idx) => {
                          const itemKey = `${section.title}|${item.name}|${idx}`;
                          const isExpanded = !!expandedItems[itemKey];
                          const detailsEntry = item.detailsUrl
                            ? itemDetailsCache[item.detailsUrl]
                            : undefined;
                          const fetchedData = detailsEntry?.data;
                          const mergedDescription = item.description || fetchedData?.description;
                          const mergedComponents =
                            item.components && item.components.length > 0
                              ? item.components
                              : fetchedData?.components || [];
                          const mergedTags = Array.from(
                            new Set([...(item.tags || []), ...(fetchedData?.tags || [])])
                          );
                          const hasExpandable = Boolean(
                            item.description ||
                              (item.components && item.components.length > 0) ||
                              item.detailsUrl ||
                              item.tags.length > 0
                          );
                          const safeItemHref = safeExternalHref(item.detailsUrl);

                          if (!hasExpandable) {
                            return (
                              <li
                                key={itemKey}
                                className="py-2.5 flex items-start justify-between gap-3"
                              >
                                <span className="text-sm font-medium text-slate-900 leading-snug min-w-0">
                                  {item.name}
                                </span>
                                {item.price && (
                                  <span className="font-mono tabular-nums text-xs font-semibold text-slate-900 whitespace-nowrap shrink-0 pt-0.5">
                                    {item.price}
                                  </span>
                                )}
                              </li>
                            );
                          }

                          return (
                            <li key={itemKey} className="py-1">
                              <button
                                type="button"
                                onClick={() => toggleMenuItem(itemKey, item)}
                                aria-expanded={isExpanded}
                                className="w-full py-1.5 flex items-start justify-between gap-3 text-left rounded-md hover:bg-slate-50 transition-colors cursor-pointer group"
                              >
                                <div className="flex items-start gap-1.5 min-w-0">
                                  {isExpanded ? (
                                    <ChevronUp
                                      className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-1"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <ChevronDown
                                      className="w-3.5 h-3.5 text-slate-400 group-hover:text-slate-700 shrink-0 mt-1"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <div className="min-w-0">
                                    <div className="text-sm font-medium text-slate-900 leading-snug">
                                      {item.name}
                                    </div>
                                    {!isExpanded && item.description && (
                                      <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                                        {item.description}
                                      </p>
                                    )}
                                  </div>
                                </div>
                                {item.price && (
                                  <span className="font-mono tabular-nums text-xs font-semibold text-slate-900 whitespace-nowrap shrink-0 pt-0.5">
                                    {item.price}
                                  </span>
                                )}
                              </button>

                              {isExpanded && (
                                <div className="pl-5 pr-2 pb-2.5 pt-1 space-y-2 text-xs text-slate-600">
                                  {mergedDescription && (
                                    <p className="leading-relaxed text-slate-700">
                                      {mergedDescription}
                                    </p>
                                  )}

                                  {detailsEntry?.loading && (
                                    <div className="flex items-center gap-1.5 text-emerald-800">
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                                      <span>Pobieram skład i opis ze strony pozycji...</span>
                                    </div>
                                  )}

                                  {mergedComponents.length > 0 && (
                                    <div className="space-y-1">
                                      <p className="font-semibold text-slate-800">Skład:</p>
                                      <ul className="space-y-0.5 list-disc pl-4 text-slate-700">
                                        {mergedComponents.map((comp, cIdx) => (
                                          <li key={cIdx} className="leading-snug">
                                            {comp}
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}

                                  {!detailsEntry?.loading &&
                                    mergedComponents.length === 0 &&
                                    !mergedDescription && (
                                      <p className="text-slate-500 italic">
                                        {fetchedData?.error ||
                                          'Brak dodatkowego opisu składu na stronie tej pozycji.'}
                                      </p>
                                    )}

                                  {mergedTags.length > 0 && (
                                    <p className="text-[11px] font-medium text-emerald-700">
                                      {mergedTags.map((t) => DIET_LABELS[t]).join(' · ')}
                                    </p>
                                  )}

                                  {safeItemHref && (
                                    <a
                                      href={safeItemHref}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:underline pt-0.5"
                                    >
                                      Zobacz stronę pozycji
                                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                                    </a>
                                  )}
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : menuResult.sections.length > 0 ? (
                <p className="text-xs text-slate-500 py-4 text-center">
                  Brak dań pasujących do wyszukiwania „{menuSearch}”.
                </p>
              ) : null}

              {/* Raw regex fallback lines */}
              {menuResult.rawLines.length > 0 && (
                <div className="pt-2 border-t border-slate-200/80">
                  <button
                    type="button"
                    onClick={() => setShowRawLines((v) => !v)}
                    aria-expanded={showRawLines}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer"
                  >
                    {showRawLines ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                    Surowe linie z cenami ({menuResult.rawLines.length})
                  </button>
                  {showRawLines && (
                    <pre className="mt-2 p-2.5 bg-slate-50 border border-slate-200 rounded-md text-[11px] font-mono text-slate-700 whitespace-pre-wrap break-words max-h-60 overflow-y-auto overlay-scroll">
                      {menuResult.rawLines.join('\n')}
                    </pre>
                  )}
                </div>
              )}

              {/* Collapsible diagnostic log on non-error results */}
              {!menuResult.error && menuResult.diagnostics && (
                <div className="pt-2 border-t border-slate-200/80 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowDiagnostics((v) => !v)}
                      aria-expanded={showDiagnostics}
                      className="text-xs font-medium text-slate-600 hover:text-slate-900 flex items-center gap-1 cursor-pointer"
                    >
                      {showDiagnostics ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                      Log parsera (diagnostyka)
                    </button>
                    {showDiagnostics && (
                      <button
                        type="button"
                        onClick={handleCopyDiagnostics}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-white border border-slate-200 rounded text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {diagCopied ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-700" />
                            Skopiowano
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            Kopiuj raport
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  {showDiagnostics && (
                    <pre className="p-2.5 bg-slate-50 border border-slate-200 rounded-md text-[11px] font-mono text-slate-700 whitespace-pre-wrap break-words max-h-60 overflow-y-auto overlay-scroll leading-relaxed">
                      {buildDiagnosticReport(menuResult)}
                    </pre>
                  )}
                </div>
              )}

              {/* Source link */}
              {safeExternalHref(menuResult.menuPageUrl || menuResult.finalUrl) && (
                <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between gap-2">
                  <span className="truncate">
                    Źródło: {formatDomainLabel(menuResult.menuPageUrl || menuResult.finalUrl)}
                  </span>
                  <a
                    href={safeExternalHref(menuResult.menuPageUrl || menuResult.finalUrl)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-emerald-700 hover:underline shrink-0"
                  >
                    Otwórz
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
