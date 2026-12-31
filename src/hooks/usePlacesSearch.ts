import { useCallback, useEffect, useRef, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import type { CuisineOption, PlaceReview, RestaurantPlace } from '../types/app';
import {
  computeIsOpenFromPeriods,
  haversineDistanceKm,
  normalizePriceLevel,
} from '../utils/filters';

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('QuotaExceeded') ||
    msg.includes('429') ||
    msg.includes('OverQuotaMapError')
  );
}

function mapPlaceToRestaurant(
  place: google.maps.places.Place,
  center: { lat: number; lng: number }
): RestaurantPlace | null {
  if (!place.location) return null;
  const lat = place.location.lat();
  const lng = place.location.lng();
  const periods = place.regularOpeningHours?.periods?.map((p) => ({
    open: p.open ? { day: p.open.day, hour: p.open.hour, minute: p.open.minute } : null,
    close: p.close ? { day: p.close.day, hour: p.close.hour, minute: p.close.minute } : null,
  }));

  return {
    id: place.id,
    name: place.displayName || 'Restauracja',
    location: { lat, lng },
    formattedAddress: place.formattedAddress || '',
    primaryType: place.primaryType || undefined,
    primaryTypeDisplayName: place.primaryTypeDisplayName || undefined,
    types: place.types || [],
    rating: place.rating ?? undefined,
    userRatingCount: place.userRatingCount ?? undefined,
    priceLevel: normalizePriceLevel(place.priceLevel),
    businessStatus: place.businessStatus ? String(place.businessStatus) : undefined,
    isOpenNow: computeIsOpenFromPeriods(periods),
    weekdayDescriptions: place.regularOpeningHours?.weekdayDescriptions || undefined,
    websiteURI: place.websiteURI || undefined,
    googleMapsURI: place.googleMapsURI || undefined,
    distanceKm: haversineDistanceKm(center, { lat, lng }),
    detailsLoaded: false,
  };
}

export interface SearchAreaParams {
  center: { lat: number; lng: number };
  radiusMeters: number;
  cuisine: CuisineOption;
}

export interface AutocompleteOption {
  placeId: string;
  mainText: string;
  secondaryText: string;
  prediction: google.maps.places.PlacePrediction;
}

