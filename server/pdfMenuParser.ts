import { getDocumentProxy } from 'unpdf';
import type { MenuItem, MenuSection, ParsedMenuResult } from '../src/types/app';
import { safeFetchPdfBuffer } from './urlSafety';

const MAX_PDF_PAGES = 30;

const PDF_NOISE_REGEX =
  /(?:% VAT|karta menu obowiązuje|szczegółowa karta produktu|zdjęcia pozycji|opakowania wraz z opłatą|opakowaniach jednorazowych|oferta ważna w|z wyłączeniem|dotyczy statków|all rights reserved|polityka prywatności|facebook|instagram|www\.\S+|tel\.?:?\s*\d{2,3}|\b\d{2}-\d{3}\b|tempura\s*\+\s*\d+|zamiana na\s*\+)/i;

const PDF_SECTION_REGEX =
  /^(ZUPY|PRZEKĄSKI|PRZYSTAWKI|SAŁATKI|SAŁATY|DANIA GŁÓWNE|DANIA CIEPŁE|ZESTAWY(?:\s+[A-ZĄĆĘŁŃÓŚŹŻ]+)?|STATKI(?:\s+SUSHI)?|MOSTKI(?:\s+SUSHI)?|FUTOMAKI|URAMAKI|HOSOMAKI|NIGIRI|SASHIMI|GUNKAN|TATAKI|CALIFORNIA|OSHIZUSHI|KABURIMAKI|POKE\s*BOWL|BOWLE|RAMEN|UDON|MAKARONY|PASTA|RISOTTO|PIZZA|PIZZE|BURGERY|SUSHI\s*BURGERY|PIEROGI|NALEŚNIKI|STEK[IY]?|RYBY|OWOCE MORZA|DESERY|CIASTA|LODY|NAPOJE(?:\s+[A-ZĄĆĘŁŃÓŚŹŻ]+)?|KAWA|KAWY|HERBATA|HERBATY|KOKTAJLE|DRINKI|WINO|WINA|PIWO|PIWA|ALKOHOLE|DODATKI|SOSY|DLA DZIECI|ŚNIADANIA|LUNCH|WEGETARIAŃSKIE|WEGAŃSKIE|SPECIALS?)(?:\s+\d+\s*(?:g|ml|szt\.?|cm))?$/i;

// Matches either explicit currency ("28 zł", "34,50 PLN") OR bare decimal prices common in printed PDF menus ("28.00", "119,50")
const PDF_PRICE_REGEX =
  /(?<![\d.,])(\d{1,3}(?:[.,]\d{2})(?:\s?\/\s?\d{1,3}(?:[.,]\d{2}))?(?:\s?(?:zł|PLN|EUR|€))?|\d{1,3}(?:\s?\/\s?\d{1,3})?\s?(?:zł|PLN|EUR|€))(?![\d])/i;

