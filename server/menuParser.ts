import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import type {
  DietTag,
  ExtractionStrategy,
  MenuConfidence,
  MenuItem,
  MenuPdfLink,
  MenuSection,
  ParsedItemDetailsResult,
  ParsedMenuResult,
  ParserDiagnostics,
  ParserLogEntry,
} from '../src/types/app';
import { SafeFetchError, safeFetchHtml } from './urlSafety';
import {
  extractExternalFlipbookUrls,
  extractHeyzinePdfUrls,
  fetchAndParsePdfMenu,
  isHeyzineUrl,
} from './pdfMenuParser';

const STRATEGY_LABELS: Record<ExtractionStrategy, string> = {
  'json-ld': 'Schema.org JSON-LD',
  'embedded-json': 'Osadzone dane JSON (SPA/CMS)',
  'html-dom': 'Analiza struktury HTML/CSS (Cheerio)',
  'table-dl': 'Tabele / listy definicji HTML',
  'regex-lines': 'Regex cenowy (linie tekstowe)',
  'pdf-only': 'Wykryto menu w pliku PDF',
  none: 'Nie znaleziono pozycji menu',
};

// Matches prices in Polish (zł, PLN, ,-), Euro (€, EUR), USD ($), GBP (£), CHF
// Supports single prices ("39,90 zł") and dual sizes ("32/44 zł", "34 / 46 PLN")
const PRICE_REGEX =
  /(?:(?<![\d.])(?:(?:€|\$|£)\s?\d{1,4}(?:[.,]\d{1,2})?|\d{1,4}(?:[.,]\d{1,2})?(?:\s?\/\s?\d{1,4}(?:[.,]\d{1,2})?)?\s?(?:zł(?:otych|ote)?\.?|PLN|pln|€|EUR|eur|\$|USD|£|GBP|CHF|,-)(?![a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ])))/i;

const PRICE_ONLY_REGEX =
  /^\s*(?:(?:€|\$|£)\s?\d{1,4}(?:[.,]\d{1,2})?|\d{1,4}(?:[.,]\d{1,2})?(?:\s?\/\s?\d{1,4}(?:[.,]\d{1,2})?)?\s?(?:zł(?:otych|ote)?\.?|PLN|pln|€|EUR|eur|\$|USD|£|GBP|CHF|,-)?)\s*$/i;

const STRICT_CURRENCY_REGEX =
  /(zł(?:otych|ote)?\.?|PLN|€|EUR|\$|USD|£|GBP|CHF|,-)/i;

const NOISE_PHRASES_REGEX =
  /(copyright|all rights reserved|polityka prywatności|privacy policy|cookies|ciasteczk|regulamin|newsletter|zaloguj|rejestruj|koszyk|zamów teraz|zobacz więcej|dowiedz się|sprawdź|tel\.?:|e-?mail|nip\s*:|regon|krs\s*:|godziny otwarcia|opening hours|poniedziałek|wtorek|środa|czwartek|piątek|sobota|niedziela|ul\.\s|al\.\s|pl\.\s|\b\d{2}-\d{3}\b|dostawa gratis|minimalne zamówienie|kod rabatowy|bon podarunkowy|voucher|karta podarunkowa|rezerwacja stolika|zarezerwuj|book a table)/i;

const MENU_SECTION_KEYWORDS =
  /^(przystawki|przekąski|zupy|sałatki|sałaty|dania główne|dania|danie|makarony|pasta|risotto|pizza|pizze|burgery|burger|steki|ryby|owoce morza|sushi|ramen|pierogi|naleśniki|placki|desery|ciasta|lody|napoje|napoje zimne|napoje gorące|kawa|kawy|herbata|herbaty|koktajle|drinki|wina|wino|piwa|piwo|alkohole|śniadania|lunch|zestawy|dla dzieci|dodatki|sosy|wegetariańskie|wegańskie|starters|appetizers|soups|salads|mains|main courses|pasta|pizzas|burgers|sides|desserts|drinks|beverages|cocktails|wine|beer|breakfast|brunch|specials|kids|shareables|tacos|bowls|noodles|curries|antipasti|primi|secondi|dolci|bevande|vorspeisen|hauptgerichte|nachspeisen|getränke)\b/i;

const MENU_LINK_REGEX =
  /\b(menu|karta|karta-dan|kartadan|jedzenie|nasze-menu|food|cennik|pozycje|oferta|drinks|napoje|alkohole|bar|lunch|sniadania|breakfast|dinner|kolacja|pizza|sushi|burgery|speisekarte|online-menu|takeaway|delivery|zamow|zamów|order)\b/i;

const NON_MENU_LINK_REGEX =
  /\b(facebook|instagram|tiktok|twitter|linkedin|youtube|tripadvisor|maps\.google|goo\.gl|privacy|polityka|cookies|kontakt|contact|regulamin|rodo|career|kariera|praca|blog|galeria|gallery|o-nas|about|rezerwacj|reservation|booking|voucher|gift|login|wp-login|mailto:|tel:)\b/i;

const SOCIAL_OR_ADMIN_CLASSES =
  /cookie|gdpr|consent|footer|nav|header|breadcrumb|pagination|modal|popup|social|share|sidebar|widget-area|copyright|newsletter|contact-form|reservation-form|booking|opening-hours|hours/i;

function cleanText(raw: string): string {
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s•·–—-]+/, '')
    .trim();
}

function detectCurrency(text: string): string | undefined {
  if (/zł|PLN/i.test(text)) return 'PLN';
  if (/€|EUR/i.test(text)) return 'EUR';
  if (/\$|USD/i.test(text)) return 'USD';
  if (/£|GBP/i.test(text)) return 'GBP';
  if (/CHF/i.test(text)) return 'CHF';
  if (/,-/.test(text)) return 'PLN';
  return undefined;
}

function parsePriceNumber(priceStr: string): number | undefined {
  const numMatch = priceStr.match(/\d{1,4}(?:[.,]\d{1,2})?/);
  if (!numMatch) return undefined;
  const val = parseFloat(numMatch[0].replace(',', '.'));
  if (!Number.isFinite(val) || val <= 0 || val > 5000) return undefined;
  return val;
}

function normalizePriceString(priceStr: string): string {
  return priceStr
    .replace(/\s+/g, ' ')
    .replace(/\.$/, '')
    .replace(/zł\.?/i, 'zł')
    .replace(/\s+zł/, ' zł')
    .replace(/(\d)zł/, '$1 zł')
    .trim();
}

export function detectDietTags(text: string): DietTag[] {
  const tags: DietTag[] = [];
  if (/\b(vegan|wegańsk\w*|weganskie|\[?vg\]?|\(vg\))\b/i.test(text)) {
    tags.push('vegan');
  } else if (/\b(wege|vege|vegetarian|wegetariańsk\w*|\[?v\]?|\(v\))\b/i.test(text)) {
    tags.push('veg');
  }
  if (/\b(ostre|ostra|ostry|pikantn\w*|spicy|chili|chilli|habanero|jalape[nñ]o)\b/i.test(text) || text.includes('🌶')) {
    tags.push('spicy');
  }
  if (/\b(gluten[\s-]?free|bezglutenow\w*|bez glutenu|\(gf\)|\[gf\])\b/i.test(text)) {
    tags.push('gf');
  }
  return tags;
}

function looksLikeNoiseItem(name: string, price?: string): boolean {
  if (!name || name.length < 2 || name.length > 140) return true;
  if (NOISE_PHRASES_REGEX.test(name)) return true;
  // Purely numeric or punctuation
  if (!/[a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ]{2,}/.test(name)) return true;
  // Phone numbers or dates disguised as prices
  if (/\b\d{3}[\s-]\d{3}[\s-]\d{3}\b/.test(name)) return true;
  if (/\b\d{2}:\d{2}\b/.test(name) && !price) return true;
  if (price && /\b20[12]\d\b/.test(price)) return true;
  // Too many pipe separators means nav/footer dump
  if ((name.match(/\|/g) || []).length >= 3) return true;
  return false;
}

function splitNameAndDescription(rawTitle: string): { name: string; description?: string } {
  const cleaned = cleanText(rawTitle).replace(/[|]+$/g, '').trim();
  // Pattern: "Margherita — sos pomidorowy, mozzarella, bazylia"
  const dashSplit = cleaned.split(/\s+[—–-]\s+/);
  if (dashSplit.length >= 2 && dashSplit[0].length >= 2 && dashSplit[0].length <= 65) {
    return {
      name: cleanText(dashSplit[0]),
      description: cleanText(dashSplit.slice(1).join(' - ')),
    };
  }
  // Pattern: "Margherita (sos pomidorowy, mozzarella)"
  const parenMatch = cleaned.match(/^([^(]{2,65})\(([^)]{5,280})\)$/);
  if (parenMatch) {
    return {
      name: cleanText(parenMatch[1]),
      description: cleanText(parenMatch[2]),
    };
  }
  return { name: cleaned };
}

function deduplicateSections(sections: MenuSection[]): MenuSection[] {
  const seen = new Set<string>();
  const out: MenuSection[] = [];

  for (const section of sections) {
    const cleanItems: MenuItem[] = [];
    for (const item of section.items) {
      const key = `${item.name.toLowerCase().replace(/\s+/g, ' ')}|${(item.price || '').toLowerCase()}`;
      if (seen.has(key)) continue;
      if (looksLikeNoiseItem(item.name, item.price)) continue;
      seen.add(key);
      cleanItems.push(item);
    }
    if (cleanItems.length > 0) {
      const existing = out.find((s) => s.title.toLowerCase() === section.title.toLowerCase());
      if (existing) {
        existing.items.push(...cleanItems);
      } else {
        out.push({ title: section.title, items: cleanItems });
      }
    }
  }
  return out;
}

function countItems(sections: MenuSection[]): number {
  return sections.reduce((sum, s) => sum + s.items.length, 0);
}

function findDominantCurrency(sections: MenuSection[]): string | undefined {
  const counts: Record<string, number> = {};
  for (const sec of sections) {
    for (const item of sec.items) {
      if (item.currency) {
        counts[item.currency] = (counts[item.currency] || 0) + 1;
      }
    }
  }
  const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return sorted[0]?.[0];
}

function computeConfidence(
  strategy: ExtractionStrategy,
  sections: MenuSection[]
): MenuConfidence {
  const total = countItems(sections);
  if (total === 0) return 'none';
  const withPrices = sections.reduce(
    (sum, s) => sum + s.items.filter((i) => Boolean(i.price)).length,
    0
  );
  const priceRatio = withPrices / total;

  if (strategy === 'json-ld' && total >= 3) return 'high';
  if ((strategy === 'embedded-json' || strategy === 'html-dom' || strategy === 'table-dl') && total >= 5 && priceRatio >= 0.6) {
    return 'high';
  }
  if (total >= 3 && priceRatio >= 0.5) return 'medium';
  if (strategy === 'regex-lines' && total >= 5 && priceRatio >= 0.8) return 'medium';
  return 'low';
}

