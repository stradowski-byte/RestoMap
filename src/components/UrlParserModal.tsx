import { useState } from 'react';
import { ArrowRight, Link2, X } from 'lucide-react';

interface UrlParserModalProps {
  open: boolean;
  onClose: () => void;
  onSubmitUrl: (url: string) => void;
}

export function UrlParserModal({ open, onClose, onSubmitUrl }: UrlParserModalProps) {
  const [urlInput, setUrlInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setError('Wklej adres URL strony restauracji.');
      return;
    }
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsed = new URL(withProto);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setError('Obsługiwane są tylko adresy http:// i https://.');
        return;
      }
      setError(null);
      onSubmitUrl(parsed.toString());
      setUrlInput('');
      onClose();
    } catch {
      setError('Ten adres URL nie wygląda poprawnie.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/35 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="url-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white border border-slate-200 shadow-2xl rounded-xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Link2 className="w-4 h-4 text-emerald-700" aria-hidden="true" />
            <h2
              id="url-modal-title"
              className="font-display font-semibold text-base text-slate-900"
            >
              Sprawdź menu po adresie URL
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij okno"
            className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <p className="text-sm text-slate-600 leading-relaxed">
            Wklej link do strony restauracji lub jej karty dań. Parser pobierze
            kod HTML, poszuka linków <span className="font-mono text-xs">/menu</span> lub
            plików PDF i wyciągnie pozycje za pomocą reguł DOM oraz regex — bez
            płatnego AI.
          </p>

          <div>
            <label
              htmlFor="direct-menu-url"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Adres strony restauracji
            </label>
            <input
              id="direct-menu-url"
              type="text"
              autoFocus
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (error) setError(null);
              }}
              placeholder="np. https://pizzeria-przyklad.pl/menu"
              className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
            />
            {error && <p className="mt-1.5 text-xs text-red-700">{error}</p>}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100 cursor-pointer"
            >
              Anuluj
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 flex items-center gap-1.5 cursor-pointer"
            >
              <span>Parsuj menu</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
