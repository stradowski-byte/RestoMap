import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyRestaurantFilters,
  computeIsOpenFromPeriods,
  DEFAULT_FILTERS,
  formatDistance,
  formatMenuAsPlainText,
  formatPriceLevel,
  normalizePriceLevel,
  safeExternalHref,
} from './filters';
import type { RestaurantPlace } from '../types/app';

const SAMPLE_PLACES: RestaurantPlace[] = [
  {
    id: '1',
    name: 'Trattoria Roma',
    location: { lat: 52.23, lng: 21.01 },
    formattedAddress: 'ul. Mokotowska 10',
    rating: 4.8,
    userRatingCount: 540,
    priceLevel: 2,
    isOpenNow: true,
    websiteURI: 'https://roma.pl',
    distanceKm: 0.4,
  },
  {
    id: '2',
    name: 'Sushi Bar Zen',
    location: { lat: 52.24, lng: 21.02 },
    formattedAddress: 'ul. Nowy Świat 20',
    rating: 4.3,
    userRatingCount: 120,
    priceLevel: 3,
    isOpenNow: false,
    websiteURI: undefined,
    distanceKm: 1.2,
  },
  {
    id: '3',
    name: 'Bar Mleczny',
    location: { lat: 52.22, lng: 21.0 },
    formattedAddress: 'ul. Marszałkowska 5',
    rating: 4.5,
    userRatingCount: 950,
    priceLevel: 1,
    isOpenNow: true,
    websiteURI: 'https://barmleczny.pl',
    distanceKm: 0.9,
  },
];

test('computeIsOpenFromPeriods handles normal, overnight, 24/7, and empty hours', () => {
  // Wednesday (3) at 14:30
  const wedAfternoon = new Date(2026, 0, 7, 14, 30);
  assert.equal(wedAfternoon.getDay(), 3);

  assert.equal(computeIsOpenFromPeriods([]), null);
  assert.equal(
    computeIsOpenFromPeriods([{ open: { day: 0, hour: 0, minute: 0 }, close: null }], wedAfternoon),
    true
  );
  assert.equal(
    computeIsOpenFromPeriods(
      [{ open: { day: 3, hour: 12, minute: 0 }, close: { day: 3, hour: 22, minute: 0 } }],
      wedAfternoon
    ),
    true
  );
  assert.equal(
    computeIsOpenFromPeriods(
      [{ open: { day: 3, hour: 18, minute: 0 }, close: { day: 3, hour: 23, minute: 0 } }],
      wedAfternoon
    ),
    false
  );
  // Saturday 20:00 -> Sunday 02:00 checked on Sunday 01:00
  const sunNight = new Date(2026, 0, 4, 1, 0);
  assert.equal(
    computeIsOpenFromPeriods(
      [{ open: { day: 6, hour: 20, minute: 0 }, close: { day: 0, hour: 2, minute: 0 } }],
      sunNight
    ),
    true
  );
});

test('applyRestaurantFilters combines openNow, rating, website, price, and sorting', () => {
  const openAndWeb = applyRestaurantFilters(SAMPLE_PLACES, {
    ...DEFAULT_FILTERS,
    openNow: true,
    onlyWithWebsite: true,
    minRating: 4.5,
    sortBy: 'reviews',
  });
  assert.deepEqual(
    openAndWeb.map((p) => p.id),
    ['3', '1']
  );

  const cheapest = applyRestaurantFilters(SAMPLE_PLACES, {
    ...DEFAULT_FILTERS,
    priceLevels: [1],
  });
  assert.deepEqual(
    cheapest.map((p) => p.id),
    ['3']
  );

  const byDist = applyRestaurantFilters(SAMPLE_PLACES, {
    ...DEFAULT_FILTERS,
    sortBy: 'distance',
  });
  assert.deepEqual(
    byDist.map((p) => p.id),
    ['1', '3', '2']
  );
});

test('formatting and safeExternalHref helpers work reliably', () => {
  assert.equal(normalizePriceLevel('PRICE_LEVEL_MODERATE'), 2);
  assert.equal(formatPriceLevel(3), 'złzłzł');
  assert.equal(formatDistance(0.35), '350 m');
  assert.equal(formatDistance(1.48), '1,5 km');
  assert.equal(safeExternalHref('https://roma.pl/menu'), 'https://roma.pl/menu');
  assert.equal(safeExternalHref('javascript:alert(1)'), null);

  const exported = formatMenuAsPlainText('Roma', [
    {
      title: 'Pizza',
      items: [{ name: 'Margherita', description: 'Ser, sos', price: '38 zł', tags: [] }],
    },
  ]);
  assert.ok(exported.includes('PIZZA'));
  assert.ok(exported.includes('Margherita — 38 zł'));
});
