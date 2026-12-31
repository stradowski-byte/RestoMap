import { ChevronDown, ChevronUp, Globe, Search, Star } from 'lucide-react';
import type { RestaurantPlace } from '../types/app';
import { formatDistance, formatPriceLevel } from '../utils/filters';

interface RestaurantListPanelProps {
  restaurants: RestaurantPlace[];
  totalCount: number;
  selectedId: string | null;
  loading: boolean;
  error: string | null;
  hasSearched: boolean;
  searchText: string;
  onSearchTextChange: (val: string) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onSelect: (place: RestaurantPlace) => void;
  onResetFilters: () => void;
  onRetrySearch: () => void;
}

export function RestaurantListPanel({
  restaurants,
  totalCount,
  selectedId,
  loading,
  error,
  hasSearched,
  searchText,
  onSearchTextChange,
  collapsed,
  onToggleCollapsed,
  onSelect,
  onResetFilters,
  onRetrySearch,
}: RestaurantListPanelProps) {
  return (
    <aside
      aria-label="Lista restauracji"
      className="fixed bottom-3 left-3 z-20 w-[calc(100vw-24px)] sm:w-[340px] md:top-[68px] md:bottom-3 md:w-[330px] flex flex-col pointer-events-none"
    >
      <div className="pointer-events-auto bg-white/95 backdrop-blur-md border border-slate-200/90 shadow-lg rounded-xl flex flex-col max-h-[42vh] md:max-h-full overflow-hidden">
        {/* Header bar */}
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-expanded={!collapsed}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left border-b border-slate-200/80 hover:bg-slate-50/80 transition-colors cursor-pointer shrink-0"
        >
          <div className="min-w-0">
            <span className="font-display font-semibold text-sm text-slate-900">
              Restauracje
            </span>
            <span className="ml-2 text-xs text-slate-500 font-mono tabular-nums">
              {loading ? '...' : `${restaurants.length}${totalCount !== restaurants.length ? `/${totalCount}` : ''}`}
            </span>
          </div>
          <span className="text-slate-500 shrink-0">
            {collapsed ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </button>

        {!collapsed && (
          <>
            {/* Quick local filter input */}
            {totalCount > 0 && (
              <div className="px-3 py-2 border-b border-slate-100 shrink-0">
                <div className="relative flex items-center">
                  <Search
                    className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none"
                    aria-hidden="true"
                  />
                  <label htmlFor="list-filter-input" className="sr-only">
                    Filtruj znalezione restauracje po nazwie
                  </label>
                  <input
                    id="list-filter-input"
                    type="text"
                    value={searchText}
                    onChange={(e) => onSearchTextChange(e.target.value)}
                    placeholder="Filtruj po nazwie lub ulicy..."
                    className="w-full h-8 pl-8 pr-2.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-emerald-700"
                  />
                </div>
              </div>
            )}

            {/* List Body */}
            <div className="flex-1 overflow-y-auto overlay-scroll divide-y divide-slate-100">
              {loading ? (
                <div className="p-3 space-y-3" aria-label="Ładowanie restauracji">
                  {[1, 2, 3, 4].map((idx) => (
                    <div key={idx} className="animate-pulse space-y-2 py-1">
                      <div className="h-4 bg-slate-200/80 rounded w-3/4" />
                      <div className="h-3 bg-slate-100 rounded w-1/2" />
                      <div className="h-3 bg-slate-100 rounded w-2/3" />
                    </div>
                  ))}
                </div>
              ) : error ? (
                <div className="p-4 text-center space-y-2.5">
                  <p className="text-xs text-red-700 leading-relaxed">{error}</p>
                  <button
                    type="button"
                    onClick={onRetrySearch}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 cursor-pointer"
                  >
                    Spróbuj ponownie
                  </button>
                </div>
              ) : restaurants.length === 0 ? (
                <div className="p-5 text-center space-y-2.5">
                  <p className="text-sm font-medium text-slate-800">
                    {hasSearched
                      ? 'Brak lokali pasujących do filtrów'
                      : 'Przesuń mapę i kliknij „Szukaj tu”'}
                  </p>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    {totalCount > 0
                      ? 'Zmniejsz minimalną ocenę lub wyłącz filtr „Otwarte teraz”.'
                      : 'Możesz też kliknąć „Testuj URL”, aby sparsować menu z dowolnej strony.'}
                  </p>
                  {totalCount > 0 && (
                    <button
                      type="button"
                      onClick={onResetFilters}
                      className="px-3 py-1.5 text-xs font-medium text-emerald-800 border border-emerald-200 bg-emerald-50 rounded-md hover:bg-emerald-100 cursor-pointer"
                    >
                      Wyczyść filtry
                    </button>
                  )}
                </div>
              ) : (
                restaurants.map((place) => {
                  const isSelected = place.id === selectedId;
                  const price = formatPriceLevel(place.priceLevel);
                  const dist = formatDistance(place.distanceKm);
                  return (
                    <button
                      key={place.id}
                      type="button"
                      onClick={() => onSelect(place)}
                      className={`w-full text-left px-3.5 py-3 transition-colors cursor-pointer block ${
                        isSelected
                          ? 'bg-emerald-50/90'
                          : 'hover:bg-slate-50/90'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-semibold text-slate-900 leading-snug line-clamp-1">
                          {place.name}
                        </h3>
                        {place.websiteURI && (
                          <span
                            title="Posiada stronę WWW — można pobrać menu"
                            className="text-emerald-700 shrink-0 mt-0.5"
                          >
                            <Globe className="w-3.5 h-3.5" aria-label="Ma stronę WWW" />
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-xs text-slate-600">
                        {place.rating !== undefined && (
                          <span className="inline-flex items-center gap-0.5 font-medium text-slate-900 tabular-nums">
                            <Star
                              className="w-3 h-3 text-amber-500 fill-amber-500"
                              aria-hidden="true"
                            />
                            {place.rating.toFixed(1).replace('.', ',')}
                            {place.userRatingCount !== undefined && (
                              <span className="text-slate-500 font-normal ml-0.5">
                                ({place.userRatingCount})
                              </span>
                            )}
                          </span>
                        )}
                        {price && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span className="tabular-nums">{price}</span>
                          </>
                        )}
                        {dist && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span className="font-mono tabular-nums text-[11px]">
                              {dist}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="mt-1 flex items-center gap-1.5 text-xs">
                        {place.isOpenNow === true && (
                          <span className="text-emerald-700 font-medium">Otwarte</span>
                        )}
                        {place.isOpenNow === false && (
                          <span className="text-slate-500 font-medium">Zamknięte</span>
                        )}
                        {place.primaryTypeDisplayName && (
                          <>
                            {place.isOpenNow !== null && place.isOpenNow !== undefined && (
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                            )}
                            <span className="text-slate-500 truncate">
                              {place.primaryTypeDisplayName}
                            </span>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