export function usePlacesSearch() {
  const placesLib = useMapsLibrary('places');
  const [places, setPlaces] = useState<RestaurantPlace[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  const inFlightRef = useRef<{ key: string; promise: Promise<void> } | null>(null);
  const lastSearchKeyRef = useRef<string>('');
  const sessionTokenRef = useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  const placeInstancesRef = useRef<Record<string, google.maps.places.Place>>({});

  const searchInArea = useCallback(
    async (params: SearchAreaParams, force = false): Promise<RestaurantPlace[]> => {
      if (!placesLib) return [];

      const roundedLat = params.center.lat.toFixed(4);
      const roundedLng = params.center.lng.toFixed(4);
      const clampedRadius = Math.max(400, Math.min(Math.round(params.radiusMeters), 20000));
      const requestKey = `${roundedLat},${roundedLng}|${clampedRadius}|${params.cuisine.id}`;

      if (!force && lastSearchKeyRef.current === requestKey) {
        return [];
      }
      if (!force && inFlightRef.current?.key === requestKey) {
        await inFlightRef.current.promise;
        return [];
      }

      setLoading(true);
      setError(null);

      let resolvedResults: RestaurantPlace[] = [];

      const work = (async () => {
        try {
          const fields = [
            'id',
            'displayName',
            'location',
            'formattedAddress',
            'primaryType',
            'primaryTypeDisplayName',
            'types',
            'rating',
            'userRatingCount',
            'priceLevel',
            'businessStatus',
            'regularOpeningHours',
            'websiteURI',
            'googleMapsURI',
          ];

          let rawPlaces: google.maps.places.Place[] = [];

          if (params.cuisine.textQuery) {
            const response = await placesLib.Place.searchByText({
              textQuery: params.cuisine.textQuery,
              fields,
              locationBias: {
                center: params.center,
                radius: clampedRadius,
              },
              maxResultCount: 20,
              language: 'pl',
            });
            rawPlaces = response.places || [];
          } else {
            const request: google.maps.places.SearchNearbyRequest = {
              fields,
              locationRestriction: {
                center: params.center,
                radius: clampedRadius,
              },
              includedPrimaryTypes: [params.cuisine.primaryType || 'restaurant'],
              maxResultCount: 20,
              rankPreference: placesLib.SearchNearbyRankPreference.POPULARITY,
              language: 'pl',
            };
            const response = await placesLib.Place.searchNearby(request);
            rawPlaces = response.places || [];
          }

          const mapped: RestaurantPlace[] = [];
          const instanceMap: Record<string, google.maps.places.Place> = {};
          for (const p of rawPlaces) {
            const item = mapPlaceToRestaurant(p, params.center);
            if (item) {
              mapped.push(item);
              instanceMap[item.id] = p;
            }
          }

          placeInstancesRef.current = {
            ...placeInstancesRef.current,
            ...instanceMap,
          };
          resolvedResults = mapped;
          lastSearchKeyRef.current = requestKey;
          setPlaces(mapped);
          setHasSearched(true);
        } catch (err) {
          lastSearchKeyRef.current = requestKey;
          if (isQuotaError(err)) {
            window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
            setError('Przekroczono limit zapytań Google Maps Platform. Spróbuj później lub sprawdź menu przez bezpośredni URL.');
          } else {
            const msg = err instanceof Error ? err.message : 'Nie udało się pobrać listy restauracji.';
            setError(msg);
          }
          setHasSearched(true);
        } finally {
          setLoading(false);
          if (inFlightRef.current?.key === requestKey) {
            inFlightRef.current = null;
          }
        }
      })();

      inFlightRef.current = { key: requestKey, promise: work };
      await work;
      return resolvedResults;
    },
    [placesLib]
  );

  const loadPlaceDetails = useCallback(
    async (placeId: string): Promise<Partial<RestaurantPlace> | null> => {
      if (!placesLib) return null;

      try {
        const instance =
          placeInstancesRef.current[placeId] ||
          new placesLib.Place({ id: placeId, requestedLanguage: 'pl' });

        await instance.fetchFields({
          fields: [
            'nationalPhoneNumber',
            'reviews',
            'websiteURI',
            'regularOpeningHours',
            'googleMapsURI',
          ],
        });

        placeInstancesRef.current[placeId] = instance;

        const reviews: PlaceReview[] = (instance.reviews || [])
          .map((rev) => ({
            authorName: rev.authorAttribution?.displayName || 'Użytkownik Google',
            authorUri: rev.authorAttribution?.uri || undefined,
            rating: rev.rating ?? undefined,
            relativePublishTime: rev.relativePublishTimeDescription || undefined,
            text: rev.text || '',
          }))
          .filter((r) => Boolean(r.text));

        const periods = instance.regularOpeningHours?.periods?.map((p) => ({
          open: p.open ? { day: p.open.day, hour: p.open.hour, minute: p.open.minute } : null,
          close: p.close ? { day: p.close.day, hour: p.close.hour, minute: p.close.minute } : null,
        }));

        const patch: Partial<RestaurantPlace> = {
          nationalPhoneNumber: instance.nationalPhoneNumber || undefined,
          websiteURI: instance.websiteURI || undefined,
          googleMapsURI: instance.googleMapsURI || undefined,
          weekdayDescriptions: instance.regularOpeningHours?.weekdayDescriptions || undefined,
          isOpenNow: computeIsOpenFromPeriods(periods),
          reviews: reviews.slice(0, 5),
          detailsLoaded: true,
        };

        setPlaces((prev) => prev.map((p) => (p.id === placeId ? { ...p, ...patch } : p)));
        return patch;
      } catch (err) {
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        return null;
      }
    },
    [placesLib]
  );

  const fetchLocationSuggestions = useCallback(
    async (input: string): Promise<AutocompleteOption[]> => {
      if (!placesLib || input.trim().length < 2) return [];
      try {
        if (!sessionTokenRef.current) {
          sessionTokenRef.current = new placesLib.AutocompleteSessionToken();
        }
        const { suggestions } =
          await placesLib.AutocompleteSuggestion.fetchAutocompleteSuggestions({
            input: input.trim(),
            sessionToken: sessionTokenRef.current,
            language: 'pl',
            includedPrimaryTypes: ['locality', 'sublocality', 'neighborhood', 'route', 'point_of_interest', 'restaurant'],
          });

        return (suggestions || [])
          .filter((s) => s.placePrediction)
          .slice(0, 5)
          .map((s) => {
            const pred = s.placePrediction!;
            return {
              placeId: pred.placeId,
              mainText: pred.mainText?.text || pred.text?.text || '',
              secondaryText: pred.secondaryText?.text || '',
              prediction: pred,
            };
          });
      } catch (err) {
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        return [];
      }
    },
    [placesLib]
  );

  const resolvePredictionLocation = useCallback(
    async (prediction: google.maps.places.PlacePrediction): Promise<{ lat: number; lng: number; label: string } | null> => {
      if (!placesLib) return null;
      try {
        const place = prediction.toPlace();
        await place.fetchFields({
          fields: ['location', 'displayName'],
        });
        sessionTokenRef.current = null;
        if (!place.location) return null;
        return {
          lat: place.location.lat(),
          lng: place.location.lng(),
          label: place.displayName || prediction.mainText?.text || '',
        };
      } catch (err) {
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        return null;
      }
    },
    [placesLib]
  );

  const geocodeTextFallback = useCallback(
    async (query: string): Promise<{ lat: number; lng: number; label: string } | null> => {
      if (!placesLib || !query.trim()) return null;
      try {
        const { places: found } = await placesLib.Place.searchByText({
          textQuery: query.trim(),
          fields: ['location', 'displayName'],
          maxResultCount: 1,
          language: 'pl',
        });
        const first = found?.[0];
        if (!first?.location) return null;
        return {
          lat: first.location.lat(),
          lng: first.location.lng(),
          label: first.displayName || query.trim(),
        };
      } catch (err) {
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        return null;
      }
    },
    [placesLib]
  );

  // Reset search latch when placesLib first loads
  useEffect(() => {
    if (!placesLib) return;
    lastSearchKeyRef.current = '';
  }, [placesLib]);

  return {
    placesReady: Boolean(placesLib),
    places,
    loading,
    error,
    hasSearched,
    searchInArea,
    loadPlaceDetails,
    fetchLocationSuggestions,
    resolvePredictionLocation,
    geocodeTextFallback,
  };
}