// ---------- Strategy 1: JSON-LD / Schema.org Menu ----------

function formatOfferPrice(offers: unknown): { price?: string; currency?: string; priceNumeric?: number } {
  const offerObj = Array.isArray(offers) ? offers[0] : offers;
  if (!offerObj || typeof offerObj !== 'object') return {};
  const o = offerObj as Record<string, unknown>;
  const rawPrice = o.price ?? o.lowPrice;
  if (rawPrice === undefined || rawPrice === null || rawPrice === '') return {};
  const num = typeof rawPrice === 'number' ? rawPrice : parseFloat(String(rawPrice).replace(',', '.'));
  const currency = typeof o.priceCurrency === 'string' ? o.priceCurrency.toUpperCase() : undefined;
  const suffix = currency === 'PLN' ? 'zł' : currency === 'EUR' ? '€' : currency === 'USD' ? '$' : currency === 'GBP' ? '£' : currency || '';
  if (Number.isFinite(num)) {
    const formatted = Number.isInteger(num) ? `${num}` : num.toFixed(2).replace('.', ',');
    return {
      price: suffix ? `${formatted} ${suffix}` : formatted,
      currency,
      priceNumeric: num,
    };
  }
  return { price: String(rawPrice), currency };
}

function toSafeDetailsUrl(raw: unknown, baseUrl?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#')) return undefined;
  try {
    const parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    // Skip same-page hash-only links
    if (baseUrl) {
      const base = new URL(baseUrl);
      if (
        parsed.hostname === base.hostname &&
        parsed.pathname.replace(/\/$/, '') === base.pathname.replace(/\/$/, '') &&
        parsed.search === base.search
      ) {
        return undefined;
      }
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function getAnchorHash(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const hashIdx = raw.indexOf('#');
  if (hashIdx === -1) return undefined;
  const id = raw.slice(hashIdx + 1).trim();
  return /^[a-zA-Z0-9_-]{2,80}$/.test(id) ? id : undefined;
}

function extractDescriptionFromJsonLd(obj: Record<string, unknown>): string | undefined {
  for (const key of ['description', 'disambiguatingDescription', 'alternateName']) {
    const val = obj[key];
    if (typeof val === 'string') {
      const cleaned = cleanText(val.replace(/<[^>]+>/g, ' '));
      if (cleaned && cleaned.length >= 2 && cleaned.length <= 400) return cleaned;
    }
  }
  return undefined;
}

function extractComponentsFromJsonLd(obj: Record<string, unknown>): string[] | undefined {
  if (Array.isArray(obj.recipeIngredient)) {
    const list = obj.recipeIngredient
      .map((x) => (typeof x === 'string' ? cleanText(x) : ''))
      .filter((x) => x.length >= 2 && x.length <= 120);
    if (list.length > 0) return list.slice(0, 20);
  }
  return undefined;
}

function walkJsonLdNode(
  node: unknown,
  sections: MenuSection[],
  currentSectionTitle = 'Menu',
  baseUrl?: string
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const el of node) walkJsonLdNode(el, sections, currentSectionTitle, baseUrl);
    return;
  }

  const obj = node as Record<string, unknown>;
  const rawType = obj['@type'];
  const types = Array.isArray(rawType) ? rawType : typeof rawType === 'string' ? [rawType] : [];
  const lowerTypes = types.map((t) => String(t).toLowerCase());

  if (obj['@graph']) {
    walkJsonLdNode(obj['@graph'], sections, currentSectionTitle, baseUrl);
  }

  if (obj.hasMenu) {
    walkJsonLdNode(obj.hasMenu, sections, currentSectionTitle, baseUrl);
  }

  if (lowerTypes.includes('menusection') || obj.hasMenuSection || obj.hasMenuItem) {
    const secTitle = typeof obj.name === 'string' && cleanText(obj.name) ? cleanText(obj.name) : currentSectionTitle;
    if (obj.hasMenuSection) {
      walkJsonLdNode(obj.hasMenuSection, sections, secTitle, baseUrl);
    }
    if (obj.hasMenuItem) {
      const itemsArr = Array.isArray(obj.hasMenuItem) ? obj.hasMenuItem : [obj.hasMenuItem];
      const sectionItems: MenuItem[] = [];
      for (const rawItem of itemsArr) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const mi = rawItem as Record<string, unknown>;
        const miType = String(mi['@type'] || '').toLowerCase();
        if (miType === 'menusection') {
          walkJsonLdNode(mi, sections, secTitle, baseUrl);
          continue;
        }
        const name = typeof mi.name === 'string' ? cleanText(mi.name) : '';
        if (!name) continue;
        const description = extractDescriptionFromJsonLd(mi);
        const components = extractComponentsFromJsonLd(mi);
        const offerObj = Array.isArray(mi.offers) ? mi.offers[0] : mi.offers;
        const offerUrl = offerObj && typeof offerObj === 'object' ? (offerObj as Record<string, unknown>).url : undefined;
        const detailsUrl = toSafeDetailsUrl(mi.url ?? offerUrl, baseUrl);
        const { price, currency, priceNumeric } = formatOfferPrice(mi.offers);
        const dietStr = `${name} ${description || ''} ${(components || []).join(' ')} ${JSON.stringify(mi.suitableForDiet || '')}`;
        sectionItems.push({
          name,
          description,
          components,
          detailsUrl,
          price,
          priceNumeric,
          currency,
          tags: detectDietTags(dietStr),
        });
      }
      if (sectionItems.length > 0) {
        sections.push({ title: secTitle, items: sectionItems });
      }
    }
    return;
  }

  if (lowerTypes.includes('menuitem')) {
    const name = typeof obj.name === 'string' ? cleanText(obj.name) : '';
    if (!name) return;
    const description = extractDescriptionFromJsonLd(obj);
    const components = extractComponentsFromJsonLd(obj);
    const offerObj = Array.isArray(obj.offers) ? obj.offers[0] : obj.offers;
    const offerUrl = offerObj && typeof offerObj === 'object' ? (offerObj as Record<string, unknown>).url : undefined;
    const detailsUrl = toSafeDetailsUrl(obj.url ?? offerUrl, baseUrl);
    const { price, currency, priceNumeric } = formatOfferPrice(obj.offers);
    const existing = sections.find((s) => s.title === currentSectionTitle);
    const item: MenuItem = {
      name,
      description,
      components,
      detailsUrl,
      price,
      priceNumeric,
      currency,
      tags: detectDietTags(`${name} ${description || ''} ${(components || []).join(' ')}`),
    };
    if (existing) existing.items.push(item);
    else sections.push({ title: currentSectionTitle, items: [item] });
  }
}

function enrichItemsFromDom(
  $: cheerio.CheerioAPI,
  sections: MenuSection[],
  baseUrl?: string
): void {
  const needsEnrich = new Map<string, MenuItem[]>();
  for (const sec of sections) {
    for (const item of sec.items) {
      if (!item.description || !item.detailsUrl || !item.components?.length) {
        const key = item.name.toLowerCase();
        const arr = needsEnrich.get(key) || [];
        arr.push(item);
        needsEnrich.set(key, arr);
      }
    }
  }
  if (needsEnrich.size === 0) return;

  $('h2, h3, h4, h5, h6, strong, span, div, a, p').each((_, el) => {
    const node = $(el);
    if (node.children().length > 1) return;
    const txt = cleanText(node.text());
    if (!txt || txt.length > 90) return;
    const matchedItems = needsEnrich.get(txt.toLowerCase());
    if (!matchedItems) return;

    // Look for a compact card around this exact dish title
    let card = node.parent();
    for (let step = 0; step < 3; step++) {
      if (!card.length) break;
      const cardText = cleanText(card.text());
      if (cardText.length > txt.length + 3 && cardText.length <= 360) {
        const stripped = cleanText(
          cardText
            .replace(txt, '')
            .replace(PRICE_REGEX, '')
            .replace(/\d{1,4}(?:[.,]\d{1,2})?(?:\s?\/\s?\d{1,4}(?:[.,]\d{1,2})?)?\s?(?:zł(?:otych|ote)?\.?|PLN|EUR|USD|GBP|CHF|€|\$|£|,-)/gi, '')
            .replace(/\b(zamów|dodaj|więcej|sprawdź|szczegóły|order|add)\b/gi, '')
        );
        const anchorHref = card.is('a[href]')
          ? card.attr('href')
          : card.find('a[href]').first().attr('href');
        const safeHref = toSafeDetailsUrl(anchorHref, baseUrl);
        const anchorId = getAnchorHash(anchorHref);

        for (const item of matchedItems) {
          if (!item.description && stripped.length >= 4 && stripped.length <= 240 && stripped.toLowerCase() !== item.name.toLowerCase()) {
            item.description = stripped;
            item.tags = detectDietTags(`${item.name} ${item.description} ${(item.components || []).join(' ')}`);
          }
          if (!item.detailsUrl && safeHref) {
            item.detailsUrl = safeHref;
          }
          if ((!item.components || item.components.length === 0) && anchorId) {
            const target = $(`#${anchorId}`);
            if (target.length) {
              const liItems = target
                .find('li')
                .toArray()
                .map((li) => cleanText($(li).text()))
                .filter((s) => s.length >= 2 && s.length <= 140);
              if (liItems.length >= 2) {
                item.components = liItems.slice(0, 20);
              }
            }
          }
        }
        break;
      }
      card = card.parent();
    }
  });
}

function extractFromJsonLd(
  $: cheerio.CheerioAPI,
  baseUrl?: string
): { sections: MenuSection[]; blockCount: number } {
  const sections: MenuSection[] = [];
  const scripts = $('script[type="application/ld+json"]');
  scripts.each((_, el) => {
    const raw = $(el).html();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      walkJsonLdNode(parsed, sections, 'Menu', baseUrl);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });
  const deduped = deduplicateSections(sections);
  if (deduped.length > 0) {
    enrichItemsFromDom($, deduped, baseUrl);
  }
  return { sections: deduped, blockCount: scripts.length };
}

// ---------- Strategy 2: Embedded JSON (Next.js / Nuxt / SPA payloads) ----------

