import type { CuisineOption } from '../types/app';

export const DEFAULT_CENTER = { lat: 52.2297, lng: 21.0122 }; // Warszawa
export const DEFAULT_ZOOM = 14;

export const CUISINE_OPTIONS: CuisineOption[] = [
  { id: 'all', label: 'Wszystkie', primaryType: 'restaurant' },
  { id: 'italian', label: 'Włoska', primaryType: 'italian_restaurant' },
  { id: 'pizza', label: 'Pizzeria', primaryType: 'pizza_restaurant' },
  { id: 'polish', label: 'Polska', textQuery: 'restauracja polska' },
  { id: 'japanese', label: 'Japońska', primaryType: 'japanese_restaurant' },
  { id: 'sushi', label: 'Sushi', primaryType: 'sushi_restaurant' },
  { id: 'ramen', label: 'Ramen', primaryType: 'ramen_restaurant' },
  { id: 'burger', label: 'Burgery', primaryType: 'hamburger_restaurant' },
  { id: 'indian', label: 'Indyjska', primaryType: 'indian_restaurant' },
  { id: 'thai', label: 'Tajska', primaryType: 'thai_restaurant' },
  { id: 'mexican', label: 'Meksykańska', primaryType: 'mexican_restaurant' },
  { id: 'vegan', label: 'Wegańska', primaryType: 'vegan_restaurant' },
  { id: 'breakfast', label: 'Śniadania', primaryType: 'breakfast_restaurant' },
  { id: 'cafe', label: 'Kawiarnia', primaryType: 'cafe' },
  { id: 'steak', label: 'Steakhouse', primaryType: 'steak_house' },
  { id: 'seafood', label: 'Owoce morza', primaryType: 'seafood_restaurant' },
  { id: 'bar', label: 'Bar / Bistro', primaryType: 'bar' },
];

export const RATING_FILTER_OPTIONS = [
  { value: 0, label: 'Dowolna' },
  { value: 3.5, label: '3,5+' },
  { value: 4.0, label: '4,0+' },
  { value: 4.3, label: '4,3+' },
  { value: 4.5, label: '4,5+' },
  { value: 4.7, label: '4,7+' },
];

export const REVIEWS_FILTER_OPTIONS = [
  { value: 0, label: 'Dowolna' },
  { value: 25, label: '25+' },
  { value: 100, label: '100+' },
  { value: 300, label: '300+' },
  { value: 1000, label: '1000+' },
];

export const PRICE_OPTIONS = [
  { value: 1, label: 'zł' },
  { value: 2, label: 'złzł' },
  { value: 3, label: 'złzłzł' },
  { value: 4, label: 'złzłzłzł' },
];
