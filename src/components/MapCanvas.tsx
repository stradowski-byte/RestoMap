import { useCallback, useEffect, useRef } from 'react';
import {
  AdvancedMarker,
  Map as GoogleMap,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import type { RestaurantPlace } from '../types/app';
import { DEFAULT_CENTER, DEFAULT_ZOOM } from '../constants/cuisines';

interface MapCanvasProps {
  restaurants: RestaurantPlace[];
  selectedId: string | null;
  onSelectRestaurant: (place: RestaurantPlace) => void;
  onBoundsChange: (center: { lat: number; lng: number }, radiusMeters: number) => void;
  panTarget: { lat: number; lng: number; zoom?: number; seq: number } | null;
  onMapReady?: (center: { lat: number; lng: number }, radiusMeters: number) => void;
}

export function MapCanvas({
  restaurants,
  selectedId,
  onSelectRestaurant,
  onBoundsChange,
  panTarget,
  onMapReady,
}: MapCanvasProps) {
  const map = useMap();
  const geometryLib = useMapsLibrary('geometry');
  const initializedRef = useRef(false);
  const onBoundsChangeRef = useRef(onBoundsChange);
  const onMapReadyRef = useRef(onMapReady);

  useEffect(() => {
    onBoundsChangeRef.current = onBoundsChange;
    onMapReadyRef.current = onMapReady;
  }, [onBoundsChange, onMapReady]);

  const computeCenterAndRadius = useCallback(() => {
    if (!map) return null;
    const c = map.getCenter();
    const bounds = map.getBounds();
    if (!c) return null;
    const center = { lat: c.lat(), lng: c.lng() };
    let radiusMeters = 1800;

    if (bounds && geometryLib?.spherical) {
      const ne = bounds.getNorthEast();
      const sw = bounds.getSouthWest();
      const diagonal = geometryLib.spherical.computeDistanceBetween(ne, sw);
      if (Number.isFinite(diagonal) && diagonal > 0) {
        radiusMeters = Math.max(400, Math.min(Math.round(diagonal * 0.42), 18000));
      }
    }
    return { center, radiusMeters };
  }, [map, geometryLib]);

  const handleIdle = useCallback(() => {
    const info = computeCenterAndRadius();
    if (!info) return;
    onBoundsChangeRef.current(info.center, info.radiusMeters);
    if (!initializedRef.current) {
      initializedRef.current = true;
      onMapReadyRef.current?.(info.center, info.radiusMeters);
    }
  }, [computeCenterAndRadius]);

  // Smoothly pan when parent requests moving to a searched city or selected restaurant
  useEffect(() => {
    if (!map || !panTarget) return;
    map.panTo({ lat: panTarget.lat, lng: panTarget.lng });
    if (panTarget.zoom !== undefined) {
      map.setZoom(panTarget.zoom);
    }
  }, [map, panTarget]);

  return (
    <div className="w-full h-full relative" data-testid="map-container">
      <GoogleMap
        mapId="DEMO_MAP_ID"
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        defaultCenter={DEFAULT_CENTER}
        defaultZoom={DEFAULT_ZOOM}
        gestureHandling="greedy"
        disableDefaultUI={false}
        mapTypeControl={false}
        streetViewControl={false}
        fullscreenControl={false}
        clickableIcons={false}
        onIdle={handleIdle}
        className="w-full h-full"
      >
        {restaurants.map((place) => {
          const isSelected = place.id === selectedId;
          const isOpen = place.isOpenNow === true;
          const isClosed = place.isOpenNow === false;
          const ratingLabel = place.rating ? place.rating.toFixed(1).replace('.', ',') : '—';

          return (
            <AdvancedMarker
              key={place.id}
              position={place.location}
              zIndex={isSelected ? 100 : isOpen ? 20 : 10}
              onClick={() => onSelectRestaurant(place)}
            >
              <button
                type="button"
                aria-label={`${place.name}${place.rating ? `, ocena ${ratingLabel}` : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectRestaurant(place);
                }}
                className={`group flex items-center gap-1 px-2 py-1 rounded-md text-xs font-semibold border transition-transform duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                  isSelected
                    ? 'bg-emerald-800 text-white border-emerald-900 scale-110 shadow-lg'
                    : isClosed
                      ? 'bg-slate-100 text-slate-600 border-slate-300 shadow-sm hover:bg-slate-900 hover:text-white'
                      : 'bg-white text-slate-900 border-slate-300 shadow-md hover:border-emerald-700 hover:scale-105'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
                    isSelected
                      ? 'bg-emerald-300'
                      : isOpen
                        ? 'bg-emerald-600'
                        : isClosed
                          ? 'bg-slate-400'
                          : 'bg-amber-500'
                  }`}
                />
                <span className="font-mono tabular-nums leading-none">{ratingLabel}</span>
              </button>
            </AdvancedMarker>
          );
        })}
      </GoogleMap>
    </div>
  );
}