function walkEmbeddedJsonForItems(
  node: unknown,
  found: Array<{ category: string; item: MenuItem }>,
  currentCategory = 'Menu',
  depth = 0
): void {
  if (depth > 8 || !node || typeof node !== 'object' || found.length > 150) return;

  if (Array.isArray(node)) {
    for (const el of node) {
      walkEmbeddedJsonForItems(el, found, currentCategory, depth + 1);
    }
    return;
  }

  const obj = node as Record<string, unknown>;
  const nameRaw = typeof obj.name === 'string' ? obj.name : typeof obj.title === 'string' ? obj.title : '';
  const priceRaw = obj.price ?? obj.cost ?? obj.cena;

  // Check if this looks like a category wrapper with nested items array
  const nestedItems = obj.items ?? obj.products ?? obj.dishes ?? obj.menuItems ?? obj.pozycje;
  if (Array.isArray(nestedItems) && nestedItems.length > 0) {
    const nextCat =
      nameRaw && nameRaw.length <= 50 && !PRICE_REGEX.test(nameRaw)
        ? cleanText(nameRaw)
        : currentCategory;
    walkEmbeddedJsonForItems(nestedItems, found, nextCat, depth + 1);
    return;
  }

  // Check if this looks like a dish item object
  if (
    nameRaw &&
    nameRaw.length >= 2 &&
    nameRaw.length <= 90 &&
    priceRaw !== undefined &&
    priceRaw !== null &&
    (typeof priceRaw === 'number' || typeof priceRaw === 'string')
  ) {
    const descRaw =
      typeof obj.description === 'string'
        ? obj.description
        : typeof obj.desc === 'string'
          ? obj.desc
          : typeof obj.ingredients === 'string'
            ? obj.ingredients
            : typeof obj.opis === 'string'
              ? obj.opis
              : undefined;

    const priceStrRaw = String(priceRaw).trim();
    const numeric = parseFloat(priceStrRaw.replace(',', '.'));
    if (Number.isFinite(numeric) && numeric >= 2 && numeric <= 999) {
      const currency =
        typeof obj.currency === 'string'
          ? obj.currency.toUpperCase()
          : detectCurrency(priceStrRaw) || 'PLN';
      const formattedPrice = STRICT_CURRENCY_REGEX.test(priceStrRaw)
        ? normalizePriceString(priceStrRaw)
        : `${Number.isInteger(numeric) ? numeric : numeric.toFixed(2).replace('.', ',')} ${
            currency === 'PLN' ? 'zł' : currency === 'EUR' ? '€' : currency === 'USD' ? '$' : currency
          }`;
      const cleanName = cleanText(nameRaw);
      const cleanDesc = descRaw ? cleanText(descRaw.replace(/<[^>]+>/g, ' ')) : undefined;
      if (!looksLikeNoiseItem(cleanName, formattedPrice)) {
        found.push({
          category: currentCategory,
          item: {
            name: cleanName,
            description: cleanDesc && cleanDesc.length <= 260 ? cleanDesc : undefined,
            price: formattedPrice,
            priceNumeric: numeric,
            currency,
            tags: detectDietTags(`${cleanName} ${cleanDesc || ''}`),
          },
        });
      }
    }
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      walkEmbeddedJsonForItems(val, found, currentCategory, depth + 1);
    }
  }
}

function extractFromEmbeddedJson($: cheerio.CheerioAPI): MenuSection[] {
  const found: Array<{ category: string; item: MenuItem }> = [];
  const nextData = $('script#__NEXT_DATA__').html();
  if (nextData) {
    try {
      walkEmbeddedJsonForItems(JSON.parse(nextData), found);
    } catch {
      // ignore
    }
  }
  if (found.length < 3) return [];

  const grouped = new Map<string, MenuItem[]>();
  for (const entry of found) {
    const list = grouped.get(entry.category) || [];
    list.push(entry.item);
    grouped.set(entry.category, list);
  }
  const sections: MenuSection[] = Array.from(grouped.entries()).map(([title, items]) => ({
    title,
    items,
  }));
  return deduplicateSections(sections);
}

// ---------- Strategy 3: BeautifulSoup-style HTML / CSS DOM Extraction ----------

function isInIgnoredContainer($: cheerio.CheerioAPI, el: AnyNode): boolean {
  let curr: cheerio.Cheerio<AnyNode> = $(el);
  for (let i = 0; i < 6; i++) {
    const parent = curr.parent();
    if (!parent.length) break;
    const tag = (parent.prop('tagName') || '').toString().toLowerCase();
    if (tag === 'footer' || tag === 'nav' || tag === 'script' || tag === 'style' || tag === 'noscript') {
      return true;
    }
    const clsId = `${parent.attr('class') || ''} ${parent.attr('id') || ''}`;
    if (SOCIAL_OR_ADMIN_CLASSES.test(clsId) && !/menu|karta|dish|food/i.test(clsId)) {
      return true;
    }
    curr = parent;
  }
  return false;
}

function findNearestHeading($: cheerio.CheerioAPI, el: AnyNode): string {
  // Check preceding siblings or parent's preceding siblings for h1..h4 or section title
  let curr = $(el);
  for (let depth = 0; depth < 5; depth++) {
    const prevHeading = curr.prevAll('h1, h2, h3, h4, h5, [class*="category-title"], [class*="section-title"], [class*="menu-category"]').first();
    if (prevHeading.length) {
      const txt = cleanText(prevHeading.text());
      if (txt && txt.length >= 2 && txt.length <= 60 && !PRICE_REGEX.test(txt) && !NOISE_PHRASES_REGEX.test(txt)) {
        return txt;
      }
    }
    // Check heading inside the same container before this element
    const parent = curr.parent();
    if (!parent.length) break;
    const containerHeading = parent.children('h1, h2, h3, h4, h5, .category-title, .section-title').first();
    if (containerHeading.length && containerHeading[0] !== el) {
      const txt = cleanText(containerHeading.text());
      if (txt && txt.length >= 2 && txt.length <= 60 && !PRICE_REGEX.test(txt) && !NOISE_PHRASES_REGEX.test(txt)) {
        return txt;
      }
    }
    curr = parent;
  }
  return 'Menu';
}

function extractFromTablesAndDl($: cheerio.CheerioAPI): MenuSection[] {
  const sections: MenuSection[] = [];
  let currentSection = 'Menu';

  $('table tr').each((_, tr) => {
    if (isInIgnoredContainer($, tr)) return;
    const cells = $(tr).find('td, th').toArray().map((c) => cleanText($(c).text())).filter(Boolean);
    if (cells.length === 0) return;

    if (cells.length === 1 && cells[0].length <= 50 && !PRICE_REGEX.test(cells[0])) {
      if (MENU_SECTION_KEYWORDS.test(cells[0]) || $(tr).find('th').length > 0) {
        currentSection = cells[0];
      }
      return;
    }

    const lastCell = cells[cells.length - 1];
    if (PRICE_ONLY_REGEX.test(lastCell) && STRICT_CURRENCY_REGEX.test(lastCell) && cells.length >= 2) {
      const priceStr = normalizePriceString(lastCell);
      const { name, description } = splitNameAndDescription(cells[0]);
      const extraDesc = cells.length >= 3 ? cells.slice(1, -1).join(' · ') : description;
      if (!looksLikeNoiseItem(name, priceStr)) {
        const secTitle = currentSection !== 'Menu' ? currentSection : findNearestHeading($, tr);
        const item: MenuItem = {
          name,
          description: extraDesc && extraDesc.length <= 260 ? extraDesc : undefined,
          price: priceStr,
          priceNumeric: parsePriceNumber(priceStr),
          currency: detectCurrency(priceStr),
          tags: detectDietTags(`${name} ${extraDesc || ''}`),
        };
        const existing = sections.find((s) => s.title === secTitle);
        if (existing) existing.items.push(item);
        else sections.push({ title: secTitle, items: [item] });
      }
    }
  });

  // <dl> <dt>Dish — price</dt> <dd>Ingredients</dd> </dl>
  $('dl').each((_, dl) => {
    if (isInIgnoredContainer($, dl)) return;
    const secTitle = findNearestHeading($, dl);
    $(dl).children('dt').each((__, dt) => {
      const dtText = cleanText($(dt).text());
      const ddText = cleanText($(dt).next('dd').text());
      const combined = `${dtText} ${ddText}`;
      const priceMatch = combined.match(PRICE_REGEX);
      if (!priceMatch) return;
      const priceStr = normalizePriceString(priceMatch[0]);
      const nameClean = cleanText(dtText.replace(PRICE_REGEX, ''));
      const descClean = cleanText(ddText.replace(PRICE_REGEX, ''));
      const { name, description } = splitNameAndDescription(nameClean);
      if (!looksLikeNoiseItem(name, priceStr)) {
        const item: MenuItem = {
          name,
          description: descClean || description,
          price: priceStr,
          priceNumeric: parsePriceNumber(priceStr),
          currency: detectCurrency(priceStr),
          tags: detectDietTags(`${name} ${descClean || description || ''}`),
        };
        const existing = sections.find((s) => s.title === secTitle);
        if (existing) existing.items.push(item);
        else sections.push({ title: secTitle, items: [item] });
      }
    });
  });

  return deduplicateSections(sections);
}

const ITEM_CARD_SELECTORS = [
  '.menu-item',
  '.menu__item',
  '.menu_item',
  '.menu-row',
  '.dish',
  '.dish-item',
  '.food-item',
  '.meal-item',
  '.meal',
  '.karta-item',
  '.pozycja',
  '.danie',
  '.cennik-item',
  '.price-item',
  '.price-list-item',
  '.product-item',
  '[class*="menu-item"]',
  '[class*="MenuItem"]',
  '[class*="dish-card"]',
  '[class*="food-card"]',
  '[class*="menu-position"]',
  '[class*="price-row"]',
  '[data-testid*="menu-item"]',
  '[itemprop="hasMenuItem"]',
].join(',');

const NAME_SELECTORS =
  'h2, h3, h4, h5, h6, strong, [class*="name"], [class*="title"], [class*="nazwa"], [itemprop="name"]';
const DESC_SELECTORS =
  'p, [class*="desc"], [class*="opis"], [class*="ingredient"], [class*="sklad"], [class*="subtitle"], [itemprop="description"]';
const PRICE_SELECTORS =
  '[class*="price"], [class*="cena"], [class*="cost"], [class*="koszt"], [class*="amount"], [itemprop="price"]';