function normalizeWhitespace(s: string): string {
  return s.replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatPdfPrice(rawPrice: string): { display: string; numeric?: number; currency: string } {
  const cleaned = normalizeWhitespace(rawPrice);
  const currency = /EUR|€/i.test(cleaned) ? 'EUR' : 'PLN';
  const numOnly = cleaned.replace(/[^\d.,]/g, '').replace(',', '.');
  const parsed = Number.parseFloat(numOnly);
  const isDual = cleaned.includes('/');
  if (isDual) {
    const cleanDual = cleaned.replace(/\s*(zł|PLN|EUR|€)\s*$/i, '').replace(/\./g, ',').trim();
    return {
      display: `${cleanDual} ${currency === 'EUR' ? '€' : 'zł'}`,
      numeric: Number.isFinite(parsed) ? parsed : undefined,
      currency,
    };
  }
  if (Number.isFinite(parsed)) {
    const formatted = Number.isInteger(parsed)
      ? String(parsed)
      : parsed.toFixed(2).replace('.', ',');
    return {
      display: `${formatted} ${currency === 'EUR' ? '€' : 'zł'}`,
      numeric: parsed,
      currency,
    };
  }
  return { display: cleaned, currency };
}

function detectDietTagsSimple(text: string): Array<'veg' | 'vegan' | 'spicy' | 'gf'> {
  const t = text.toLowerCase();
  const tags: Array<'veg' | 'vegan' | 'spicy' | 'gf'> = [];
  if (/\b(vegan|wegańsk|wegegańsk)\b/.test(t)) tags.push('vegan');
  else if (/\b(wege|vege|vegetarian|wegetariańsk)\b/.test(t)) tags.push('veg');
  if (/\b(ostr[yeia]|pikantn|spicy|chili|chilli|jalapeno|kimchi|sriracha)\b/.test(t)) tags.push('spicy');
  if (/\b(bezgluten|gluten[\s-]?free|\bgf\b)\b/.test(t)) tags.push('gf');
  return tags;
}

export function extractHeyzinePdfUrls(html: string): string[] {
  const unescaped = html.replace(/\\\//g, '/');
  const urls = new Set<string>();
  const matches = unescaped.match(/https?:\/\/cdnm?\.heyzine\.com\/(?:files\/uploaded|flip-book\/pdf)\/[^\s"'<>\\]+\.pdf/gi) || [];
  for (const m of matches) {
    if (/-thumb\./i.test(m)) continue;
    urls.add(m);
  }
  // Prefer direct uploaded/v3 original file over print/pdf endpoint
  return Array.from(urls).sort((a, b) => {
    const aOrig = a.includes('/files/uploaded/') ? 0 : 1;
    const bOrig = b.includes('/files/uploaded/') ? 0 : 1;
    return aOrig - bOrig;
  });
}

export function isHeyzineUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)heyzine\.com$/i.test(u.hostname) && /\/flip-book\//i.test(u.pathname);
  } catch {
    return false;
  }
}

export function extractExternalFlipbookUrls(html: string, baseUrl: string): Array<{ label: string; url: string }> {
  const out: Array<{ label: string; url: string }> = [];
  const seen = new Set<string>();
  const regex = /https?:\/\/(?:www\.)?heyzine\.com\/flip-book\/[a-zA-Z0-9_-]+\.html/gi;
  const matches = html.match(regex) || [];
  for (const raw of matches) {
    const normalized = raw.split('#')[0];
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push({
      label: out.length === 0 ? 'Flipbook menu (Heyzine)' : `Flipbook menu ${out.length + 1} (Heyzine)`,
      url: normalized,
    });
  }
  // Also preserve baseUrl unused warning
  void baseUrl;
  return out;
}

/**
 * Extracts visually ordered text lines per page from a PDF byte buffer
 * using pdfjs text coordinates so multi-column menus stay coherent.
 */
export async function extractPdfLines(buffer: Uint8Array): Promise<{ totalPages: number; lines: string[] }> {
  const pdf = await getDocumentProxy(buffer);
  const totalPages = pdf.numPages;
  const pagesToRead = Math.min(totalPages, MAX_PDF_PAGES);
  const allLines: string[] = [];

  for (let p = 1; p <= pagesToRead; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();

    interface TextFrag {
      str: string;
      x: number;
      y: number;
      w: number;
    }

    const frags: TextFrag[] = [];
    for (const item of content.items as Array<{ str?: string; transform?: number[]; width?: number }>) {
      if (!item || typeof item.str !== 'string') continue;
      const txt = item.str;
      if (!txt.trim()) continue;
      const tr = item.transform || [1, 0, 0, 1, 0, 0];
      frags.push({
        str: txt,
        x: Math.round(tr[4] || 0),
        y: Math.round(tr[5] || 0),
        w: Math.round(item.width || 0),
      });
    }

    if (frags.length === 0) continue;

    // Helper: reconstruct visual lines for a subset of text fragments
    const buildRows = (subset: TextFrag[]): string[] => {
      const sorted = [...subset].sort((a, b) => b.y - a.y || a.x - b.x);
      const rows: Array<{ y: number; items: TextFrag[] }> = [];
      for (const f of sorted) {
        let row = rows.find((r) => Math.abs(r.y - f.y) <= 4);
        if (!row) {
          row = { y: f.y, items: [] };
          rows.push(row);
        }
        row.items.push(f);
      }
      rows.sort((a, b) => b.y - a.y);
      const out: string[] = [];
      for (const row of rows) {
        row.items.sort((a, b) => a.x - b.x);
        let line = '';
        let prevEndX = -9999;
        for (const frag of row.items) {
          if (prevEndX !== -9999) {
            const gap = frag.x - prevEndX;
            if (gap > 2 && !line.endsWith(' ') && !frag.str.startsWith(' ')) {
              line += ' ';
            }
          }
          line += frag.str;
          prevEndX = frag.x + frag.w;
        }
        const cleaned = normalizeWhitespace(line);
        if (cleaned) out.push(cleaned);
      }
      return out;
    };

    // Detect two-column layout: if multiple Y-rows have two text blocks separated by a large gap
    // around the horizontal center of the page, emit left column top-to-bottom, then right column.
    const viewport = page.getViewport({ scale: 1 });
    const midX = viewport.width / 2;
    const leftFrags = frags.filter((f) => f.x < midX - 10);
    const rightFrags = frags.filter((f) => f.x >= midX - 10);
    const fullRows = buildRows(frags);
    const multiPriceRows = fullRows.filter(
      (r) => (r.match(/\d{1,3}[.,]\d{2}\b/g) || []).length >= 2
    ).length;

    if (
      multiPriceRows >= 2 &&
      leftFrags.length >= 8 &&
      rightFrags.length >= 8
    ) {
      allLines.push(...buildRows(leftFrags));
      allLines.push(...buildRows(rightFrags));
    } else {
      allLines.push(...fullRows);
    }
  }

  return { totalPages, lines: allLines };
}

/**
 * Splits a wide multi-column PDF row containing multiple dishes/prices
 * (or extracts dish name + price from a single row).
 */
export function parsePdfMenuLines(
  lines: string[],
  sourceUrl: string,
  pdfUrl: string,
  totalPages: number,
  strategyLabel = 'PDF menu (tekst)'
): ParsedMenuResult | null {
  const sectionsMap = new Map<string, MenuItem[]>();
  const rawPriceLines: string[] = [];
  let currentSection = 'Menu';
  let lastItem: MenuItem | null = null;
  let totalItems = 0;

  const isBareNumber = (s: string) => /^\d{1,3}$/.test(s);

  for (const rawLine of lines) {
    const line = normalizeWhitespace(rawLine);
    if (!line || line.length < 2) continue;
    if (isBareNumber(line)) continue; // page / photo index numbers
    if (PDF_NOISE_REGEX.test(line)) {
      lastItem = null;
      continue;
    }

    // Remove stray leading/trailing photo badge numbers like "25 KOKU 2" or "KOKU 2 ... 32"
    const cleanLine = line.replace(/^\d{1,3}\s+(?=[A-ZĄĆĘŁŃÓŚŹŻ]{2,})/, '').trim();
    if (!cleanLine || isBareNumber(cleanLine)) continue;

    // Section heading detection (short, no price)
    const noPrice = !PDF_PRICE_REGEX.test(cleanLine);
    if (noPrice && cleanLine.length <= 42) {
      if (PDF_SECTION_REGEX.test(cleanLine)) {
        const pretty = cleanLine
          .replace(/\s+\d+\s*(?:g|ml|szt\.?|cm)$/i, '')
          .toLowerCase()
          .replace(/^\p{L}/u, (c) => c.toUpperCase());
        currentSection = pretty;
        lastItem = null;
        continue;
      }
      // Only treat strictly known menu section headings as sections (avoid false ALL-CAPS phrases)
      if (/^[A-ZĄĆĘŁŃÓŚŹŻ]{3,}(?:\s+[A-ZĄĆĘŁŃÓŚŹŻ]{3,})?$/.test(cleanLine) && PDF_SECTION_REGEX.test(cleanLine)) {
        currentSection = cleanLine
          .toLowerCase()
          .replace(/^\p{L}/u, (c) => c.toUpperCase());
        lastItem = null;
        continue;
      }
    }

    // Dish + price line detection
    const priceMatch = cleanLine.match(PDF_PRICE_REGEX);
    if (priceMatch && priceMatch.index !== undefined) {
      const priceRaw = priceMatch[1];
      const before = normalizeWhitespace(cleanLine.slice(0, priceMatch.index)).replace(/[-–—:.·\s]+$/, '').trim();
      const after = normalizeWhitespace(cleanLine.slice(priceMatch.index + priceRaw.length));

      // Skip suspicious rows (too short name, dates like "17.09.2026", pure percentages, etc.)
      if (/\d{2}\.\d{2}\.\d{4}/.test(cleanLine)) continue;
      if (before.length >= 2 && before.length <= 105 && !/^[\d\s.,/+-]+$/.test(before)) {
        const { display, numeric, currency } = formatPdfPrice(priceRaw);
        const item: MenuItem = {
          name: before,
          description: after && after.length >= 4 && after.length <= 180 ? after : undefined,
          price: display,
          priceNumeric: numeric,
          currency,
          tags: detectDietTagsSimple(`${before} ${after}`),
        };
        const arr = sectionsMap.get(currentSection) || [];
        arr.push(item);
        sectionsMap.set(currentSection, arr);
        lastItem = item;
        totalItems += 1;
        rawPriceLines.push(cleanLine);
        continue;
      }
    }

    // Continuation line: attach lowercase/ingredient description lines to previous dish
    if (
      lastItem &&
      cleanLine.length >= 4 &&
      cleanLine.length <= 180 &&
      !PDF_PRICE_REGEX.test(cleanLine) &&
      !/^[A-ZĄĆĘŁŃÓŚŹŻ]{3,}\s/.test(cleanLine) &&
      (!lastItem.description || lastItem.description.length < 220)
    ) {
      lastItem.description = lastItem.description
        ? `${lastItem.description} ${cleanLine}`
        : cleanLine;
      lastItem.tags = detectDietTagsSimple(`${lastItem.name} ${lastItem.description}`);
      // Split comma-separated sushi roll/ingredient descriptions when item looks like a set
      if (/\b(koku|zestaw|set|statek|mostek)\b/i.test(lastItem.name) && lastItem.description.includes(',')) {
        const parts = lastItem.description
          .split(',')
          .map((p) => normalizeWhitespace(p))
          .filter((p) => p.length >= 3 && p.length <= 120);
        if (parts.length >= 2) {
          lastItem.components = parts;
        }
      }
    }
  }

  if (totalItems === 0) return null;

  const sections: MenuSection[] = Array.from(sectionsMap.entries())
    .map(([title, items]) => ({ title, items }))
    .filter((s) => s.items.length > 0);

  return {
    ok: true,
    sourceUrl,
    finalUrl: pdfUrl,
    menuPageUrl: pdfUrl,
    strategy: 'regex-lines',
    strategyLabel: `${strategyLabel} (${totalPages} str.)`,
    confidence: totalItems >= 12 ? 'high' : totalItems >= 5 ? 'medium' : 'low',
    currency: 'PLN',
    totalItems,
    sections,
    pdfLinks: [{ label: 'Otwórz oryginalny PDF', url: pdfUrl }],
    rawLines: rawPriceLines.slice(0, 60),
    discoveredMenuLinks: [],
    fetchedPages: 1,
    parseTimeMs: 0,
  };
}

export async function fetchAndParsePdfMenu(
  pdfUrl: string,
  sourceUrl: string,
  strategyLabel = 'PDF menu (tekst)'
): Promise<{ result: ParsedMenuResult | null; note: string; ok: boolean }> {
  try {
    const buffer = await safeFetchPdfBuffer(pdfUrl, 10_000_000);
    const pdfByteLength = buffer.byteLength;
    const { totalPages, lines } = await extractPdfLines(buffer);
    if (lines.length === 0) {
      return {
        result: null,
        ok: false,
        note: `Plik PDF (${totalPages} str.) nie zawiera warstwy tekstowej (prawdopodobnie same skany/obrazki).`,
      };
    }
    const parsed = parsePdfMenuLines(lines, sourceUrl, pdfUrl, totalPages, strategyLabel);
    if (!parsed) {
      return {
        result: null,
        ok: false,
        note: `Odczytano ${lines.length} linii z PDF (${totalPages} str.), ale nie rozpoznano pozycji z cenami.`,
      };
    }
    return {
      result: parsed,
      ok: true,
      note: `Wyekstrahowano ${parsed.totalItems} pozycji w ${parsed.sections.length} kategoriach z PDF (${totalPages} str., ${(pdfByteLength / 1024 / 1024).toFixed(1)} MB).`,
    };
  } catch (err) {
    return {
      result: null,
      ok: false,
      note: `Nie udało się odczytać PDF (${pdfUrl}): ${err instanceof Error ? err.message : 'błąd'}`,
    };
  }
}
