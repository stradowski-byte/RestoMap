import { RotateCcw, X } from 'lucide-react';
import {
  PRICE_OPTIONS,
  RATING_FILTER_OPTIONS,
  REVIEWS_FILTER_OPTIONS,
} from '../constants/cuisines';
import type { RestaurantFilters, SortOption } from '../types/app';
import { DEFAULT_FILTERS } from '../utils/filters';

interface FilterPopoverProps {
  filters: RestaurantFilters;
  onChange: (next: RestaurantFilters) => void;
  onClose: () => void;
  totalFound: number;
  visibleCount: number;
}

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'relevance', label: 'Popularność' },
  { value: 'rating', label: 'Najwyższa ocena' },
  { value: 'reviews', label: 'Najwięcej opinii' },
  { value: 'distance', label: 'Najbliżej' },
];

export function FilterPopover({
  filters,
  onChange,
  onClose,
  totalFound,
  visibleCount,
}: FilterPopoverProps) {
  const togglePrice = (level: number) => {
    const exists = filters.priceLevels.includes(level);
    const next = exists
      ? filters.priceLevels.filter((p) => p !== level)
      : [...filters.priceLevels, level].sort((a, b) => a - b);
    onChange({ ...filters, priceLevels: next });
  };

  return (
    <section
      aria-label="Filtry restauracji"
      className="fixed top-[68px] md:top-[68px] left-3 right-3 sm:right-auto sm:w-[390px] md:left-[355px] z-40 bg-white/97 backdrop-blur-md border border-slate-200 shadow-xl rounded-xl p-4"
    >
      <div className="flex items-center justify-between pb-3 border-b border-slate-200/80">
        <div>
          <h2 className="font-display font-semibold text-sm text-slate-900">
            Filtry mapy
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            Widoczne: {visibleCount} z {totalFound} lokali
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Zamknij panel filtrów"
          className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="py-3.5 space-y-4 max-h-[65vh] overflow-y-auto overlay-scroll">
        {/* Toggles: Open Now & Website */}
        <div className="grid grid-cols-1 gap-2">
          <label className="flex items-center justify-between gap-3 py-1.5 cursor-pointer select-none">
            <span className="text-sm text-slate-800">Tylko otwarte teraz</span>
            <input
              type="checkbox"
              checked={filters.openNow}
              onChange={(e) => onChange({ ...filters, openNow: e.target.checked })}
              className="w-4 h-4 accent-emerald-700 rounded cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between gap-3 py-1.5 cursor-pointer select-none">
            <span className="text-sm text-slate-800">Tylko ze stroną WWW (do menu)</span>
            <input
              type="checkbox"
              checked={filters.onlyWithWebsite}
              onChange={(e) =>
                onChange({ ...filters, onlyWithWebsite: e.target.checked })
              }
              className="w-4 h-4 accent-emerald-700 rounded cursor-pointer"
            />
          </label>
        </div>

        {/* Min Rating */}
        <div className="pt-3 border-t border-slate-100">
          <span className="block text-xs font-medium text-slate-600 mb-2">
            Minimalna ocena
          </span>
          <div className="flex flex-wrap gap-1.5">
            {RATING_FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={filters.minRating === opt.value}
                onClick={() => onChange({ ...filters, minRating: opt.value })}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md border tabular-nums cursor-pointer whitespace-nowrap ${
                  filters.minRating === opt.value
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Min Reviews */}
        <div className="pt-3 border-t border-slate-100">
          <span className="block text-xs font-medium text-slate-600 mb-2">
            Minimalna liczba opinii
          </span>
          <div className="flex flex-wrap gap-1.5">
            {REVIEWS_FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={filters.minReviews === opt.value}
                onClick={() => onChange({ ...filters, minReviews: opt.value })}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md border tabular-nums cursor-pointer whitespace-nowrap ${
                  filters.minReviews === opt.value
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Price Level */}
        <div className="pt-3 border-t border-slate-100">
          <span className="block text-xs font-medium text-slate-600 mb-2">
            Poziom cen
          </span>
          <div className="flex flex-wrap gap-1.5">
            {PRICE_OPTIONS.map((opt) => {
              const active = filters.priceLevels.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => togglePrice(opt.value)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Sort */}
        <div className="pt-3 border-t border-slate-100">
          <label
            htmlFor="sort-select"
            className="block text-xs font-medium text-slate-600 mb-1.5"
          >
            Sortowanie listy
          </label>
          <select
            id="sort-select"
            value={filters.sortBy}
            onChange={(e) =>
              onChange({ ...filters, sortBy: e.target.value as SortOption })
            }
            className="w-full h-9 px-2.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:bg-white focus:border-emerald-700 cursor-pointer"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="pt-3 border-t border-slate-200/80 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() =>
            onChange({
              ...DEFAULT_FILTERS,
              cuisineId: filters.cuisineId,
            })
          }
          className="text-xs font-medium text-slate-600 hover:text-slate-900 flex items-center gap-1.5 px-2 py-1.5 rounded-md hover:bg-slate-100 transition-colors cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          Wyczyść filtry
        </button>
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
        >
          Gotowe
        </button>
      </div>
    </section>
  );
}