function extractFromHtmlDom($: cheerio.CheerioAPI): MenuSection[] {
  const sections: MenuSection[] = [];

  // Pass A: Semantic class selectors (BeautifulSoup style)
  $(ITEM_CARD_SELECTORS).each((_, el) => {
    if (isInIgnoredContainer($, el)) return;
    const node = $(el);
    const fullText = cleanText(node.text());
    if (!fullText || fullText.length > 500) return;

    const priceEl = node.find(PRICE_SELECTORS).first();
    let priceRaw = cleanText(priceEl.text());
    if (!priceRaw || !/\d/.test(priceRaw)) {
      const m = fullText.match(PRICE_REGEX);
      priceRaw = m ? m[0] : '';
    }
    if (!priceRaw) return;
    const priceMatch = priceRaw.match(PRICE_REGEX);
    const priceStr = priceMatch ? normalizePriceString(priceMatch[0]) : '';
    if (!priceStr) return;

    const nameEl = node.find(NAME_SELECTORS).first();
    let name = cleanText(nameEl.text()).replace(PRICE_REGEX, '').trim();
    if (!name) {
      name = cleanText(fullText.replace(priceRaw, '').replace(PRICE_REGEX, ''));
    }

    let description = cleanText(node.find(DESC_SELECTORS).first().text())
      .replace(PRICE_REGEX, '')
      .trim();
    if (description && description.toLowerCase() === name.toLowerCase()) {
      description = '';
    }
    if (!description) {
      const split = splitNameAndDescription(name);
      name = split.name;
      description = split.description || '';
    }

    if (looksLikeNoiseItem(name, priceStr)) return;

    const secTitle = findNearestHeading($, el);
    const item: MenuItem = {
      name,
      description: description && description.length <= 280 ? description : undefined,
      price: priceStr,
      priceNumeric: parsePriceNumber(priceStr),
      currency: detectCurrency(priceStr),
      tags: detectDietTags(`${name} ${description}`),
    };
    const existing = sections.find((s) => s.title === secTitle);
    if (existing) existing.items.push(item);
    else sections.push({ title: secTitle, items: [item] });
  });

  const passACount = countItems(deduplicateSections(sections));
  if (passACount >= 4) {
    return deduplicateSections(sections);
  }

  // Pass B: Structural price-node climbing (works even with Tailwind/random CSS hashes!)
  const priceCandidates = $('span, div, td, p, strong, b, em').filter((_, el) => {
    const node = $(el);
    if (node.children().length > 1) return false;
    const txt = cleanText(node.text());
    return txt.length >= 3 && txt.length <= 22 && PRICE_ONLY_REGEX.test(txt) && STRICT_CURRENCY_REGEX.test(txt);
  });

  priceCandidates.each((_, priceNode) => {
    if (isInIgnoredContainer($, priceNode)) return;
    const priceStr = normalizePriceString(cleanText($(priceNode).text()));
    if (!priceStr) return;

    // Walk up 1-2 levels to find the smallest card/row that contains dish title + price
    let container = $(priceNode).parent();
    for (let step = 0; step < 3; step++) {
      if (!container.length) break;
      const text = cleanText(container.text());
      const withoutPrice = cleanText(text.replace(priceStr, '').replace(PRICE_REGEX, ''));
      if (withoutPrice.length >= 3 && withoutPrice.length <= 260) {
        const headingText = cleanText(
          container.find('h2, h3, h4, h5, h6, strong, b').first().text()
        )
          .replace(PRICE_REGEX, '')
          .trim();

        let name = '';
        let description = '';
        if (headingText && headingText.length >= 2 && headingText.length <= 80 && !PRICE_ONLY_REGEX.test(headingText)) {
          name = headingText;
          const rest = cleanText(withoutPrice.replace(headingText, ''));
          if (rest.length >= 4 && rest.length <= 240) {
            description = rest;
          }
        } else {
          const split = splitNameAndDescription(withoutPrice);
          name = split.name;
          description = split.description || '';
        }

        if (!looksLikeNoiseItem(name, priceStr)) {
          const secTitle = findNearestHeading($, container[0]);
          const item: MenuItem = {
            name,
            description: description || undefined,
            price: priceStr,
            priceNumeric: parsePriceNumber(priceStr),
            currency: detectCurrency(priceStr),
            tags: detectDietTags(`${name} ${description}`),
          };
          const existing = sections.find((s) => s.title === secTitle);
          if (existing) existing.items.push(item);
          else sections.push({ title: secTitle, items: [item] });
          break;
        }
      }
      container = container.parent();
    }
  });

  return deduplicateSections(sections);
}

// ---------- Strategy 4: Regex Line-by-Line Text Fallback ----------

function extractFromRegexLines($: cheerio.CheerioAPI): { sections: MenuSection[]; rawLines: string[] } {
  const clone = cheerio.load($.html());
  clone('script, style, noscript, svg, nav, footer, iframe').remove();

  // Insert newlines after block elements so text preserves visual lines
  clone('br, p, div, li, tr, h1, h2, h3, h4, h5, h6, dt, dd, section, article').each((_, el) => {
    clone(el).append('\n');
  });

  const rawText = clone('body').text() || '';
  const lines = rawText
    .split('\n')
    .map((l) => cleanText(l))
    .filter((l) => l.length >= 2 && l.length <= 260);

  const sections: MenuSection[] = [];
  const rawLines: string[] = [];
  let currentSection = 'Menu';

  const pushItem = (secTitle: string, item: MenuItem) => {
    const existing = sections.find((s) => s.title === secTitle);
    if (existing) existing.items.push(item);
    else sections.push({ title: secTitle, items: [item] });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Check section heading candidate
    if (
      line.length <= 42 &&
      !PRICE_REGEX.test(line) &&
      !NOISE_PHRASES_REGEX.test(line) &&
      MENU_SECTION_KEYWORDS.test(line)
    ) {
      currentSection = line.replace(/:$/, '');
      continue;
    }

    // Case 1: Dish + Price on the same line
    const priceMatch = line.match(PRICE_REGEX);
    if (priceMatch && STRICT_CURRENCY_REGEX.test(priceMatch[0])) {
      rawLines.push(line);
      const priceStr = normalizePriceString(priceMatch[0]);
      const rest = cleanText(line.replace(priceMatch[0], ''));

      if (rest.length >= 3) {
        const { name, description } = splitNameAndDescription(rest);
        // Optional description on the next line if it has no price and isn't a heading
        let finalDesc = description;
        const nextLine = lines[i + 1];
        if (
          !finalDesc &&
          nextLine &&
          nextLine.length >= 8 &&
          nextLine.length <= 160 &&
          !PRICE_REGEX.test(nextLine) &&
          !MENU_SECTION_KEYWORDS.test(nextLine) &&
          !NOISE_PHRASES_REGEX.test(nextLine)
        ) {
          finalDesc = nextLine;
        }
        if (!looksLikeNoiseItem(name, priceStr)) {
          pushItem(currentSection, {
            name,
            description: finalDesc,
            price: priceStr,
            priceNumeric: parsePriceNumber(priceStr),
            currency: detectCurrency(priceStr),
            tags: detectDietTags(`${name} ${finalDesc || ''}`),
          });
        }
      } else if (i > 0) {
        // Case 2: Price alone on this line, dish name on previous line
        const prev = lines[i - 1];
        const prevPrev = i > 1 ? lines[i - 2] : undefined;
        if (prev && !PRICE_REGEX.test(prev) && !MENU_SECTION_KEYWORDS.test(prev)) {
          // Sometimes order is: Name -> Description -> Price
          const prevLooksLikeDesc =
            prevPrev &&
            prevPrev.length <= 45 &&
            prev.length > prevPrev.length + 10 &&
            prev.includes(',') &&
            !PRICE_REGEX.test(prevPrev) &&
            !MENU_SECTION_KEYWORDS.test(prevPrev);

          const nameCandidate = prevLooksLikeDesc && prevPrev ? prevPrev : prev;
          const descCandidate = prevLooksLikeDesc ? prev : undefined;
          const { name, description } = splitNameAndDescription(nameCandidate);
          if (!looksLikeNoiseItem(name, priceStr)) {
            pushItem(currentSection, {
              name,
              description: descCandidate || description,
              price: priceStr,
              priceNumeric: parsePriceNumber(priceStr),
              currency: detectCurrency(priceStr),
              tags: detectDietTags(`${name} ${descCandidate || description || ''}`),
            });
          }
        }
      }
    }
  }

  return {
    sections: deduplicateSections(sections),
    rawLines: rawLines.slice(0, 60),
  };
}

// ---------- Link Discovery (Menu subpages & PDF menus) ----------

