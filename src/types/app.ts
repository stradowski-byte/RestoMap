export interface PlaceReview {
  authorName: string;
  authorUri?: string;
  rating?: number;
  relativePublishTime?: string;
  text: string;
}

export interface RestaurantPlace {
  id: string;
  name: string;
  location: { lat: number; lng: number };
  formattedAddress: string;
  primaryType?: string;
  primaryTypeDisplayName?: string;
  types?: string[];
  rating?: number;
  userRatingCount?: number;
  priceLevel?: number; // 0..4 normalized
  businessStatus?: string;
  isOpenNow?: boolean | null;
  weekdayDescriptions?: string[];
  websiteURI?: string;
  nationalPhoneNumber?: string;
  googleMapsURI?: string;
  reviews?: PlaceReview[];
  detailsLoaded?: boolean;
  distanceKm?: number;
}

export type SortOption = 'relevance' | 'rating' | 'reviews' | 'distance';

export interface RestaurantFilters {
  cuisineId: string;
  openNow: boolean;
  minRating: number;
  minReviews: number;
  priceLevels: number[]; // empty = all
  onlyWithWebsite: boolean;
  sortBy: SortOption;
  searchText: string;
}

export interface CuisineOption {
  id: string;
  label: string;
  primaryType?: string;
  textQuery?: string;
}

export type DietTag = 'veg' | 'vegan' | 'spicy' | 'gf';

export interface MenuItem {
  name: string;
  description?: string;
  components?: string[];
  detailsUrl?: string;
  price?: string;
  priceNumeric?: number;
  currency?: string;
  tags: DietTag[];
}

export interface MenuSection {
  title: string;
  items: MenuItem[];
}

export interface MenuPdfLink {
  label: string;
  url: string;
}

export type ExtractionStrategy =
  | 'json-ld'
  | 'embedded-json'
  | 'html-dom'
  | 'table-dl'
  | 'regex-lines'
  | 'pdf-only'
  | 'none';

export type MenuConfidence = 'high' | 'medium' | 'low' | 'none';

export type ParserFailureCode =
  | 'timeout'
  | 'dns'
  | 'blocked_bot'
  | 'http_error'
  | 'ssrf_blocked'
  | 'unsupported_content'
  | 'empty_spa'
  | 'no_items'
  | 'network';

export interface ParserLogEntry {
  stage: string;
  detail: string;
  status: 'ok' | 'warn' | 'error';
  elapsedMs?: number;
}

export interface ParserDiagnostics {
  failureCode?: ParserFailureCode;
  timeoutMs?: number;
  httpStatus?: number;
  contentType?: string;
  htmlBytes?: number;
  redirects: string[];
  counts?: {
    jsonLdBlocks: number;
    jsonLdItems: number;
    embeddedJsonItems: number;
    tableDlItems: number;
    htmlDomItems: number;
    regexItems: number;
    pdfLinks: number;
    menuLinks: number;
  };
  steps: ParserLogEntry[];
}

export interface ParsedMenuResult {
  ok: boolean;
  sourceUrl: string;
  finalUrl: string;
  menuPageUrl?: string;
  pageTitle?: string;
  strategy: ExtractionStrategy;
  strategyLabel: string;
  confidence: MenuConfidence;
  currency?: string;
  totalItems: number;
  sections: MenuSection[];
  pdfLinks: MenuPdfLink[];
  rawLines: string[];
  discoveredMenuLinks: MenuPdfLink[];
  warning?: string;
  error?: string;
  fetchedPages: number;
  parseTimeMs: number;
  isJsRenderedLikely?: boolean;
  diagnostics?: ParserDiagnostics;
}

export interface ParsedItemDetailsResult {
  ok: boolean;
  url: string;
  description?: string;
  components: string[];
  tags: DietTag[];
  error?: string;
  parseTimeMs: number;
}
