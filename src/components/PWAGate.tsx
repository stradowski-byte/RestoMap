import { Download, MapPin, Share, ShieldCheck, Smartphone, WifiOff } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { isPreviewOrLocalHost } from '../utils/cloudflareSettings';

interface PWAGateProps {
  onBypassForPreview: () => void;
}

export function PWAGate({ onBypassForPreview }: PWAGateProps) {
  const { isInstallable, isIOS, install } = usePWAInstall();
  const canBypass = isPreviewOrLocalHost();

  return (
    <div className="min-h-screen w-screen flex items-center justify-center bg-slate-100 p-4 overflow-y-auto">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/80 flex items-center gap-3 bg-slate-50/70">
          <div className="w-10 h-10 rounded-lg bg-emerald-700 text-white flex items-center justify-center shrink-0">
            <MapPin className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-emerald-800 tracking-wide">
              Krok 1 z 2 · Instalacja aplikacji
            </p>
            <h1 className="font-display font-bold text-lg text-slate-900 leading-tight">
              Zainstaluj MenuMapa jako PWA
            </h1>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          <p className="text-sm text-slate-600 leading-relaxed">
            Aby korzystać z MenuMapa i bezpiecznie przechowywać własne klucze API wyłącznie na
            swoim urządzeniu, najpierw dodaj aplikację do ekranu głównego.
          </p>

          <ul className="space-y-3 text-xs text-slate-700">
            <li className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong className="text-slate-900">Zero sekretów w sieci:</strong> Twój klucz
                Google Maps i opcjonalny Cloudflare Worker zapisują się lokalnie po instalacji.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <Smartphone className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong className="text-slate-900">Pełny ekran:</strong> szybkie uruchamianie
                bez paska przeglądarki jak natywna aplikacja.
              </span>
            </li>
            <li className="flex items-start gap-2.5">
              <WifiOff className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong className="text-slate-900">Tryb offline:</strong> zapisany interfejs
                i ostatnie dane są dostępne nawet przy słabym zasięgu.
              </span>
            </li>
          </ul>

          {/* Install action by platform */}
          {isInstallable ? (
            <button
              type="button"
              onClick={() => void install()}
              className="w-full h-11 rounded-lg bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              Zainstaluj MenuMapa
            </button>
          ) : isIOS ? (
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2 text-xs text-slate-700 leading-relaxed">
              <p className="font-semibold text-slate-900">Jak zainstalować na iPhone / iPad:</p>
              <ol className="list-decimal list-inside space-y-1.5">
                <li>
                  Naciśnij ikonę{' '}
                  <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                    <Share className="w-3.5 h-3.5 inline text-emerald-700" aria-hidden="true" />
                    Udostępnij
                  </span>{' '}
                  na pasku Safari.
                </li>
                <li>
                  Wybierz <strong className="text-slate-900">Dodaj do ekranu początkowego</strong>.
                </li>
                <li>
                  Naciśnij <strong className="text-slate-900">Dodaj</strong> i otwórz MenuMapa z
                  ikony na pulpicie.
                </li>
              </ol>
            </div>
          ) : (
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5 text-xs text-slate-700 leading-relaxed">
              <p className="font-semibold text-slate-900">Instalacja z menu przeglądarki</p>
              <p>
                Otwórz menu przeglądarki (ikona ⋮ lub ikona instalacji w pasku adresu) i wybierz{' '}
                <strong className="text-slate-900">„Zainstaluj aplikację”</strong> lub{' '}
                <strong className="text-slate-900">„Dodaj do ekranu głównego”</strong>, a następnie
                uruchom zainstalowaną aplikację.
              </p>
            </div>
          )}

          {canBypass && (
            <div className="pt-3 border-t border-slate-200/80 text-center space-y-1">
              <button
                type="button"
                onClick={onBypassForPreview}
                className="text-xs font-semibold text-slate-600 hover:text-emerald-800 underline cursor-pointer"
              >
                Pomiń (podgląd testowy AI Studio)
              </button>
              <p className="text-[11px] text-slate-400">
                Ta opcja jest widoczna wyłącznie w środowisku podglądu i lokalnego dev.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