export function discoverLinks(
  $: cheerio.CheerioAPI,
  baseUrl: string
): { menuLinks: MenuPdfLink[]; pdfLinks: MenuPdfLink[] } {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return { menuLinks: [], pdfLinks: [] };
  }

  const menuScored: Array<{ score: number; label: string; url: string }> = [];
  const pdfMap = new Map<string, MenuPdfLink>();
  const seenMenuUrls = new Set<string>([base.toString().replace(/\/$/, '')]);

  $('a[href]').each((_, el) => {
    const hrefRaw = ($(el).attr('href') || '').trim();
    if (!hrefRaw || hrefRaw.startsWith('#') || /^(mailto|tel|javascript|data):/i.test(hrefRaw)) {
      return;
    }

    let absUrl: URL;
    try {
      absUrl = new URL(hrefRaw, base);
    } catch {
      return;
    }
    if (absUrl.protocol !== 'http:' && absUrl.protocol !== 'https:') return;
    absUrl.hash = '';
    const absStr = absUrl.toString();
    const label = cleanText($(el).text()).slice(0, 60) || absUrl.pathname.split('/').pop() || 'Menu';

    // PDF detection (can be same origin or CDN)
    if (/\.pdf(\?|$)/i.test(absUrl.pathname + absUrl.search)) {
      const pdfScore = MENU_LINK_REGEX.test(`${label} ${absUrl.pathname}`) ? 2 : 1;
      if (!pdfMap.has(absStr)) {
        pdfMap.set(absStr, {
          label: pdfScore === 2 ? label : `PDF: ${label}`,
          url: absStr,
        });
      }
      return;
    }

    // Skip non-HTML asset files (images, videos, archives, office docs)
    if (/\.(jpe?g|png|webp|gif|svg|avif|bmp|ico|mp4|webm|zip|rar|docx?|xlsx?)(\?|$)/i.test(absUrl.pathname + absUrl.search)) {
      return;
    }

    // Internal menu page links or same-domain menu subdomains (e.g. menu.restauracja.pl)
    const baseApex = getApexDomain(base.hostname);
    const linkApex = getApexDomain(absUrl.hostname);
    const isMenuSubdomain =
      absUrl.hostname !== base.hostname &&
      Boolean(baseApex && linkApex && baseApex === linkApex) &&
      /^(menu|karta|zamow|order|sklep|online)\./i.test(absUrl.hostname);
    if (absUrl.hostname !== base.hostname && !isMenuSubdomain) return;
    const normalized = absStr.replace(/\/$/, '');
    if (seenMenuUrls.has(normalized)) return;
    if (NON_MENU_LINK_REGEX.test(absStr)) return;

    // Do not treat bare root "/" as a menu subpage unless base itself has no menu info
    const isRootLink = absUrl.pathname === '/' || absUrl.pathname === '';
    if (isRootLink && base.pathname !== '/' && base.pathname !== '') {
      return;
    }

    // Skip single dish/product detail links or links whose visible text contains a price
    if (/\/(danie|produkt|product|dish|item|pozycja)\//i.test(absUrl.pathname)) {
      return;
    }
    const inlinePriceLike =
      PRICE_REGEX.test(label) ||
      /\d{1,4}(?:[.,]\d{1,2})?\s?(?:zł|pln|eur|usd|gbp|chf|€|\$|£)/i.test(label);
    if (inlinePriceLike && label.length > 6) {
      return;
    }

    const hay = `${label} ${absUrl.pathname}`;
    if (!MENU_LINK_REGEX.test(hay)) return;

    let score = 0;
    if (/\b(menu|karta|karta-dan|pełny cennik|cennik|speisekarte)\b/i.test(label)) score += 6;
    if (/\/(menu|karta|karta-dan|nasze-menu|food|cennik|speisekarte)\/?$/i.test(absUrl.pathname)) {
      score += 8;
    } else if (MENU_LINK_REGEX.test(absUrl.pathname)) {
      score += 4;
    }
    if (/\b(lunch|napoje|drinks|bar|wina|alkohole)\b/i.test(hay)) score -= 2;
    if (isRootLink) score -= 5;

    if (score >= 4) {
      seenMenuUrls.add(normalized);
      menuScored.push({ score, label, url: absStr });
    }
  });

  menuScored.sort((a, b) => b.score - a.score);

  const pdfLinks = Array.from(pdfMap.values()).sort((a, b) => {
    const aMenu = MENU_LINK_REGEX.test(`${a.label} ${a.url}`) ? 1 : 0;
    const bMenu = MENU_LINK_REGEX.test(`${b.label} ${b.url}`) ? 1 : 0;
    return bMenu - aMenu;
  });

  return {
    menuLinks: menuScored.slice(0, 6).map(({ label, url }) => ({ label, url })),
    pdfLinks: pdfLinks.slice(0, 6),
  };
}

function detectJsRenderedShell($: cheerio.CheerioAPI): boolean {
  const bodyTextLen = cleanText($('body').text()).length;
  const hasSpaRoot =
    $('#root').length > 0 ||
    $('#app').length > 0 ||
    $('#__next').length > 0 ||
    $('app-root').length > 0;
  return hasSpaRoot && bodyTextLen < 180;
}

export function parseMenuFromHtml(
  html: string,
  pageUrl: string
): Omit<ParsedMenuResult, 'fetchedPages' | 'parseTimeMs'> {
  const $ = cheerio.load(html);
  const pageTitle = cleanText($('title').first().text()).slice(0, 120) || undefined;
  const { menuLinks, pdfLinks } = discoverLinks($, pageUrl);
  const isJsRenderedLikely = detectJsRenderedShell($);

  const candidates: Array<{
    strategy: ExtractionStrategy;
    sections: MenuSection[];
    score: number;
  }> = [];

  const jsonLdRes = extractFromJsonLd($, pageUrl);
  const jsonLdCount = countItems(jsonLdRes.sections);
  if (jsonLdRes.sections.length > 0) {
    candidates.push({
      strategy: 'json-ld',
      sections: jsonLdRes.sections,
      score: jsonLdCount * 3 + 20,
    });
  }

  const embedded = extractFromEmbeddedJson($);
  const embeddedCount = countItems(embedded);
  if (embedded.length > 0) {
    candidates.push({ strategy: 'embedded-json', sections: embedded, score: embeddedCount * 2.2 + 10 });
  }

  const tableDl = extractFromTablesAndDl($);
  const tableDlCount = countItems(tableDl);
  if (tableDl.length > 0) {
    candidates.push({ strategy: 'table-dl', sections: tableDl, score: tableDlCount * 2 + 6 });
  }

  const htmlDom = extractFromHtmlDom($);
  const htmlDomCount = countItems(htmlDom);
  if (htmlDom.length > 0) {
    candidates.push({ strategy: 'html-dom', sections: htmlDom, score: htmlDomCount * 1.8 + 4 });
  }

  const { sections: regexSections, rawLines } = extractFromRegexLines($);
  const regexCount = countItems(regexSections);
  if (regexSections.length > 0) {
    candidates.push({ strategy: 'regex-lines', sections: regexSections, score: regexCount * 1.3 });
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];

  const diagnostics: ParserDiagnostics = {
    redirects: [],
    counts: {
      jsonLdBlocks: jsonLdRes.blockCount,
      jsonLdItems: jsonLdCount,
      embeddedJsonItems: embeddedCount,
      tableDlItems: tableDlCount,
      htmlDomItems: htmlDomCount,
      regexItems: regexCount,
      pdfLinks: pdfLinks.length,
      menuLinks: menuLinks.length,
    },
    steps: [
      {
        stage: 'Analiza HTML',
        detail: `Tytuł: "${pageTitle || 'brak'}" · JSON-LD: ${jsonLdRes.blockCount} bloków (${jsonLdCount} poz.), embedded JSON: ${embeddedCount}, tabele/dl: ${tableDlCount}, HTML/CSS: ${htmlDomCount}, regex: ${regexCount}, PDF: ${pdfLinks.length}, podstrony /menu: ${menuLinks.length}`,
        status: best || pdfLinks.length > 0 ? 'ok' : 'warn',
      },
    ],
  };

  if (!best && pdfLinks.length > 0) {
    return {
      ok: true,
      sourceUrl: pageUrl,
      finalUrl: pageUrl,
      pageTitle,
      strategy: 'pdf-only',
      strategyLabel: STRATEGY_LABELS['pdf-only'],
      confidence: 'medium',
      totalItems: 0,
      sections: [],
      pdfLinks,
      rawLines,
      discoveredMenuLinks: menuLinks,
      warning: 'Ta restauracja udostępnia menu w pliku PDF. Otwórz link poniżej.',
      isJsRenderedLikely,
      diagnostics,
    };
  }

  if (!best) {
    diagnostics.failureCode = isJsRenderedLikely ? 'empty_spa' : 'no_items';
    diagnostics.steps.push({
      stage: 'Brak pozycji',
      detail: isJsRenderedLikely
        ? 'Wykryto pusty kontener SPA (#root/#app/#__next) — treść renderowana przez JS po stronie przeglądarki.'
        : 'Żadna ze strategii (JSON-LD, embedded JSON, tabele/dl, HTML/CSS, regex) nie znalazła pozycji z cenami.',
      status: 'warn',
    });
    return {
      ok: true,
      sourceUrl: pageUrl,
      finalUrl: pageUrl,
      pageTitle,
      strategy: 'none',
      strategyLabel: STRATEGY_LABELS.none,
      confidence: 'none',
      totalItems: 0,
      sections: [],
      pdfLinks,
      rawLines,
      discoveredMenuLinks: menuLinks,
      warning: isJsRenderedLikely
        ? 'Strona ładuje treść dynamicznie w JavaScript (SPA), dlatego parser HTML nie zobaczył pozycji menu.'
        : 'Nie znaleziono pozycji menu z cenami w kodzie HTML tej strony.',
      isJsRenderedLikely,
      diagnostics,
    };
  }

  const totalItems = countItems(best.sections);
  const confidence = computeConfidence(best.strategy, best.sections);
  diagnostics.steps.push({
    stage: 'Wybrana strategia',
    detail: `${STRATEGY_LABELS[best.strategy]} (${totalItems} poz., pewność: ${confidence})`,
    status: 'ok',
  });

  return {
    ok: true,
    sourceUrl: pageUrl,
    finalUrl: pageUrl,
    menuPageUrl: pageUrl,
    pageTitle,
    strategy: best.strategy,
    strategyLabel: STRATEGY_LABELS[best.strategy],
    confidence,
    currency: findDominantCurrency(best.sections),
    totalItems,
    sections: best.sections,
    pdfLinks,
    rawLines,
    discoveredMenuLinks: menuLinks,
    isJsRenderedLikely,
    diagnostics,
  };
}

