import { useEffect, useRef, useState } from 'react';
import {
  Crosshair,
  KeyRound,
  Link2,
  Loader2,
  MapPin,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { CUISINE_OPTIONS } from '../constants/cuisines';
import type { CuisineOption } from '../types/app';
import type { AutocompleteOption } from '../hooks/usePlacesSearch';
import { PWAInstallButton } from './PWAInstallButton';

interface SearchOverlayProps {
  selectedCuisine: CuisineOption;
  onSelectCuisine: (cuisine: CuisineOption) => void;
  onSearchArea: () => void;
  isSearching: boolean;
  areaChanged: boolean;
  activeFilterCount: number;
  filtersOpen: boolean;
  onToggleFilters: () => void;
  onOpenUrlTester: () => void;
  onOpenApiKeySettings: () => void;
  onLocateUser: () => void;
  isLocating: boolean;
  fetchSuggestions: (input: string) => Promise<AutocompleteOption[]>;
  onSelectSuggestion: (option: AutocompleteOption) => Promise<void>;
  onSubmitLocationText: (query: string) => Promise<void>;
  placesReady: boolean;
}

export function SearchOverlay({
  selectedCuisine,
  onSelectCuisine,
  onSearchArea,
  isSearching,
  areaChanged,
  activeFilterCount,
  filtersOpen,
  onToggleFilters,
  onOpenUrlTester,
  onOpenApiKeySettings,
  onLocateUser,
  isLocating,
  fetchSuggestions,
  onSelectSuggestion,
  onSubmitLocationText,
  placesReady,
}: SearchOverlayProps) {
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<AutocompleteOption[]>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [searchingLocation, setSearchingLocation] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const lastInputRef = useRef<string>('');

  // Debounced autocomplete suggestions (Places API New)
  useEffect(() => {
    const trimmed = query.trim();
    if (!placesReady || trimmed.length < 2 || trimmed === lastInputRef.current) {
      if (trimmed.length < 2) setSuggestions([]);
      return;
    }

    const timer = window.setTimeout(async () => {
      const results = await fetchSuggestions(trimmed);
      lastInputRef.current = trimmed;
      setSuggestions(results);
      setShowDropdown(results.length > 0);
    }, 350);

    return () => window.clearTimeout(timer);
  }, [query, placesReady, fetchSuggestions]);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      onSearchArea();
      return;
    }
    setShowDropdown(false);
    setSearchingLocation(true);
    try {
      await onSubmitLocationText(trimmed);
    } finally {
      setSearchingLocation(false);
    }
  };

  return (
    <div
      ref={containerRef}
      className="fixed top-3 left-3 right-3 md:right-auto z-30 flex flex-col gap-2 max-w-[920px] pointer-events-none"
    >
      <div className="pointer-events-auto bg-white/95 backdrop-blur-md border border-slate-200/90 shadow-lg rounded-xl p-2 flex flex-wrap md:flex-nowrap items-center gap-2">
        {/* Zone 1: Brand mark */}
        <div className="flex items-center gap-2 pl-2 pr-2.5 md:border-r border-slate-200/90 shrink-0">
          <MapPin className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
          <span className="font-display font-bold text-sm tracking-tight text-slate-900 whitespace-nowrap">
            MenuMapa
          </span>
        </div>

        {/* Location Search Form */}
        <form
          onSubmit={handleSubmit}
          className="relative flex-1 min-w-[170px] md:w-[240px] flex items-center"
        >
          <Search
            className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none"
            aria-hidden="true"
          />
          <label htmlFor="location-search" className="sr-only">
            Wpisz miasto, dzielnicę lub ulicę
          </label>
          <input
            id="location-search"
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (e.target.value.trim().length >= 2) setShowDropdown(true);
            }}
            onFocus={() => {
              if (suggestions.length > 0) setShowDropdown(true);
            }}
            placeholder="Miasto lub dzielnica..."
            className="w-full h-9 pl-8 pr-8 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15 transition-colors"
          />
          <button
            type="button"
            onClick={onLocateUser}
            disabled={isLocating}
            aria-label="Użyj mojej lokalizacji"
            title="Moja lokalizacja"
            className="absolute right-1.5 w-7 h-7 flex items-center justify-center rounded-md text-slate-500 hover:text-emerald-700 hover:bg-slate-200/60 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isLocating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Crosshair className="w-3.5 h-3.5" />
            )}
          </button>

          {showDropdown && suggestions.length > 0 && (
            <ul
              role="listbox"
              aria-label="Podpowiedzi lokalizacji"
              className="absolute top-full left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden z-50"
            >
              {suggestions.map((opt) => (
                <li key={opt.placeId}>
                  <button
                    type="button"
                    onClick={async () => {
                      setQuery(opt.mainText);
                      lastInputRef.current = opt.mainText;
                      setShowDropdown(false);
                      setSearchingLocation(true);
                      try {
                        await onSelectSuggestion(opt);
                      } finally {
                        setSearchingLocation(false);
                      }
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-slate-50 transition-colors border-b last:border-b-0 border-slate-100 cursor-pointer"
                  >
                    <div className="text-sm font-medium text-slate-900 truncate">
                      {opt.mainText}
                    </div>
                    {opt.secondaryText && (
                      <div className="text-xs text-slate-500 truncate">
                        {opt.secondaryText}
                      </div>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </form>

        {/* Cuisine Type Select */}
        <div className="shrink-0">
          <label htmlFor="cuisine-select" className="sr-only">
            Typ restauracji
          </label>
          <select
            id="cuisine-select"
            value={selectedCuisine.id}
            onChange={(e) => {
              const found = CUISINE_OPTIONS.find((c) => c.id === e.target.value);
              if (found) onSelectCuisine(found);
            }}
            className="h-9 px-2.5 pr-7 text-sm font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:bg-white focus:border-emerald-700 cursor-pointer"
          >
            {CUISINE_OPTIONS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>

        {/* Search In Area Primary Action */}
        <button
          type="button"
          onClick={onSearchArea}
          disabled={isSearching || searchingLocation || !placesReady}
          className={`h-9 px-3.5 rounded-lg text-sm font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60 ${
            areaChanged
              ? 'bg-emerald-700 text-white hover:bg-emerald-800 shadow-sm'
              : 'bg-slate-900 text-white hover:bg-slate-800'
          }`}
        >
          {isSearching || searchingLocation ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>Szukaj tu</span>
        </button>

        {/* Filters Toggle */}
        <button
          type="button"
          onClick={onToggleFilters}
          aria-expanded={filtersOpen}
          className={`h-9 px-3 rounded-lg text-sm font-medium border flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            filtersOpen || activeFilterCount > 0
              ? 'bg-emerald-50 text-emerald-900 border-emerald-300 hover:bg-emerald-100'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Filtry</span>
          {activeFilterCount > 0 && (
            <span className="font-mono tabular-nums text-xs font-semibold text-emerald-800">
              ({activeFilterCount})
            </span>
          )}
        </button>

        {/* Direct URL Menu Tester */}
        <button
          type="button"
          onClick={onOpenUrlTester}
          aria-label="Sprawdź menu po adresie URL"
          title="Wklej adres strony restauracji i sparsuj menu bez AI"
          className="h-9 px-3 rounded-lg text-sm font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
        >
          <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Testuj URL</span>
        </button>

        {/* Per-user Google Maps API Key */}
        <button
          type="button"
          onClick={onOpenApiKeySettings}
          aria-label="Ustawienia klucza Google Maps API"
          title="Zmień lub usuń swój klucz Google Maps API"
          className="h-9 w-9 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
        </button>

        {/* PWA Install Prompt */}
        <PWAInstallButton />
      </div>
    </div>
  );
}
