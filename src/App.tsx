import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { CUISINE_OPTIONS, DEFAULT_CENTER, DEFAULT_ZOOM } from './constants/cuisines';
import type { CuisineOption, RestaurantFilters, RestaurantPlace } from './types/app';
import {
  applyRestaurantFilters,
  countActiveFilters,
  DEFAULT_FILTERS,
} from './utils/filters';
import { usePlacesSearch, type AutocompleteOption } from './hooks/usePlacesSearch';
import { MapCanvas } from './components/MapCanvas';
import { SearchOverlay } from './components/SearchOverlay';
import { FilterPopover } from './components/FilterPopover';
import { RestaurantListPanel } from './components/RestaurantListPanel';
import { MenuDrawer } from './components/MenuDrawer';
import { UrlParserModal } from './components/UrlParserModal';
import { OfflineIndicator } from './components/OfflineIndicator';

const MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';

function MenuMapaWorkspace() {
  const {
    placesReady,
    places,
    loading,
    error,
    hasSearched,
    searchInArea,
    loadPlaceDetails,
    fetchLocationSuggestions,
    resolvePredictionLocation,
    geocodeTextFallback,
  } = usePlacesSearch();

  const [filters, setFilters] = useState<RestaurantFilters>(DEFAULT_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [listCollapsed, setListCollapsed] = useState(false);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [standaloneUrl, setStandaloneUrl] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [areaChanged, setAreaChanged] = useState(false);
  const [panTarget, setPanTarget] = useState<{
    lat: number;
    lng: number;
    zoom?: number;
    seq: number;
  } | null>(null);

  const viewportRef = useRef<{ center: { lat: number; lng: number }; radiusMeters: number }>({
    center: DEFAULT_CENTER,
    radiusMeters: 1800,
  });
  const lastSearchedCenterRef = useRef<{ lat: number; lng: number } | null>(null);
  const initialSearchDoneRef = useRef(false);
  const ignorePanUntilRef = useRef(0);

  const selectedCuisine = useMemo(
    () => CUISINE_OPTIONS.find((c) => c.id === filters.cuisineId) || CUISINE_OPTIONS[0],
    [filters.cuisineId]
  );

  const filteredRestaurants = useMemo(
    () => applyRestaurantFilters(places, filters),
    [places, filters]
  );

  const activeFilterCount = useMemo(() => countActiveFilters(filters), [filters]);

  const selectedPlace = useMemo(
    () => places.find((p) => p.id === selectedPlaceId) || null,
    [places, selectedPlaceId]
  );

  const runSearchAtViewport = useCallback(
    async (
      cuisine: CuisineOption,
      center = viewportRef.current.center,
      radiusMeters = viewportRef.current.radiusMeters,
      force = false
    ) => {
      lastSearchedCenterRef.current = center;
      setAreaChanged(false);
      await searchInArea({ center, radiusMeters, cuisine }, force);
    },
    [searchInArea]
  );

  const handleBoundsChange = useCallback(
    (center: { lat: number; lng: number }, radiusMeters: number) => {
      viewportRef.current = { center, radiusMeters };
      if (Date.now() < ignorePanUntilRef.current) return;
      const last = lastSearchedCenterRef.current;
      if (!last) return;
      const moved =
        Math.abs(center.lat - last.lat) > 0.004 ||
        Math.abs(center.lng - last.lng) > 0.006;
      if (moved) setAreaChanged(true);
    },
    []
  );

  const handleMapReady = useCallback(
    (center: { lat: number; lng: number }, radiusMeters: number) => {
      viewportRef.current = { center, radiusMeters };
      if (!initialSearchDoneRef.current && placesReady) {
        initialSearchDoneRef.current = true;
        void runSearchAtViewport(selectedCuisine, center, radiusMeters, true);
      }
    },
    [placesReady, runSearchAtViewport, selectedCuisine]
  );

  // Trigger initial search once places library is ready
  useEffect(() => {
    if (!placesReady || initialSearchDoneRef.current) return;
    initialSearchDoneRef.current = true;
    void runSearchAtViewport(
      selectedCuisine,
      viewportRef.current.center,
      viewportRef.current.radiusMeters,
      true
    );
  }, [placesReady, runSearchAtViewport, selectedCuisine]);

  const handleSelectCuisine = useCallback(
    (cuisine: CuisineOption) => {
      setFilters((prev) => ({ ...prev, cuisineId: cuisine.id }));
      void runSearchAtViewport(
        cuisine,
        viewportRef.current.center,
        viewportRef.current.radiusMeters,
        true
      );
    },
    [runSearchAtViewport]
  );

  const handleSelectRestaurant = useCallback(
    (place: RestaurantPlace) => {
      setStandaloneUrl(null);
      setSelectedPlaceId(place.id);
      setFiltersOpen(false);
      ignorePanUntilRef.current = Date.now() + 1200;
      setPanTarget((prev) => ({
        lat: place.location.lat,
        lng: place.location.lng,
        seq: (prev?.seq || 0) + 1,
      }));
      if (!place.detailsLoaded) {
        setDetailsLoading(true);
        void loadPlaceDetails(place.id).finally(() => setDetailsLoading(false));
      }
    },
    [loadPlaceDetails]
  );

  const handleSelectSuggestion = useCallback(
    async (option: AutocompleteOption) => {
      const resolved = await resolvePredictionLocation(option.prediction);
      if (!resolved) return;
      const nextCenter = { lat: resolved.lat, lng: resolved.lng };
      viewportRef.current = { center: nextCenter, radiusMeters: 1800 };
      setPanTarget((prev) => ({ ...nextCenter, zoom: DEFAULT_ZOOM, seq: (prev?.seq || 0) + 1 }));
      await runSearchAtViewport(selectedCuisine, nextCenter, 1800, true);
    },
    [resolvePredictionLocation, runSearchAtViewport, selectedCuisine]
  );

  const handleSubmitLocationText = useCallback(
    async (query: string) => {
      const resolved = await geocodeTextFallback(query);
      if (!resolved) return;
      const nextCenter = { lat: resolved.lat, lng: resolved.lng };
      viewportRef.current = { center: nextCenter, radiusMeters: 1800 };
      setPanTarget((prev) => ({ ...nextCenter, zoom: DEFAULT_ZOOM, seq: (prev?.seq || 0) + 1 }));
      await runSearchAtViewport(selectedCuisine, nextCenter, 1800, true);
    },
    [geocodeTextFallback, runSearchAtViewport, selectedCuisine]
  );

  const handleLocateUser = useCallback(() => {
    if (!navigator.geolocation) return;
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextCenter = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        };
        viewportRef.current = { center: nextCenter, radiusMeters: 1500 };
        setPanTarget((prev) => ({ ...nextCenter, zoom: 15, seq: (prev?.seq || 0) + 1 }));
        void runSearchAtViewport(selectedCuisine, nextCenter, 1500, true);
        setIsLocating(false);
      },
      () => {
        setIsLocating(false);
      },
      { timeout: 8000, maximumAge: 60000 }
    );
  }, [runSearchAtViewport, selectedCuisine]);

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-slate-100">
      <MapCanvas
        restaurants={filteredRestaurants}
        selectedId={selectedPlaceId}
        onSelectRestaurant={handleSelectRestaurant}
        onBoundsChange={handleBoundsChange}
        panTarget={panTarget}
        onMapReady={handleMapReady}
      />

      <SearchOverlay
        selectedCuisine={selectedCuisine}
        onSelectCuisine={handleSelectCuisine}
        onSearchArea={() =>
          void runSearchAtViewport(
            selectedCuisine,
            viewportRef.current.center,
            viewportRef.current.radiusMeters,
            true
          )
        }
        isSearching={loading}
        areaChanged={areaChanged}
        activeFilterCount={activeFilterCount}
        filtersOpen={filtersOpen}
        onToggleFilters={() => setFiltersOpen((v) => !v)}
        onOpenUrlTester={() => {
          setFiltersOpen(false);
          setUrlModalOpen(true);
        }}
        onLocateUser={handleLocateUser}
        isLocating={isLocating}
        fetchSuggestions={fetchLocationSuggestions}
        onSelectSuggestion={handleSelectSuggestion}
        onSubmitLocationText={handleSubmitLocationText}
        placesReady={placesReady}
      />

      {filtersOpen && (
        <FilterPopover
          filters={filters}
          onChange={setFilters}
          onClose={() => setFiltersOpen(false)}
          totalFound={places.length}
          visibleCount={filteredRestaurants.length}
        />
      )}

      <RestaurantListPanel
        restaurants={filteredRestaurants}
        totalCount={places.length}
        selectedId={selectedPlaceId}
        loading={loading}
        error={error}
        hasSearched={hasSearched}
        searchText={filters.searchText}
        onSearchTextChange={(val) =>
          setFilters((prev) => ({ ...prev, searchText: val }))
        }
        collapsed={listCollapsed}
        onToggleCollapsed={() => setListCollapsed((v) => !v)}
        onSelect={handleSelectRestaurant}
        onResetFilters={() =>
          setFilters((prev) => ({
            ...DEFAULT_FILTERS,
            cuisineId: prev.cuisineId,
          }))
        }
        onRetrySearch={() =>
          void runSearchAtViewport(
            selectedCuisine,
            viewportRef.current.center,
            viewportRef.current.radiusMeters,
            true
          )
        }
      />

      <MenuDrawer
        place={selectedPlace}
        standaloneUrl={standaloneUrl}
        detailsLoading={detailsLoading}
        onClose={() => {
          setSelectedPlaceId(null);
          setStandaloneUrl(null);
        }}
      />

      <UrlParserModal
        open={urlModalOpen}
        onClose={() => setUrlModalOpen(false)}
        onSubmitUrl={(url) => {
          setSelectedPlaceId(null);
          setStandaloneUrl(url);
        }}
      />

      <OfflineIndicator />
    </main>
  );
}

export default function App() {
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  useEffect(() => {
    const handler = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handler);
    return () => window.removeEventListener('gmp-quota-exceeded', handler);
  }, []);

  if (!MAPS_API_KEY) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md bg-white border border-slate-200 rounded-xl shadow-sm p-6 text-center space-y-2">
          <h1 className="font-display font-bold text-lg text-slate-900">
            MenuMapa
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Brakuje klucza <span className="font-mono text-xs">VITE_GOOGLE_MAPS_API_KEY</span>.
            Włącz Google Maps Platform w ustawieniach projektu, aby wyświetlić mapę restauracji.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="w-screen h-screen flex flex-col overflow-hidden">
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm shrink-0">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}
      <div className="flex-1 min-h-0 relative">
        <APIProvider apiKey={MAPS_API_KEY} language="pl" region="PL">
          <MenuMapaWorkspace />
        </APIProvider>
      </div>
    </div>
  );
}