export async function fetchAndParseMenu(rawUrl: string): Promise<ParsedMenuResult> {
  const startedAt = Date.now();
  let fetchedPages = 0;
  const collectedSteps: ParserLogEntry[] = [];
  let redirects: string[] = [];
  let httpStatus: number | undefined;
  let contentType: string | undefined;
  let htmlBytes: number | undefined;

  try {
    const mainPage = await safeFetchHtml(rawUrl);
    fetchedPages += 1;
    collectedSteps.push(...mainPage.steps);
    redirects = [...mainPage.redirects];
    httpStatus = mainPage.status;
    contentType = mainPage.contentType;
    htmlBytes = mainPage.htmlBytes;

    if (mainPage.isPdf) {
      collectedSteps.push({
        stage: 'Analiza PDF',
        detail: `Wykryto bezpośredni plik PDF: ${mainPage.finalUrl} — próbuję odczytać tekst...`,
        status: 'ok',
        elapsedMs: Date.now() - startedAt,
      });
      const pdfParsed = await fetchAndParsePdfMenu(mainPage.finalUrl, rawUrl, 'PDF menu (tekst)');
      collectedSteps.push({
        stage: 'Wynik PDF',
        detail: pdfParsed.note,
        status: pdfParsed.ok ? 'ok' : 'warn',
        elapsedMs: Date.now() - startedAt,
      });
      if (pdfParsed.result) {
        return {
          ...pdfParsed.result,
          fetchedPages,
          parseTimeMs: Date.now() - startedAt,
          diagnostics: {
            httpStatus,
            contentType,
            htmlBytes: 0,
            redirects,
            steps: collectedSteps,
          },
        };
      }
      return {
        ok: true,
        sourceUrl: rawUrl,
        finalUrl: mainPage.finalUrl,
        strategy: 'pdf-only',
        strategyLabel: STRATEGY_LABELS['pdf-only'],
        confidence: 'medium',
        totalItems: 0,
        sections: [],
        pdfLinks: [{ label: 'Otwórz menu PDF', url: mainPage.finalUrl }],
        rawLines: [],
        discoveredMenuLinks: [],
        warning: pdfParsed.note || 'Podany adres prowadzi bezpośrednio do pliku PDF z menu.',
        fetchedPages,
        parseTimeMs: Date.now() - startedAt,
        diagnostics: {
          httpStatus,
          contentType,
          htmlBytes: 0,
          redirects,
          steps: collectedSteps,
        },
      };
    }

    // Direct Heyzine flipbook URL entered by user
    if (isHeyzineUrl(mainPage.finalUrl)) {
      const pdfUrls = extractHeyzinePdfUrls(mainPage.html);
      if (pdfUrls.length > 0) {
        collectedSteps.push({
          stage: 'Wykryto Heyzine',
          detail: `Znaleziono oryginalny PDF flipbooka: ${pdfUrls[0]}`,
          status: 'ok',
          elapsedMs: Date.now() - startedAt,
        });
        const pdfParsed = await fetchAndParsePdfMenu(
          pdfUrls[0],
          rawUrl,
          'Heyzine Flipbook → PDF'
        );
        collectedSteps.push({
          stage: 'Wynik PDF',
          detail: pdfParsed.note,
          status: pdfParsed.ok ? 'ok' : 'warn',
          elapsedMs: Date.now() - startedAt,
        });
        if (pdfParsed.result) {
          return {
            ...pdfParsed.result,
            pdfLinks: [
              { label: 'Otwórz oryginalny PDF', url: pdfUrls[0] },
              { label: 'Otwórz flipbook (Heyzine)', url: mainPage.finalUrl },
            ],
            fetchedPages,
            parseTimeMs: Date.now() - startedAt,
            diagnostics: {
              httpStatus,
              contentType,
              htmlBytes,
              redirects,
              steps: collectedSteps,
            },
          };
        }
      }
    }

    let bestResult = parseMenuFromHtml(mainPage.html, mainPage.finalUrl);
    bestResult.sourceUrl = rawUrl;
    bestResult.finalUrl = mainPage.finalUrl;
    if (bestResult.diagnostics?.steps) {
      collectedSteps.push(...bestResult.diagnostics.steps);
    }

    // Track external flipbook links (e.g. Heyzine) discovered on homepage or /menu subpages
    const flipbookMap = new Map<string, MenuPdfLink>();
    for (const fb of extractExternalFlipbookUrls(mainPage.html, mainPage.finalUrl)) {
      flipbookMap.set(fb.url, fb);
    }

    // ChoiceQR platform detector: Next.js storefront with public /api/public/menu/full JSON
    if (isChoiceQrHtml(mainPage.html)) {
      const choiceResult = await tryFetchChoiceQrMenu(mainPage.finalUrl, mainPage.html, collectedSteps, startedAt);
      if (choiceResult && choiceResult.totalItems > bestResult.totalItems) {
        bestResult = {
          ...choiceResult,
          sourceUrl: rawUrl,
          finalUrl: mainPage.finalUrl,
          discoveredMenuLinks: bestResult.discoveredMenuLinks,
        };
        fetchedPages += 1;
      }
    }

    // If the homepage has few items or low confidence, follow up to 2 discovered /menu subpages
    // Skip redundant subpage fetch if this page already clearly lists real menu/karta PDFs
    const hasExplicitMenuPdf = bestResult.pdfLinks.some((pdf) =>
      /\b(menu|karta|cennik|breakfast|śniadan|alkohol|drinks)\b/i.test(`${pdf.label} ${pdf.url}`)
    );
    const shouldFollowSubpage =
      bestResult.discoveredMenuLinks.length > 0 &&
      !hasExplicitMenuPdf &&
      (bestResult.totalItems < 6 || bestResult.confidence === 'low' || bestResult.confidence === 'none');

    if (shouldFollowSubpage) {
      const allPdfLinks = new Map<string, MenuPdfLink>();
      for (const pdf of bestResult.pdfLinks) allPdfLinks.set(pdf.url, pdf);

      const candidatesToTry = bestResult.discoveredMenuLinks.slice(0, 2);
      for (const link of candidatesToTry) {
        collectedSteps.push({
          stage: 'Podstrona /menu',
          detail: `Sprawdzam wykryty link: ${link.url}`,
          status: 'ok',
          elapsedMs: Date.now() - startedAt,
        });
        try {
          const subPage = await safeFetchHtml(link.url);
          fetchedPages += 1;

          if (subPage.isPdf) {
            allPdfLinks.set(subPage.finalUrl, {
              label: link.label || 'Menu PDF',
              url: subPage.finalUrl,
            });
            collectedSteps.push({
              stage: 'Podstrona PDF',
              detail: `Znaleziono plik PDF: ${subPage.finalUrl}`,
              status: 'ok',
              elapsedMs: Date.now() - startedAt,
            });
            continue;
          }

          const subParsed = parseMenuFromHtml(subPage.html, subPage.finalUrl);
          for (const pdf of subParsed.pdfLinks) allPdfLinks.set(pdf.url, pdf);
          for (const fb of extractExternalFlipbookUrls(subPage.html, subPage.finalUrl)) {
            flipbookMap.set(fb.url, fb);
          }
          if (subParsed.diagnostics?.steps) {
            collectedSteps.push(...subParsed.diagnostics.steps);
          }

          if (isChoiceQrHtml(subPage.html)) {
            const choiceSub = await tryFetchChoiceQrMenu(subPage.finalUrl, subPage.html, collectedSteps, startedAt);
            if (choiceSub && choiceSub.totalItems > bestResult.totalItems) {
              bestResult = {
                ...choiceSub,
                sourceUrl: rawUrl,
                finalUrl: mainPage.finalUrl,
                menuPageUrl: subPage.finalUrl,
                discoveredMenuLinks: bestResult.discoveredMenuLinks,
              };
            }
          }

          if (
            subParsed.totalItems > bestResult.totalItems ||
            (subParsed.totalItems >= 3 && bestResult.confidence === 'none')
          ) {
            bestResult = {
              ...subParsed,
              sourceUrl: rawUrl,
              finalUrl: mainPage.finalUrl,
              menuPageUrl: subPage.finalUrl,
              discoveredMenuLinks: bestResult.discoveredMenuLinks,
            };
          }

          if (bestResult.confidence === 'high' && bestResult.totalItems >= 8) {
            break;
          }
        } catch (subErr) {
          collectedSteps.push({
            stage: 'Podstrona błąd',
            detail: `Nie udało się pobrać ${link.url}: ${subErr instanceof Error ? subErr.message : 'błąd'}`,
            status: 'warn',
            elapsedMs: Date.now() - startedAt,
          });
        }
      }

      bestResult.pdfLinks = Array.from(allPdfLinks.values()).slice(0, 6);
    }

    // If still no structured items, try any discovered Heyzine flipbook (extracts underlying PDF!)
    if (bestResult.totalItems < 6 && flipbookMap.size > 0) {
      const fbList = Array.from(flipbookMap.values());
      const firstFb = fbList[0];
      collectedSteps.push({
        stage: 'Wykryto Heyzine',
        detail: `Sprawdzam flipbook menu: ${firstFb.url}`,
        status: 'ok',
        elapsedMs: Date.now() - startedAt,
      });
      try {
        const hzPage = await safeFetchHtml(firstFb.url, { timeoutMs: 8000 });
        fetchedPages += 1;
        const pdfUrls = extractHeyzinePdfUrls(hzPage.html);
        if (pdfUrls.length > 0) {
          collectedSteps.push({
            stage: 'Heyzine PDF',
            detail: `Znaleziono oryginalny plik PDF: ${pdfUrls[0]}`,
            status: 'ok',
            elapsedMs: Date.now() - startedAt,
          });
          const pdfParsed = await fetchAndParsePdfMenu(
            pdfUrls[0],
            rawUrl,
            'Heyzine Flipbook → PDF'
          );
          collectedSteps.push({
            stage: 'Wynik PDF',
            detail: pdfParsed.note,
            status: pdfParsed.ok ? 'ok' : 'warn',
            elapsedMs: Date.now() - startedAt,
          });
          if (pdfParsed.result && pdfParsed.result.totalItems > bestResult.totalItems) {
            bestResult = {
              ...pdfParsed.result,
              sourceUrl: rawUrl,
              finalUrl: mainPage.finalUrl,
              menuPageUrl: firstFb.url,
              pdfLinks: [
                { label: 'Otwórz oryginalny PDF', url: pdfUrls[0] },
                ...fbList.slice(0, 2),
              ],
              discoveredMenuLinks: bestResult.discoveredMenuLinks,
            };
          } else {
            bestResult.pdfLinks = [
              { label: 'Otwórz oryginalny PDF', url: pdfUrls[0] },
              ...fbList.slice(0, 2),
              ...bestResult.pdfLinks,
            ].slice(0, 6);
          }
        }
      } catch (hzErr) {
        collectedSteps.push({
          stage: 'Heyzine błąd',
          detail: `Nie udało się pobrać flipbooka: ${hzErr instanceof Error ? hzErr.message : 'błąd'}`,
          status: 'warn',
          elapsedMs: Date.now() - startedAt,
        });
      }
    }

    // If still no items and we have a direct PDF menu link, try extracting its text layer
    if (bestResult.totalItems === 0 && bestResult.pdfLinks.length > 0) {
      const firstPdf = bestResult.pdfLinks.find((p) => /\.pdf(\?|$)/i.test(p.url));
      if (firstPdf) {
        collectedSteps.push({
          stage: 'Analiza PDF',
          detail: `Próbuję odczytać tekst z PDF: ${firstPdf.url}`,
          status: 'ok',
          elapsedMs: Date.now() - startedAt,
        });
        const pdfParsed = await fetchAndParsePdfMenu(firstPdf.url, rawUrl, 'PDF menu (tekst)');
        collectedSteps.push({
          stage: 'Wynik PDF',
          detail: pdfParsed.note,
          status: pdfParsed.ok ? 'ok' : 'warn',
          elapsedMs: Date.now() - startedAt,
        });
        if (pdfParsed.result) {
          bestResult = {
            ...pdfParsed.result,
            sourceUrl: rawUrl,
            finalUrl: mainPage.finalUrl,
            pdfLinks: bestResult.pdfLinks,
            discoveredMenuLinks: bestResult.discoveredMenuLinks,
          };
        } else {
          bestResult.strategy = 'pdf-only';
          bestResult.strategyLabel = STRATEGY_LABELS['pdf-only'];
          bestResult.confidence = 'medium';
          bestResult.warning = 'Menu jest udostępniane w pliku PDF. Otwórz link poniżej.';
        }
      }
    }

    return {
      ...bestResult,
      fetchedPages,
      parseTimeMs: Date.now() - startedAt,
      diagnostics: {
        failureCode: bestResult.diagnostics?.failureCode,
        httpStatus,
        contentType,
        htmlBytes,
        redirects,
        counts: bestResult.diagnostics?.counts,
        steps: collectedSteps,
      },
    };
  } catch (err) {
    if (err instanceof SafeFetchError) {
      // Automatic fallback: if root domain timed out / dropped TCP, try menu.<apex> / karta.<apex>
      if (
        (err.failureCode === 'timeout' || err.failureCode === 'network' || err.failureCode === 'dns') &&
        rawUrl
      ) {
        const subFallback = await tryMenuSubdomainFallback(rawUrl, [...collectedSteps, ...err.steps], startedAt);
        if (subFallback) {
          return subFallback;
        }
      }

      return {
        ok: false,
        sourceUrl: rawUrl,
        finalUrl: err.finalUrl || rawUrl,
        strategy: 'none',
        strategyLabel: STRATEGY_LABELS.none,
        confidence: 'none',
        totalItems: 0,
        sections: [],
        pdfLinks: [],
        rawLines: [],
        discoveredMenuLinks: [],
        error: err.message,
        fetchedPages,
        parseTimeMs: Date.now() - startedAt,
        diagnostics: {
          failureCode: err.failureCode,
          timeoutMs: err.timeoutMs,
          httpStatus: err.httpStatus,
          contentType: err.contentType,
          redirects: err.redirects,
          steps: [...collectedSteps, ...err.steps],
        },
      };
    }

    const message = err instanceof Error ? err.message : 'Nie udało się pobrać strony restauracji.';
    return {
      ok: false,
      sourceUrl: rawUrl,
      finalUrl: rawUrl,
      strategy: 'none',
      strategyLabel: STRATEGY_LABELS.none,
      confidence: 'none',
      totalItems: 0,
      sections: [],
      pdfLinks: [],
      rawLines: [],
      discoveredMenuLinks: [],
      error: message,
      fetchedPages,
      parseTimeMs: Date.now() - startedAt,
      diagnostics: {
        failureCode: 'network',
        redirects,
        steps: [
          ...collectedSteps,
          {
            stage: 'Nieoczekiwany błąd',
            detail: message,
            status: 'error',
            elapsedMs: Date.now() - startedAt,
          },
        ],
      },
    };
  }
}

