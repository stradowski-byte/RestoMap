import type { MenuSection, RestaurantFilters, RestaurantPlace } from '../types/app';

export const DEFAULT_FILTERS: RestaurantFilters = {
  cuisineId: 'all',
  openNow: false,
  minRating: 0,
  minReviews: 0,
  priceLevels: [],
  onlyWithWebsite: false,
  sortBy: 'relevance',
  searchText: '',
};

export interface OpeningPeriodPoint {
  day: number; // 0 = Sunday .. 6 = Saturday
  hour: number;
  minute: number;
}

export interface OpeningPeriod {
  open?: OpeningPeriodPoint | null;
  close?: OpeningPeriodPoint | null;
}

/**
 * Checks whether a place is currently open given Google Places `regularOpeningHours.periods`.
 * Returns `null` when opening hours are missing.
 */
export function computeIsOpenFromPeriods(
  periods: OpeningPeriod[] | null | undefined,
  now: Date = new Date()
): boolean | null {
  if (!periods || periods.length === 0) return null;

  // 24/7 special case: single period with day=0 hour=0 minute=0 and no close
  if (
    periods.length === 1 &&
    periods[0].open &&
    periods[0].open.day === 0 &&
    periods[0].open.hour === 0 &&
    periods[0].open.minute === 0 &&
    !periods[0].close
  ) {
    return true;
  }

  const weekMinutes = 7 * 24 * 60;
  const nowMin = now.getDay() * 24 * 60 + now.getHours() * 60 + now.getMinutes();

  for (const period of periods) {
    if (!period.open) continue;
    const openMin = period.open.day * 24 * 60 + period.open.hour * 60 + period.open.minute;
    if (!period.close) {
      return true;
    }
    const closeMin = period.close.day * 24 * 60 + period.close.hour * 60 + period.close.minute;

    if (closeMin > openMin) {
      if (nowMin >= openMin && nowMin < closeMin) return true;
    } else if (closeMin < openMin) {
      // Wraps past Saturday midnight into Sunday
      if (nowMin >= openMin || nowMin < closeMin) return true;
    } else if (closeMin === openMin && weekMinutes > 0) {
      return true;
    }
  }

  return false;
}

export function normalizePriceLevel(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.min(4, Math.round(raw)));
  }
  if (typeof raw !== 'string') return undefined;
  switch (raw.toUpperCase()) {
    case 'FREE':
    case 'PRICE_LEVEL_FREE':
      return 0;
    case 'INEXPENSIVE':
    case 'PRICE_LEVEL_INEXPENSIVE':
      return 1;
    case 'MODERATE':
    case 'PRICE_LEVEL_MODERATE':
      return 2;
    case 'EXPENSIVE':
    case 'PRICE_LEVEL_EXPENSIVE':
      return 3;
    case 'VERY_EXPENSIVE':
    case 'PRICE_LEVEL_VERY_EXPENSIVE':
      return 4;
    default:
      return undefined;
  }
}

export function formatPriceLevel(level?: number): string | null {
  if (level === undefined || level <= 0) return null;
  return 'zł'.repeat(Math.min(4, level));
}

export function haversineDistanceKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function formatDistance(distanceKm?: number): string | null {
  if (distanceKm === undefined || !Number.isFinite(distanceKm)) return null;
  if (distanceKm < 1) {
    return `${Math.round(distanceKm * 1000)} m`;
  }
  return `${distanceKm.toFixed(1).replace('.', ',')} km`;
}

export function countActiveFilters(filters: RestaurantFilters): number {
  let count = 0;
  if (filters.openNow) count++;
  if (filters.minRating > 0) count++;
  if (filters.minReviews > 0) count++;
  if (filters.priceLevels.length > 0) count++;
  if (filters.onlyWithWebsite) count++;
  if (filters.sortBy !== 'relevance') count++;
  return count;
}

export function applyRestaurantFilters(
  places: RestaurantPlace[],
  filters: RestaurantFilters
): RestaurantPlace[] {
  const query = filters.searchText.trim().toLowerCase();

  const filtered = places.filter((place) => {
    if (filters.openNow && place.isOpenNow !== true) return false;
    if (filters.minRating > 0 && (place.rating ?? 0) < filters.minRating) return false;
    if (filters.minReviews > 0 && (place.userRatingCount ?? 0) < filters.minReviews) return false;
    if (filters.onlyWithWebsite && !place.websiteURI) return false;
    if (
      filters.priceLevels.length > 0 &&
      (place.priceLevel === undefined || !filters.priceLevels.includes(place.priceLevel))
    ) {
      return false;
    }
    if (query) {
      const hay = `${place.name} ${place.formattedAddress} ${place.primaryTypeDisplayName || ''}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (filters.sortBy === 'relevance') return filtered;

  return [...filtered].sort((a, b) => {
    switch (filters.sortBy) {
      case 'rating':
        return (b.rating ?? 0) - (a.rating ?? 0) || (b.userRatingCount ?? 0) - (a.userRatingCount ?? 0);
      case 'reviews':
        return (b.userRatingCount ?? 0) - (a.userRatingCount ?? 0) || (b.rating ?? 0) - (a.rating ?? 0);
      case 'distance':
        return (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity);
      default:
        return 0;
    }
  });
}

export function safeExternalHref(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function formatDomainLabel(raw?: string): string {
  if (!raw) return '';
  try {
    return new URL(raw).hostname.replace(/^www\./i, '');
  } catch {
    return raw;
  }
}

export function formatMenuAsPlainText(
  title: string,
  sections: MenuSection[]
): string {
  const lines: string[] = [title, ''];
  for (const section of sections) {
    lines.push(section.title.toUpperCase());
    for (const item of section.items) {
      const price = item.price ? ` — ${item.price}` : '';
      lines.push(`• ${item.name}${price}`);
      if (item.description) {
        lines.push(`  ${item.description}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}