// ---------- On-Demand Item Details Parser (for expandable dropdowns) ----------

function isNoiseComponentLine(text: string): boolean {
  if (!text || text.length < 2 || text.length > 130) return true;
  if (NOISE_PHRASES_REGEX.test(text)) return true;
  if (/^(zamów|udostępnij|kopiuj link|menu|powrót|zobacz|kup|dodaj|facebook|instagram|whatsapp|share)/i.test(text)) {
    return true;
  }
  return false;
}

export function parseItemDetailsFromHtml(
  html: string,
  pageUrl: string
): Omit<ParsedItemDetailsResult, 'parseTimeMs'> {
  const $ = cheerio.load(html);
  const components: string[] = [];
  const seen = new Set<string>();
  const addComponent = (raw: string) => {
    const normalized = raw.replace(
      /([a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ)])(\d{1,3}\s?(?:szt\.?|g|kg|ml|l|cm)\b)/g,
      '$1 — $2'
    );
    const cleaned = cleanText(normalized);
    if (isNoiseComponentLine(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    components.push(cleaned);
  };

  let description: string | undefined;

  // 1. Check JSON-LD description / recipeIngredient first
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html();
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      const visit = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          node.forEach(visit);
          return;
        }
        const obj = node as Record<string, unknown>;
        const t = String(obj['@type'] || '').toLowerCase();
        if (t.includes('menuitem') || t.includes('recipe') || t.includes('product')) {
          if (!description && typeof obj.description === 'string') {
            const d = cleanText(obj.description.replace(/<[^>]+>/g, ' '));
            if (d && d.length >= 6 && d.length <= 420 && !NOISE_PHRASES_REGEX.test(d)) {
              description = d;
            }
          }
          if (Array.isArray(obj.recipeIngredient)) {
            for (const ing of obj.recipeIngredient) {
              if (typeof ing === 'string') addComponent(ing);
            }
          }
        }
        if (obj['@graph']) visit(obj['@graph']);
      };
      visit(data);
    } catch {
      // ignore malformed JSON-LD
    }
  });

  // 2. Strip boilerplate before scanning main body
  $('script, style, noscript, svg, nav, footer, header, form').remove();
  const root = $('main, article, [role="main"]').first();
  const scope = root.length ? root : $('body');

  // 3. Look for a heading labeled "Skład" / "Składniki" / "W zestawie" / "Ingredients"
  scope.find('h1, h2, h3, h4, h5, p, strong, div').each((_, el) => {
    const node = $(el);
    if (node.children().length > 0) return;
    const txt = cleanText(node.text()).replace(/:$/, '');
    if (!/^(skład|składniki|w zestawie|zawartość|opis|ingredients|what'?s included|contents)$/i.test(txt)) {
      return;
    }

    // Grab following siblings (ul/ol/dl/div list rows)
    let container = node.next();
    if (!container.length) container = node.parent().next();
    if (!container.length) container = node.parent();

    const listItems = container.find('li').toArray();
    if (listItems.length > 0) {
      for (const li of listItems) {
        addComponent($(li).text());
      }
      return;
    }

    // Handle rows like <div><span>Futomaki łosoś pieczony</span><span>6 szt.</span></div>
    const rowChildren = container.children().toArray();
    if (rowChildren.length >= 1) {
      for (const row of rowChildren) {
        const sub = $(row).children().toArray().map((c) => cleanText($(c).text())).filter(Boolean);
        if (sub.length === 2 && sub[1].length <= 24) {
          addComponent(`${sub[0]} — ${sub[1]}`);
        } else {
          const rowText = cleanText($(row).text());
          if (rowText.length <= 120) addComponent(rowText);
        }
      }
    }

    // Handle sibling rows directly after the heading label
    let sib = node.next();
    for (let i = 0; i < 15 && sib.length; i++) {
      const sibTag = (sib.prop('tagName') || '').toString().toLowerCase();
      if (/^h[1-6]$/.test(sibTag)) break;
      const sibSub = sib.children().toArray().map((c) => cleanText($(c).text())).filter(Boolean);
      if (sibSub.length === 2 && sibSub[1].length <= 24) {
        addComponent(`${sibSub[0]} — ${sibSub[1]}`);
      } else {
        const t = cleanText(sib.text());
        if (t && !/^(zamów|udostępnij|kopiuj)/i.test(t) && t.length <= 120) {
          addComponent(t);
        }
      }
      sib = sib.next();
    }
  });

  // 4. Fallback: clean summary paragraphs or list items in main scope
  if (components.length === 0) {
    scope.find('ul li').each((_, li) => {
      if (components.length < 18) addComponent($(li).text());
    });
  }

  if (!description) {
    const metaDesc = cleanText($('meta[name="description"]').attr('content') || '');
    const bestPara = scope
      .find('p')
      .toArray()
      .map((p) => cleanText($(p).text()))
      .find((t) => t.length >= 12 && t.length <= 360 && !isNoiseComponentLine(t) && !PRICE_ONLY_REGEX.test(t));
    description = bestPara || (metaDesc && metaDesc.length >= 12 ? metaDesc : undefined);
  }

  const combinedText = `${description || ''} ${components.join(' ')}`;
  return {
    ok: true,
    url: pageUrl,
    description,
    components: components.slice(0, 24),
    tags: detectDietTags(combinedText),
  };
}

export async function fetchAndParseItemDetails(rawUrl: string): Promise<ParsedItemDetailsResult> {
  const startedAt = Date.now();
  try {
    const page = await safeFetchHtml(rawUrl);
    if (page.isPdf) {
      return {
        ok: true,
        url: page.finalUrl,
        description: 'Szczegóły tej pozycji znajdują się w pliku PDF.',
        components: [],
        tags: [],
        parseTimeMs: Date.now() - startedAt,
      };
    }
    const parsed = parseItemDetailsFromHtml(page.html, page.finalUrl);
    return {
      ...parsed,
      parseTimeMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      url: rawUrl,
      components: [],
      tags: [],
      error: err instanceof Error ? err.message : 'Nie udało się pobrać opisu pozycji.',
      parseTimeMs: Date.now() - startedAt,
    };
  }
}

// ---------- Subdomain & ChoiceQR Platform Helpers ----------

export function getApexDomain(hostname: string): string {
  const clean = hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join('.');
  // Common multi-part ccTLDs (Poland, UK, etc.)
  if (/^(com|net|org|edu|gov|info|co|waw|krakow|poznan|wroc|gda)\.(pl|uk|au|jp|br)$/i.test(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export function isChoiceQrHtml(html: string): boolean {
  return (
    /cdn-media\.choiceqr\.com|cdn-clients\.choiceqr\.com/i.test(html) ||
    (html.includes('__NEXT_DATA__') && html.includes('"areaSwitcher"') && html.includes('"place"'))
  );
}

function splitChoiceQrComponents(desc: string): { description?: string; components: string[] } {
  const lines = desc
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[*•·\-–—]\s*/, '').trim())
    .filter((l) => l.length >= 2 && l.length <= 160);
  if (lines.length >= 2) {
    const mod10 = lines.length % 10;
    const mod100 = lines.length % 100;
    const word = mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'pozycje' : 'pozycji';
    return {
      description: lines.length <= 3 ? lines.join(', ') : `${lines.length} ${word} w składzie`,
      components: lines,
    };
  }
  const single = cleanText(desc);
  return {
    description: single || undefined,
    components: [],
  };
}

function inferChoiceQrSectionTitle(name: string): string {
  const n = name.toLowerCase();
  if (/sylwestr|świąt|promocj|nowoś|special/i.test(n)) return 'Oferta specjalna';
  if (/zestaw|\bset\b|box|combo|dla dwojga/i.test(n)) return 'Zestawy';
  if (/futomak/i.test(n)) return 'Futomaki';
  if (/uramak|california|philadelphia/i.test(n)) return 'Uramaki';
  if (/hosomak/i.test(n)) return 'Hosomaki';
  if (/nigiri|sashimi|gunkan|tataki/i.test(n)) return 'Nigiri i Sashimi';
  if (/sushi burger|burger|sushi dog|bowl|poke|tatar/i.test(n)) return 'Burgery i specjały';
  if (/gyoza|spring roll|tempur|krewetk|kalmar|shimeji|przystawk|edamame|kimchi|wakame/i.test(n)) return 'Przystawki i ciepłe';
  if (/zup|ramen|udon|bulion|tom yum|miso/i.test(n)) return 'Zupy i dania ciepłe';
  if (/deser|lody|ciast|mochi|sernik|tiramisu/i.test(n)) return 'Desery';
  if (/napój|napoje|kombucha|woda|sok|cola|lemoniad|herbata|kawa|piwo|wino|matcha|fanta|sprite/i.test(n)) return 'Napoje';
  if (/sos|wasabi|imbir|pałeczk|dodatk|teriyaki|mayo|sojow/i.test(n)) return 'Sosy i dodatki';
  if (/pizza|margherita|calzone/i.test(n)) return 'Pizza';
  if (/makaron|pasta|spaghetti|tagliatelle|lasagne|risotto/i.test(n)) return 'Makarony i Risotto';
  return 'Pozostałe dania';
}

interface ChoiceQrRawCategory {
  _id?: string;
  active?: boolean;
  name?: string;
  i18n?: Record<string, { name?: string; description?: string }>;
}

interface ChoiceQrRawItem {
  _id?: string;
  active?: boolean;
  available?: boolean;
  price?: number;
  weight?: string;
  weightType?: string;
  category?: string;
  i18n?: Record<string, { name?: string; description?: string }>;
  name?: string;
  description?: string;
  menuLabels?: Array<{ name?: string; type?: string }>;
}

function formatNumericPrice(value: number, currency = 'PLN'): string {
  const numStr = Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace('.', ',');
  const code = currency.toUpperCase();
  if (code === 'PLN') return `${numStr} zł`;
  if (code === 'EUR') return `${numStr} €`;
  if (code === 'GBP') return `£${numStr}`;
  if (code === 'USD') return `$${numStr}`;
  return `${numStr} ${code}`;
}

export function parseChoiceQrMenuJson(
  payload: unknown,
  pageUrl: string,
  currencyHint = 'PLN'
): ParsedMenuResult | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as { categories?: ChoiceQrRawCategory[]; menu?: ChoiceQrRawItem[] };
  if (!Array.isArray(obj.menu) || obj.menu.length === 0) return null;

  const categoryMap = new Map<string, string>();
  if (Array.isArray(obj.categories)) {
    for (const cat of obj.categories) {
      if (!cat || !cat._id) continue;
      const label = cleanText(
        cat.i18n?.pl?.name || cat.i18n?.en?.name || cat.name || ''
      );
      if (label) categoryMap.set(cat._id, label);
    }
  }

  const sectionBuckets = new Map<string, MenuItem[]>();
  const seenItems = new Set<string>();
  let totalItems = 0;

  for (const raw of obj.menu) {
    if (!raw || raw.active === false) continue;
    const localized = raw.i18n?.pl || raw.i18n?.en || Object.values(raw.i18n || {})[0];
    const name = cleanText(localized?.name || raw.name || '');
    if (!name || name.length < 2) continue;

    const rawDesc = typeof localized?.description === 'string'
      ? localized.description
      : typeof raw.description === 'string'
        ? raw.description
        : '';
    const { description, components } = splitChoiceQrComponents(rawDesc);

    const priceMinor = typeof raw.price === 'number' && Number.isFinite(raw.price) ? raw.price : undefined;
    const priceMajor = priceMinor !== undefined && priceMinor > 0 ? priceMinor / 100 : undefined;
    const priceStr = priceMajor !== undefined ? formatNumericPrice(priceMajor, currencyHint) : undefined;

    const dedupeKey = `${name.toLowerCase()}|${priceStr || ''}`;
    if (seenItems.has(dedupeKey)) continue;
    seenItems.add(dedupeKey);

    const labelText = (raw.menuLabels || [])
      .map((l) => `${l?.name || ''} ${l?.type || ''}`)
      .join(' ');
    const tags = detectDietTags(`${name} ${rawDesc} ${labelText}`);

    const sectionTitle =
      (raw.category && categoryMap.get(raw.category)) || inferChoiceQrSectionTitle(name);

    const arr = sectionBuckets.get(sectionTitle) || [];
    arr.push({
      name,
      description,
      components: components.length > 0 ? components : undefined,
      price: priceStr,
      priceNumeric: priceMajor,
      currency: priceMajor !== undefined ? currencyHint : undefined,
      tags,
    });
    sectionBuckets.set(sectionTitle, arr);
    totalItems += 1;
  }

  if (totalItems === 0) return null;

  // Put sets & specials first, then popular food categories
  const PREFERRED_ORDER = [
    'Oferta specjalna',
    'Zestawy',
    'Futomaki',
    'Uramaki',
    'Hosomaki',
    'Nigiri i Sashimi',
    'Burgery i specjały',
    'Pizza',
    'Makarony i Risotto',
    'Przystawki i ciepłe',
    'Zupy i dania ciepłe',
    'Desery',
    'Napoje',
    'Sosy i dodatki',
    'Pozostałe dania',
  ];

  const sections: MenuSection[] = Array.from(sectionBuckets.entries())
    .sort(([a], [b]) => {
      const ia = PREFERRED_ORDER.indexOf(a);
      const ib = PREFERRED_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b, 'pl');
    })
    .map(([title, items]) => ({ title, items }));

  return {
    ok: true,
    sourceUrl: pageUrl,
    finalUrl: pageUrl,
    menuPageUrl: pageUrl,
    strategy: 'embedded-json',
    strategyLabel: 'ChoiceQR API (menu JSON)',
    confidence: 'high',
    currency: currencyHint,
    totalItems,
    sections,
    pdfLinks: [],
    rawLines: [],
    discoveredMenuLinks: [],
    fetchedPages: 0,
    parseTimeMs: 0,
  };
}

function extractCurrencyFromChoiceQrHtml(html: string): string {
  const match = html.match(/"currency"\s*:\s*"([A-Z]{3})"/);
  return match?.[1] || 'PLN';
}

async function tryFetchChoiceQrMenu(
  pageUrl: string,
  pageHtml: string,
  collectedSteps: ParserLogEntry[],
  startedAt: number
): Promise<ParsedMenuResult | null> {
  let apiUrl: string;
  try {
    const u = new URL(pageUrl);
    apiUrl = `${u.origin}/api/public/menu/full`;
  } catch {
    return null;
  }

  collectedSteps.push({
    stage: 'Wykryto ChoiceQR',
    detail: `Pobieram pełne menu JSON: ${apiUrl}`,
    status: 'ok',
    elapsedMs: Date.now() - startedAt,
  });

  try {
    const res = await safeFetchHtml(apiUrl, { allowJson: true, timeoutMs: 8000 });
    const payload = JSON.parse(res.html);
    const currencyHint = extractCurrencyFromChoiceQrHtml(pageHtml);
    const parsed = parseChoiceQrMenuJson(payload, pageUrl, currencyHint);
    if (parsed) {
      collectedSteps.push({
        stage: 'ChoiceQR API',
        detail: `Wyekstrahowano ${parsed.totalItems} pozycji w ${parsed.sections.length} kategoriach`,
        status: 'ok',
        elapsedMs: Date.now() - startedAt,
      });
      return parsed;
    }
    collectedSteps.push({
      stage: 'ChoiceQR API',
      detail: 'API odpowiedziało, ale lista pozycji menu jest pusta',
      status: 'warn',
      elapsedMs: Date.now() - startedAt,
    });
    return null;
  } catch (err) {
    collectedSteps.push({
      stage: 'ChoiceQR API',
      detail: `Nie udało się pobrać ${apiUrl}: ${err instanceof Error ? err.message : 'błąd'}`,
      status: 'warn',
      elapsedMs: Date.now() - startedAt,
    });
    return null;
  }
}

async function tryMenuSubdomainFallback(
  rawUrl: string,
  priorSteps: ParserLogEntry[],
  startedAt: number
): Promise<ParsedMenuResult | null> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  } catch {
    return null;
  }
  const apex = getApexDomain(parsedUrl.hostname);
  if (!apex || !apex.includes('.')) return null;

  const candidates = [`https://menu.${apex}/`, `https://karta.${apex}/`].filter((candidate) => {
    try {
      return new URL(candidate).hostname !== parsedUrl.hostname.toLowerCase();
    } catch {
      return false;
    }
  });

  for (const candidate of candidates) {
    const stepLog: ParserLogEntry = {
      stage: 'Fallback subdomeny',
      detail: `Główna domena nie odpowiedziała — sprawdzam ${candidate}`,
      status: 'ok',
      elapsedMs: Date.now() - startedAt,
    };
    priorSteps.push(stepLog);

    try {
      const subPage = await safeFetchHtml(candidate, { timeoutMs: 6000 });
      if (subPage.isPdf) {
        return {
          ok: true,
          sourceUrl: rawUrl,
          finalUrl: subPage.finalUrl,
          menuPageUrl: subPage.finalUrl,
          strategy: 'pdf-only',
          strategyLabel: STRATEGY_LABELS['pdf-only'],
          confidence: 'medium',
          totalItems: 0,
          sections: [],
          pdfLinks: [{ label: 'Otwórz menu PDF', url: subPage.finalUrl }],
          rawLines: [],
          discoveredMenuLinks: [],
          fetchedPages: 1,
          parseTimeMs: Date.now() - startedAt,
          diagnostics: {
            httpStatus: subPage.status,
            contentType: subPage.contentType,
            redirects: subPage.redirects,
            steps: [...priorSteps, ...subPage.steps],
          },
        };
      }

      const stepsCombined = [...priorSteps, ...subPage.steps];
      let result = parseMenuFromHtml(subPage.html, subPage.finalUrl);
      if (isChoiceQrHtml(subPage.html)) {
        const choiceRes = await tryFetchChoiceQrMenu(subPage.finalUrl, subPage.html, stepsCombined, startedAt);
        if (choiceRes && choiceRes.totalItems > result.totalItems) {
          result = choiceRes;
        }
      }

      if (result.totalItems > 0 || result.pdfLinks.length > 0) {
        return {
          ...result,
          ok: true,
          sourceUrl: rawUrl,
          finalUrl: subPage.finalUrl,
          menuPageUrl: subPage.finalUrl,
          fetchedPages: 1,
          parseTimeMs: Date.now() - startedAt,
          diagnostics: {
            httpStatus: subPage.status,
            contentType: subPage.contentType,
            htmlBytes: subPage.htmlBytes,
            redirects: subPage.redirects,
            counts: result.diagnostics?.counts,
            steps: stepsCombined,
          },
        };
      }
    } catch {
      priorSteps.push({
        stage: 'Fallback subdomeny',
        detail: `Subdomena ${candidate} nie odpowiedziała lub nie istnieje`,
        status: 'warn',
        elapsedMs: Date.now() - startedAt,
      });
    }
  }
  return null;
}
