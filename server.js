// server.ts
import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

// server/menuParser.ts
import * as cheerio from "cheerio";

// server/urlSafety.ts
import dns from "node:dns/promises";
import net from "node:net";
var SafeFetchError = class extends Error {
  constructor(params) {
    super(params.message);
    this.name = "SafeFetchError";
    this.failureCode = params.failureCode;
    this.finalUrl = params.finalUrl;
    this.httpStatus = params.httpStatus;
    this.contentType = params.contentType;
    this.redirects = params.redirects || [];
    this.timeoutMs = params.timeoutMs;
    this.steps = params.steps || [];
  }
};
var MAX_REDIRECTS = 4;
var MAX_BODY_BYTES = 25e5;
var FETCH_TIMEOUT_MS = 12e3;
var BLOCKED_HOSTNAMES = /* @__PURE__ */ new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog"
]);
function normalizeInputUrl(raw) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
      return null;
    }
    candidate = `https://${candidate}`;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    return null;
  }
  const hostLower = parsed.hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(hostLower) || hostLower.endsWith(".localhost") || hostLower.endsWith(".local") || hostLower.endsWith(".internal")) {
    return null;
  }
  parsed.hash = "";
  return parsed;
}
function isPrivateOrReservedIp(ip) {
  const cleanIp = ip.replace(/^\[|\]$/g, "");
  const version = net.isIP(cleanIp);
  if (version === 4) {
    const parts = cleanIp.split(".").map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && parts[2] === 2) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const lower = cleanIp.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    const v4Mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Mapped) {
      return isPrivateOrReservedIp(v4Mapped[1]);
    }
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) {
      return true;
    }
    if (lower.startsWith("ff")) return true;
    return false;
  }
  return true;
}
async function assertSafePublicUrl(url) {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTNAMES.has(hostname.toLowerCase())) {
    throw new Error("Dost\u0119p do lokalnego lub zastrze\u017Conego adresu jest zablokowany.");
  }
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error("Dost\u0119p do prywatnego adresu IP jest zablokowany.");
    }
    return [hostname];
  }
  let records;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error(`Nie uda\u0142o si\u0119 rozpozna\u0107 domeny: ${hostname}`);
  }
  if (!records.length) {
    throw new Error(`Brak rekord\xF3w DNS dla domeny: ${hostname}`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error("Docelowy adres wskazuje na sie\u0107 prywatn\u0105 lub lokaln\u0105.");
    }
  }
  return records.map((r) => r.address);
}
function probeTcpConnect(host, port, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: timeoutMs });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.once("connect", () => finish("open"));
    socket.once("timeout", () => finish("timeout"));
    socket.once("error", () => finish("error"));
  });
}
function detectCharset(contentType, bytes) {
  const headerMatch = contentType.match(/charset=([\w-]+)/i);
  if (headerMatch?.[1]) {
    return headerMatch[1].toLowerCase();
  }
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 2048));
  const metaMatch = head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || head.match(/charset=([\w-]+)/i);
  if (metaMatch?.[1]) {
    return metaMatch[1].toLowerCase();
  }
  return "utf-8";
}
function decodeHtmlBytes(bytes, contentType) {
  const charset = detectCharset(contentType, bytes);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}
async function readBodyWithLimit(response, limitBytes) {
  const contentLength = Number(response.headers.get("content-length") || "0");
  if (contentLength > limitBytes) {
    throw new Error("Strona jest zbyt du\u017Ca do przetworzenia (limit 2,5 MB).");
  }
  if (!response.body) {
    return new Uint8Array(0);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > limitBytes) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
async function safeFetchHtml(rawUrl, options) {
  const effectiveTimeoutMs = options?.timeoutMs ?? FETCH_TIMEOUT_MS;
  const startedAt = Date.now();
  const steps = [];
  const redirects = [];
  const elapsed = () => Date.now() - startedAt;
  let currentUrl = normalizeInputUrl(rawUrl);
  if (!currentUrl) {
    steps.push({
      stage: "Walidacja URL",
      detail: `Nieprawid\u0142owy lub niedozwolony adres: ${rawUrl}`,
      status: "error",
      elapsedMs: elapsed()
    });
    throw new SafeFetchError({
      message: "Nieprawid\u0142owy adres URL. Podaj poprawny adres http:// lub https://.",
      failureCode: "ssrf_blocked",
      finalUrl: rawUrl,
      redirects,
      steps
    });
  }
  steps.push({
    stage: "Walidacja URL",
    detail: `Adres zaakceptowany: ${currentUrl.toString()}`,
    status: "ok",
    elapsedMs: elapsed()
  });
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let resolvedIps = [];
    try {
      resolvedIps = await assertSafePublicUrl(currentUrl);
      const ipSummary = resolvedIps.length > 0 ? ` \u2192 ${resolvedIps.slice(0, 3).join(", ")}` : "";
      steps.push({
        stage: "Weryfikacja DNS",
        detail: `Domena ${currentUrl.hostname}${ipSummary} (publiczny, krok ${hop + 1})`,
        status: "ok",
        elapsedMs: elapsed()
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "B\u0142\u0105d weryfikacji DNS.";
      const isSsrf = /lokaln|prywatn|zastrzeżon/i.test(msg);
      steps.push({
        stage: "Weryfikacja DNS",
        detail: msg,
        status: "error",
        elapsedMs: elapsed()
      });
      throw new SafeFetchError({
        message: msg,
        failureCode: isSsrf ? "ssrf_blocked" : "dns",
        finalUrl: currentUrl.toString(),
        redirects,
        steps
      });
    }
    let response;
    try {
      response = await fetch(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(effectiveTimeoutMs),
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept: options?.allowJson ? "application/json, text/plain, */*" : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7",
          "Cache-Control": "no-cache"
        }
      });
    } catch (err) {
      const errObj = err;
      const isTimeout = errObj?.name === "TimeoutError" || errObj?.name === "AbortError" || /timed?\s?out|aborted/i.test(errObj?.message || "");
      let detail;
      let userMessage;
      if (isTimeout) {
        const port = currentUrl.port ? Number(currentUrl.port) : currentUrl.protocol === "https:" ? 443 : 80;
        const targetIp = resolvedIps[0] || currentUrl.hostname;
        const tcpState = await probeTcpConnect(targetIp, port, 2500);
        steps.push({
          stage: "Diagnostyka TCP",
          detail: tcpState === "timeout" ? `Port ${targetIp}:${port} nie odpowiada na TCP (pakiety odrzucane przez firewall / blokada IP chmury lub geo-blokada).` : tcpState === "open" ? `Po\u0142\u0105czenie TCP ${targetIp}:${port} otwarte, ale brak odpowiedzi HTTP.` : `Nie uda\u0142o si\u0119 nawi\u0105za\u0107 po\u0142\u0105czenia TCP z ${targetIp}:${port}.`,
          status: tcpState === "open" ? "warn" : "error",
          elapsedMs: elapsed()
        });
        if (tcpState === "timeout") {
          detail = `Timeout TCP na ${targetIp}:${port} po ${effectiveTimeoutMs} ms (prawdopodobna blokada IP chmury / geo-blokada lub firewall hostingu).`;
          userMessage = "Serwer nie przyjmuje po\u0142\u0105czenia z naszego serwera chmurowego (cz\u0119sta blokada geograficzna lub firewall hostingu dla zagranicznych IP). Strona prawdopodobnie dzia\u0142a normalnie w Twojej przegl\u0105darce \u2014 mo\u017Cesz j\u0105 otworzy\u0107 lub wklei\u0107 jej kod HTML poni\u017Cej.";
        } else if (tcpState === "open") {
          detail = `Po\u0142\u0105czenie TCP dzia\u0142a, ale serwer nie zwr\xF3ci\u0142 odpowiedzi HTTP w ci\u0105gu ${effectiveTimeoutMs} ms.`;
          userMessage = `Serwer przyj\u0105\u0142 po\u0142\u0105czenie, ale nie zwr\xF3ci\u0142 odpowiedzi HTTP w ci\u0105gu ${Math.round(effectiveTimeoutMs / 1e3)} s (wolny hosting lub ochrona antybotowa).`;
        } else {
          detail = `Serwer nie odpowiedzia\u0142 w ci\u0105gu ${effectiveTimeoutMs} ms (timeout na ${currentUrl.toString()}).`;
          userMessage = `Przekroczono limit czasu (${Math.round(effectiveTimeoutMs / 1e3)} s) podczas oczekiwania na odpowied\u017A serwera.`;
        }
      } else {
        detail = `B\u0142\u0105d po\u0142\u0105czenia z ${currentUrl.hostname}: ${errObj?.message || "network error"}${errObj?.cause?.code ? ` (${errObj.cause.code})` : ""}`;
        userMessage = detail;
      }
      steps.push({
        stage: "Pobieranie HTTP",
        detail,
        status: "error",
        elapsedMs: elapsed()
      });
      throw new SafeFetchError({
        message: userMessage,
        failureCode: isTimeout ? "timeout" : "network",
        finalUrl: currentUrl.toString(),
        redirects,
        timeoutMs: isTimeout ? effectiveTimeoutMs : void 0,
        steps
      });
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        steps.push({
          stage: "Przekierowanie",
          detail: `HTTP ${response.status} bez nag\u0142\xF3wka Location`,
          status: "error",
          elapsedMs: elapsed()
        });
        throw new SafeFetchError({
          message: "Strona zwr\xF3ci\u0142a nieprawid\u0142owe przekierowanie.",
          failureCode: "http_error",
          finalUrl: currentUrl.toString(),
          httpStatus: response.status,
          redirects,
          steps
        });
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new SafeFetchError({
          message: "Nieprawid\u0142owy adres przekierowania.",
          failureCode: "http_error",
          finalUrl: currentUrl.toString(),
          httpStatus: response.status,
          redirects,
          steps
        });
      }
      if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
        throw new SafeFetchError({
          message: "Zablokowano przekierowanie na niedozwolony protok\xF3\u0142.",
          failureCode: "ssrf_blocked",
          finalUrl: currentUrl.toString(),
          httpStatus: response.status,
          redirects,
          steps
        });
      }
      redirects.push(`${response.status} -> ${nextUrl.toString()}`);
      steps.push({
        stage: "Przekierowanie",
        detail: `HTTP ${response.status} \u2192 ${nextUrl.toString()}`,
        status: "ok",
        elapsedMs: elapsed()
      });
      currentUrl = nextUrl;
      continue;
    }
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const isPdf = contentType.includes("application/pdf") || currentUrl.pathname.toLowerCase().endsWith(".pdf");
    steps.push({
      stage: "Odpowied\u017A HTTP",
      detail: `HTTP ${response.status} \xB7 Content-Type: ${contentType.split(";")[0] || "brak"}`,
      status: response.ok ? "ok" : "error",
      elapsedMs: elapsed()
    });
    if (!response.ok) {
      const isBotBlock = response.status === 403 || response.status === 429 || response.status === 503;
      const msg = isBotBlock ? `Strona zablokowa\u0142a automatyczne pobranie (HTTP ${response.status} \u2014 prawdopodobnie Cloudflare lub zabezpieczenie przed botami).` : `Strona odpowiedzia\u0142a b\u0142\u0119dem HTTP ${response.status}.`;
      throw new SafeFetchError({
        message: msg,
        failureCode: isBotBlock ? "blocked_bot" : "http_error",
        finalUrl: currentUrl.toString(),
        httpStatus: response.status,
        contentType,
        redirects,
        steps
      });
    }
    if (isPdf) {
      return {
        finalUrl: currentUrl.toString(),
        status: response.status,
        contentType,
        isPdf: true,
        html: "",
        htmlBytes: 0,
        redirects,
        steps
      };
    }
    if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml") && !contentType.includes("text/plain") && !(options?.allowJson && contentType.includes("application/json"))) {
      throw new SafeFetchError({
        message: `Nieobs\u0142ugiwany format odpowiedzi: ${contentType.split(";")[0]}`,
        failureCode: "unsupported_content",
        finalUrl: currentUrl.toString(),
        httpStatus: response.status,
        contentType,
        redirects,
        steps
      });
    }
    let bytes;
    try {
      bytes = await readBodyWithLimit(response, MAX_BODY_BYTES);
    } catch (err) {
      const errObj = err;
      const isTimeout = errObj?.name === "TimeoutError" || errObj?.name === "AbortError";
      steps.push({
        stage: "Odczyt tre\u015Bci",
        detail: isTimeout ? `Timeout podczas pobierania tre\u015Bci strony (${FETCH_TIMEOUT_MS} ms).` : errObj?.message || "B\u0142\u0105d odczytu cia\u0142a odpowiedzi.",
        status: "error",
        elapsedMs: elapsed()
      });
      throw new SafeFetchError({
        message: isTimeout ? `Przekroczono limit czasu (${Math.round(FETCH_TIMEOUT_MS / 1e3)} s) podczas pobierania tre\u015Bci strony.` : errObj?.message || "B\u0142\u0105d odczytu tre\u015Bci strony.",
        failureCode: isTimeout ? "timeout" : "network",
        finalUrl: currentUrl.toString(),
        httpStatus: response.status,
        contentType,
        redirects,
        timeoutMs: isTimeout ? FETCH_TIMEOUT_MS : void 0,
        steps
      });
    }
    const html = decodeHtmlBytes(bytes, contentType);
    steps.push({
      stage: "Pobrano HTML",
      detail: `${(bytes.byteLength / 1024).toFixed(1)} KB (${html.length} znak\xF3w)`,
      status: "ok",
      elapsedMs: elapsed()
    });
    return {
      finalUrl: currentUrl.toString(),
      status: response.status,
      contentType,
      isPdf: false,
      html,
      htmlBytes: bytes.byteLength,
      redirects,
      steps
    };
  }
  steps.push({
    stage: "Przekierowanie",
    detail: `Przekroczono limit ${MAX_REDIRECTS} przekierowa\u0144`,
    status: "error",
    elapsedMs: elapsed()
  });
  throw new SafeFetchError({
    message: "Zbyt wiele przekierowa\u0144 podczas otwierania strony.",
    failureCode: "http_error",
    finalUrl: currentUrl.toString(),
    redirects,
    steps
  });
}
async function safeFetchPdfBuffer(rawUrl, maxBytes = 1e7, timeoutMs = 15e3) {
  let currentUrl = normalizeInputUrl(rawUrl);
  if (!currentUrl) {
    throw new Error("Nieprawid\u0142owy adres pliku PDF.");
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafePublicUrl(currentUrl);
    const response = await fetch(currentUrl.toString(), {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/pdf,*/*;q=0.8"
      }
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error("PDF zwr\xF3ci\u0142 przekierowanie bez nag\u0142\xF3wka Location.");
      const nextUrl = new URL(location, currentUrl);
      if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
        throw new Error("Zablokowano przekierowanie na niedozwolony protok\xF3\u0142.");
      }
      currentUrl = nextUrl;
      continue;
    }
    if (!response.ok) {
      throw new Error(`Serwer PDF odpowiedzia\u0142 b\u0142\u0119dem HTTP ${response.status}.`);
    }
    const contentLength = Number(response.headers.get("content-length") || "0");
    if (contentLength > maxBytes) {
      throw new Error(`Plik PDF jest zbyt du\u017Cy (${(contentLength / 1024 / 1024).toFixed(1)} MB, limit ${(maxBytes / 1024 / 1024).toFixed(0)} MB).`);
    }
    return await readBodyWithLimit(response, maxBytes);
  }
  throw new Error("Zbyt wiele przekierowa\u0144 podczas pobierania PDF.");
}

// server/pdfMenuParser.ts
import { getDocumentProxy } from "unpdf";
var MAX_PDF_PAGES = 30;
var PDF_NOISE_REGEX = /(?:% VAT|karta menu obowiązuje|szczegółowa karta produktu|zdjęcia pozycji|opakowania wraz z opłatą|opakowaniach jednorazowych|oferta ważna w|z wyłączeniem|dotyczy statków|all rights reserved|polityka prywatności|facebook|instagram|www\.\S+|tel\.?:?\s*\d{2,3}|\b\d{2}-\d{3}\b|tempura\s*\+\s*\d+|zamiana na\s*\+)/i;
var PDF_SECTION_REGEX = /^(ZUPY|PRZEKĄSKI|PRZYSTAWKI|SAŁATKI|SAŁATY|DANIA GŁÓWNE|DANIA CIEPŁE|ZESTAWY(?:\s+[A-ZĄĆĘŁŃÓŚŹŻ]+)?|STATKI(?:\s+SUSHI)?|MOSTKI(?:\s+SUSHI)?|FUTOMAKI|URAMAKI|HOSOMAKI|NIGIRI|SASHIMI|GUNKAN|TATAKI|CALIFORNIA|OSHIZUSHI|KABURIMAKI|POKE\s*BOWL|BOWLE|RAMEN|UDON|MAKARONY|PASTA|RISOTTO|PIZZA|PIZZE|BURGERY|SUSHI\s*BURGERY|PIEROGI|NALEŚNIKI|STEK[IY]?|RYBY|OWOCE MORZA|DESERY|CIASTA|LODY|NAPOJE(?:\s+[A-ZĄĆĘŁŃÓŚŹŻ]+)?|KAWA|KAWY|HERBATA|HERBATY|KOKTAJLE|DRINKI|WINO|WINA|PIWO|PIWA|ALKOHOLE|DODATKI|SOSY|DLA DZIECI|ŚNIADANIA|LUNCH|WEGETARIAŃSKIE|WEGAŃSKIE|SPECIALS?)(?:\s+\d+\s*(?:g|ml|szt\.?|cm))?$/i;
var PDF_PRICE_REGEX = /(?<![\d.,])(\d{1,3}(?:[.,]\d{2})(?:\s?\/\s?\d{1,3}(?:[.,]\d{2}))?(?:\s?(?:zł|PLN|EUR|€))?|\d{1,3}(?:\s?\/\s?\d{1,3})?\s?(?:zł|PLN|EUR|€))(?![\d])/i;
function normalizeWhitespace(s) {
  return s.replace(/\u00A0/g, " ").replace(/\s+/g, " ").trim();
}
function formatPdfPrice(rawPrice) {
  const cleaned = normalizeWhitespace(rawPrice);
  const currency = /EUR|€/i.test(cleaned) ? "EUR" : "PLN";
  const numOnly = cleaned.replace(/[^\d.,]/g, "").replace(",", ".");
  const parsed = Number.parseFloat(numOnly);
  const isDual = cleaned.includes("/");
  if (isDual) {
    const cleanDual = cleaned.replace(/\s*(zł|PLN|EUR|€)\s*$/i, "").replace(/\./g, ",").trim();
    return {
      display: `${cleanDual} ${currency === "EUR" ? "\u20AC" : "z\u0142"}`,
      numeric: Number.isFinite(parsed) ? parsed : void 0,
      currency
    };
  }
  if (Number.isFinite(parsed)) {
    const formatted = Number.isInteger(parsed) ? String(parsed) : parsed.toFixed(2).replace(".", ",");
    return {
      display: `${formatted} ${currency === "EUR" ? "\u20AC" : "z\u0142"}`,
      numeric: parsed,
      currency
    };
  }
  return { display: cleaned, currency };
}
function detectDietTagsSimple(text) {
  const t = text.toLowerCase();
  const tags = [];
  if (/\b(vegan|wegańsk|wegegańsk)\b/.test(t)) tags.push("vegan");
  else if (/\b(wege|vege|vegetarian|wegetariańsk)\b/.test(t)) tags.push("veg");
  if (/\b(ostr[yeia]|pikantn|spicy|chili|chilli|jalapeno|kimchi|sriracha)\b/.test(t)) tags.push("spicy");
  if (/\b(bezgluten|gluten[\s-]?free|\bgf\b)\b/.test(t)) tags.push("gf");
  return tags;
}
function extractHeyzinePdfUrls(html) {
  const unescaped = html.replace(/\\\//g, "/");
  const urls = /* @__PURE__ */ new Set();
  const matches = unescaped.match(/https?:\/\/cdnm?\.heyzine\.com\/(?:files\/uploaded|flip-book\/pdf)\/[^\s"'<>\\]+\.pdf/gi) || [];
  for (const m of matches) {
    if (/-thumb\./i.test(m)) continue;
    urls.add(m);
  }
  return Array.from(urls).sort((a, b) => {
    const aOrig = a.includes("/files/uploaded/") ? 0 : 1;
    const bOrig = b.includes("/files/uploaded/") ? 0 : 1;
    return aOrig - bOrig;
  });
}
function isHeyzineUrl(url) {
  try {
    const u = new URL(url);
    return /(^|\.)heyzine\.com$/i.test(u.hostname) && /\/flip-book\//i.test(u.pathname);
  } catch {
    return false;
  }
}
function extractExternalFlipbookUrls(html, baseUrl) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const regex = /https?:\/\/(?:www\.)?heyzine\.com\/flip-book\/[a-zA-Z0-9_-]+\.html/gi;
  const matches = html.match(regex) || [];
  for (const raw of matches) {
    const normalized = raw.split("#")[0];
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push({
      label: out.length === 0 ? "Flipbook menu (Heyzine)" : `Flipbook menu ${out.length + 1} (Heyzine)`,
      url: normalized
    });
  }
  void baseUrl;
  return out;
}
async function extractPdfLines(buffer) {
  const pdf = await getDocumentProxy(buffer);
  const totalPages = pdf.numPages;
  const pagesToRead = Math.min(totalPages, MAX_PDF_PAGES);
  const allLines = [];
  for (let p = 1; p <= pagesToRead; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const frags = [];
    for (const item of content.items) {
      if (!item || typeof item.str !== "string") continue;
      const txt = item.str;
      if (!txt.trim()) continue;
      const tr = item.transform || [1, 0, 0, 1, 0, 0];
      frags.push({
        str: txt,
        x: Math.round(tr[4] || 0),
        y: Math.round(tr[5] || 0),
        w: Math.round(item.width || 0)
      });
    }
    if (frags.length === 0) continue;
    const buildRows = (subset) => {
      const sorted = [...subset].sort((a, b) => b.y - a.y || a.x - b.x);
      const rows = [];
      for (const f of sorted) {
        let row = rows.find((r) => Math.abs(r.y - f.y) <= 4);
        if (!row) {
          row = { y: f.y, items: [] };
          rows.push(row);
        }
        row.items.push(f);
      }
      rows.sort((a, b) => b.y - a.y);
      const out = [];
      for (const row of rows) {
        row.items.sort((a, b) => a.x - b.x);
        let line = "";
        let prevEndX = -9999;
        for (const frag of row.items) {
          if (prevEndX !== -9999) {
            const gap = frag.x - prevEndX;
            if (gap > 2 && !line.endsWith(" ") && !frag.str.startsWith(" ")) {
              line += " ";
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
    const viewport = page.getViewport({ scale: 1 });
    const midX = viewport.width / 2;
    const leftFrags = frags.filter((f) => f.x < midX - 10);
    const rightFrags = frags.filter((f) => f.x >= midX - 10);
    const fullRows = buildRows(frags);
    const multiPriceRows = fullRows.filter(
      (r) => (r.match(/\d{1,3}[.,]\d{2}\b/g) || []).length >= 2
    ).length;
    if (multiPriceRows >= 2 && leftFrags.length >= 8 && rightFrags.length >= 8) {
      allLines.push(...buildRows(leftFrags));
      allLines.push(...buildRows(rightFrags));
    } else {
      allLines.push(...fullRows);
    }
  }
  return { totalPages, lines: allLines };
}
function parsePdfMenuLines(lines, sourceUrl, pdfUrl, totalPages, strategyLabel = "PDF menu (tekst)") {
  const sectionsMap = /* @__PURE__ */ new Map();
  const rawPriceLines = [];
  let currentSection = "Menu";
  let lastItem = null;
  let totalItems = 0;
  const isBareNumber = (s) => /^\d{1,3}$/.test(s);
  for (const rawLine of lines) {
    const line = normalizeWhitespace(rawLine);
    if (!line || line.length < 2) continue;
    if (isBareNumber(line)) continue;
    if (PDF_NOISE_REGEX.test(line)) {
      lastItem = null;
      continue;
    }
    const cleanLine = line.replace(/^\d{1,3}\s+(?=[A-ZĄĆĘŁŃÓŚŹŻ]{2,})/, "").trim();
    if (!cleanLine || isBareNumber(cleanLine)) continue;
    const noPrice = !PDF_PRICE_REGEX.test(cleanLine);
    if (noPrice && cleanLine.length <= 42) {
      if (PDF_SECTION_REGEX.test(cleanLine)) {
        const pretty = cleanLine.replace(/\s+\d+\s*(?:g|ml|szt\.?|cm)$/i, "").toLowerCase().replace(/^\p{L}/u, (c) => c.toUpperCase());
        currentSection = pretty;
        lastItem = null;
        continue;
      }
      if (/^[A-ZĄĆĘŁŃÓŚŹŻ]{3,}(?:\s+[A-ZĄĆĘŁŃÓŚŹŻ]{3,})?$/.test(cleanLine) && PDF_SECTION_REGEX.test(cleanLine)) {
        currentSection = cleanLine.toLowerCase().replace(/^\p{L}/u, (c) => c.toUpperCase());
        lastItem = null;
        continue;
      }
    }
    const priceMatch = cleanLine.match(PDF_PRICE_REGEX);
    if (priceMatch && priceMatch.index !== void 0) {
      const priceRaw = priceMatch[1];
      const before = normalizeWhitespace(cleanLine.slice(0, priceMatch.index)).replace(/[-–—:.·\s]+$/, "").trim();
      const after = normalizeWhitespace(cleanLine.slice(priceMatch.index + priceRaw.length));
      if (/\d{2}\.\d{2}\.\d{4}/.test(cleanLine)) continue;
      if (before.length >= 2 && before.length <= 105 && !/^[\d\s.,/+-]+$/.test(before)) {
        const { display, numeric, currency } = formatPdfPrice(priceRaw);
        const item = {
          name: before,
          description: after && after.length >= 4 && after.length <= 180 ? after : void 0,
          price: display,
          priceNumeric: numeric,
          currency,
          tags: detectDietTagsSimple(`${before} ${after}`)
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
    if (lastItem && cleanLine.length >= 4 && cleanLine.length <= 180 && !PDF_PRICE_REGEX.test(cleanLine) && !/^[A-ZĄĆĘŁŃÓŚŹŻ]{3,}\s/.test(cleanLine) && (!lastItem.description || lastItem.description.length < 220)) {
      lastItem.description = lastItem.description ? `${lastItem.description} ${cleanLine}` : cleanLine;
      lastItem.tags = detectDietTagsSimple(`${lastItem.name} ${lastItem.description}`);
      if (/\b(koku|zestaw|set|statek|mostek)\b/i.test(lastItem.name) && lastItem.description.includes(",")) {
        const parts = lastItem.description.split(",").map((p) => normalizeWhitespace(p)).filter((p) => p.length >= 3 && p.length <= 120);
        if (parts.length >= 2) {
          lastItem.components = parts;
        }
      }
    }
  }
  if (totalItems === 0) return null;
  const sections = Array.from(sectionsMap.entries()).map(([title, items]) => ({ title, items })).filter((s) => s.items.length > 0);
  return {
    ok: true,
    sourceUrl,
    finalUrl: pdfUrl,
    menuPageUrl: pdfUrl,
    strategy: "regex-lines",
    strategyLabel: `${strategyLabel} (${totalPages} str.)`,
    confidence: totalItems >= 12 ? "high" : totalItems >= 5 ? "medium" : "low",
    currency: "PLN",
    totalItems,
    sections,
    pdfLinks: [{ label: "Otw\xF3rz oryginalny PDF", url: pdfUrl }],
    rawLines: rawPriceLines.slice(0, 60),
    discoveredMenuLinks: [],
    fetchedPages: 1,
    parseTimeMs: 0
  };
}
async function fetchAndParsePdfMenu(pdfUrl, sourceUrl, strategyLabel = "PDF menu (tekst)") {
  try {
    const buffer = await safeFetchPdfBuffer(pdfUrl, 1e7);
    const pdfByteLength = buffer.byteLength;
    const { totalPages, lines } = await extractPdfLines(buffer);
    if (lines.length === 0) {
      return {
        result: null,
        ok: false,
        note: `Plik PDF (${totalPages} str.) nie zawiera warstwy tekstowej (prawdopodobnie same skany/obrazki).`
      };
    }
    const parsed = parsePdfMenuLines(lines, sourceUrl, pdfUrl, totalPages, strategyLabel);
    if (!parsed) {
      return {
        result: null,
        ok: false,
        note: `Odczytano ${lines.length} linii z PDF (${totalPages} str.), ale nie rozpoznano pozycji z cenami.`
      };
    }
    return {
      result: parsed,
      ok: true,
      note: `Wyekstrahowano ${parsed.totalItems} pozycji w ${parsed.sections.length} kategoriach z PDF (${totalPages} str., ${(pdfByteLength / 1024 / 1024).toFixed(1)} MB).`
    };
  } catch (err) {
    return {
      result: null,
      ok: false,
      note: `Nie uda\u0142o si\u0119 odczyta\u0107 PDF (${pdfUrl}): ${err instanceof Error ? err.message : "b\u0142\u0105d"}`
    };
  }
}

// server/menuParser.ts
var STRATEGY_LABELS = {
  "json-ld": "Schema.org JSON-LD",
  "embedded-json": "Osadzone dane JSON (SPA/CMS)",
  "html-dom": "Analiza struktury HTML/CSS (Cheerio)",
  "table-dl": "Tabele / listy definicji HTML",
  "regex-lines": "Regex cenowy (linie tekstowe)",
  "pdf-only": "Wykryto menu w pliku PDF",
  none: "Nie znaleziono pozycji menu"
};
var PRICE_REGEX = /(?:(?<![\d.])(?:(?:€|\$|£)\s?\d{1,4}(?:[.,]\d{1,2})?|\d{1,4}(?:[.,]\d{1,2})?(?:\s?\/\s?\d{1,4}(?:[.,]\d{1,2})?)?\s?(?:zł(?:otych|ote)?\.?|PLN|pln|€|EUR|eur|\$|USD|£|GBP|CHF|,-)(?![a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ])))/i;
var PRICE_ONLY_REGEX = /^\s*(?:(?:€|\$|£)\s?\d{1,4}(?:[.,]\d{1,2})?|\d{1,4}(?:[.,]\d{1,2})?(?:\s?\/\s?\d{1,4}(?:[.,]\d{1,2})?)?\s?(?:zł(?:otych|ote)?\.?|PLN|pln|€|EUR|eur|\$|USD|£|GBP|CHF|,-)?)\s*$/i;
var STRICT_CURRENCY_REGEX = /(zł(?:otych|ote)?\.?|PLN|€|EUR|\$|USD|£|GBP|CHF|,-)/i;
var NOISE_PHRASES_REGEX = /(copyright|all rights reserved|polityka prywatności|privacy policy|cookies|ciasteczk|regulamin|newsletter|zaloguj|rejestruj|koszyk|zamów teraz|zobacz więcej|dowiedz się|sprawdź|tel\.?:|e-?mail|nip\s*:|regon|krs\s*:|godziny otwarcia|opening hours|poniedziałek|wtorek|środa|czwartek|piątek|sobota|niedziela|ul\.\s|al\.\s|pl\.\s|\b\d{2}-\d{3}\b|dostawa gratis|minimalne zamówienie|kod rabatowy|bon podarunkowy|voucher|karta podarunkowa|rezerwacja stolika|zarezerwuj|book a table)/i;
var MENU_SECTION_KEYWORDS = /^(przystawki|przekąski|zupy|sałatki|sałaty|dania główne|dania|danie|makarony|pasta|risotto|pizza|pizze|burgery|burger|steki|ryby|owoce morza|sushi|ramen|pierogi|naleśniki|placki|desery|ciasta|lody|napoje|napoje zimne|napoje gorące|kawa|kawy|herbata|herbaty|koktajle|drinki|wina|wino|piwa|piwo|alkohole|śniadania|lunch|zestawy|dla dzieci|dodatki|sosy|wegetariańskie|wegańskie|starters|appetizers|soups|salads|mains|main courses|pasta|pizzas|burgers|sides|desserts|drinks|beverages|cocktails|wine|beer|breakfast|brunch|specials|kids|shareables|tacos|bowls|noodles|curries|antipasti|primi|secondi|dolci|bevande|vorspeisen|hauptgerichte|nachspeisen|getränke)\b/i;
var MENU_LINK_REGEX = /\b(menu|karta|karta-dan|kartadan|jedzenie|nasze-menu|food|cennik|pozycje|oferta|drinks|napoje|alkohole|bar|lunch|sniadania|breakfast|dinner|kolacja|pizza|sushi|burgery|speisekarte|online-menu|takeaway|delivery|zamow|zamów|order)\b/i;
var NON_MENU_LINK_REGEX = /\b(facebook|instagram|tiktok|twitter|linkedin|youtube|tripadvisor|maps\.google|goo\.gl|privacy|polityka|cookies|kontakt|contact|regulamin|rodo|career|kariera|praca|blog|galeria|gallery|o-nas|about|rezerwacj|reservation|booking|voucher|gift|login|wp-login|mailto:|tel:)\b/i;
var SOCIAL_OR_ADMIN_CLASSES = /cookie|gdpr|consent|footer|nav|header|breadcrumb|pagination|modal|popup|social|share|sidebar|widget-area|copyright|newsletter|contact-form|reservation-form|booking|opening-hours|hours/i;
function cleanText(raw) {
  return raw.replace(/\u00a0/g, " ").replace(/\s+/g, " ").replace(/^[\s•·–—-]+/, "").trim();
}
function detectCurrency(text) {
  if (/zł|PLN/i.test(text)) return "PLN";
  if (/€|EUR/i.test(text)) return "EUR";
  if (/\$|USD/i.test(text)) return "USD";
  if (/£|GBP/i.test(text)) return "GBP";
  if (/CHF/i.test(text)) return "CHF";
  if (/,-/.test(text)) return "PLN";
  return void 0;
}
function parsePriceNumber(priceStr) {
  const numMatch = priceStr.match(/\d{1,4}(?:[.,]\d{1,2})?/);
  if (!numMatch) return void 0;
  const val = parseFloat(numMatch[0].replace(",", "."));
  if (!Number.isFinite(val) || val <= 0 || val > 5e3) return void 0;
  return val;
}
function normalizePriceString(priceStr) {
  return priceStr.replace(/\s+/g, " ").replace(/\.$/, "").replace(/zł\.?/i, "z\u0142").replace(/\s+zł/, " z\u0142").replace(/(\d)zł/, "$1 z\u0142").trim();
}
function detectDietTags(text) {
  const tags = [];
  if (/\b(vegan|wegańsk\w*|weganskie|\[?vg\]?|\(vg\))\b/i.test(text)) {
    tags.push("vegan");
  } else if (/\b(wege|vege|vegetarian|wegetariańsk\w*|\[?v\]?|\(v\))\b/i.test(text)) {
    tags.push("veg");
  }
  if (/\b(ostre|ostra|ostry|pikantn\w*|spicy|chili|chilli|habanero|jalape[nñ]o)\b/i.test(text) || text.includes("\u{1F336}")) {
    tags.push("spicy");
  }
  if (/\b(gluten[\s-]?free|bezglutenow\w*|bez glutenu|\(gf\)|\[gf\])\b/i.test(text)) {
    tags.push("gf");
  }
  return tags;
}
function looksLikeNoiseItem(name, price) {
  if (!name || name.length < 2 || name.length > 140) return true;
  if (NOISE_PHRASES_REGEX.test(name)) return true;
  if (!/[a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ]{2,}/.test(name)) return true;
  if (/\b\d{3}[\s-]\d{3}[\s-]\d{3}\b/.test(name)) return true;
  if (/\b\d{2}:\d{2}\b/.test(name) && !price) return true;
  if (price && /\b20[12]\d\b/.test(price)) return true;
  if ((name.match(/\|/g) || []).length >= 3) return true;
  return false;
}
function splitNameAndDescription(rawTitle) {
  const cleaned = cleanText(rawTitle).replace(/[|]+$/g, "").trim();
  const dashSplit = cleaned.split(/\s+[—–-]\s+/);
  if (dashSplit.length >= 2 && dashSplit[0].length >= 2 && dashSplit[0].length <= 65) {
    return {
      name: cleanText(dashSplit[0]),
      description: cleanText(dashSplit.slice(1).join(" - "))
    };
  }
  const parenMatch = cleaned.match(/^([^(]{2,65})\(([^)]{5,280})\)$/);
  if (parenMatch) {
    return {
      name: cleanText(parenMatch[1]),
      description: cleanText(parenMatch[2])
    };
  }
  return { name: cleaned };
}
function deduplicateSections(sections) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const section of sections) {
    const cleanItems = [];
    for (const item of section.items) {
      const key = `${item.name.toLowerCase().replace(/\s+/g, " ")}|${(item.price || "").toLowerCase()}`;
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
function countItems(sections) {
  return sections.reduce((sum, s) => sum + s.items.length, 0);
}
function findDominantCurrency(sections) {
  const counts = {};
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
function computeConfidence(strategy, sections) {
  const total = countItems(sections);
  if (total === 0) return "none";
  const withPrices = sections.reduce(
    (sum, s) => sum + s.items.filter((i) => Boolean(i.price)).length,
    0
  );
  const priceRatio = withPrices / total;
  if (strategy === "json-ld" && total >= 3) return "high";
  if ((strategy === "embedded-json" || strategy === "html-dom" || strategy === "table-dl") && total >= 5 && priceRatio >= 0.6) {
    return "high";
  }
  if (total >= 3 && priceRatio >= 0.5) return "medium";
  if (strategy === "regex-lines" && total >= 5 && priceRatio >= 0.8) return "medium";
  return "low";
}
function formatOfferPrice(offers) {
  const offerObj = Array.isArray(offers) ? offers[0] : offers;
  if (!offerObj || typeof offerObj !== "object") return {};
  const o = offerObj;
  const rawPrice = o.price ?? o.lowPrice;
  if (rawPrice === void 0 || rawPrice === null || rawPrice === "") return {};
  const num = typeof rawPrice === "number" ? rawPrice : parseFloat(String(rawPrice).replace(",", "."));
  const currency = typeof o.priceCurrency === "string" ? o.priceCurrency.toUpperCase() : void 0;
  const suffix = currency === "PLN" ? "z\u0142" : currency === "EUR" ? "\u20AC" : currency === "USD" ? "$" : currency === "GBP" ? "\xA3" : currency || "";
  if (Number.isFinite(num)) {
    const formatted = Number.isInteger(num) ? `${num}` : num.toFixed(2).replace(".", ",");
    return {
      price: suffix ? `${formatted} ${suffix}` : formatted,
      currency,
      priceNumeric: num
    };
  }
  return { price: String(rawPrice), currency };
}
function toSafeDetailsUrl(raw, baseUrl) {
  if (typeof raw !== "string") return void 0;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#")) return void 0;
  try {
    const parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return void 0;
    if (baseUrl) {
      const base = new URL(baseUrl);
      if (parsed.hostname === base.hostname && parsed.pathname.replace(/\/$/, "") === base.pathname.replace(/\/$/, "") && parsed.search === base.search) {
        return void 0;
      }
    }
    return parsed.toString();
  } catch {
    return void 0;
  }
}
function getAnchorHash(raw) {
  if (typeof raw !== "string") return void 0;
  const hashIdx = raw.indexOf("#");
  if (hashIdx === -1) return void 0;
  const id = raw.slice(hashIdx + 1).trim();
  return /^[a-zA-Z0-9_-]{2,80}$/.test(id) ? id : void 0;
}
function extractDescriptionFromJsonLd(obj) {
  for (const key of ["description", "disambiguatingDescription", "alternateName"]) {
    const val = obj[key];
    if (typeof val === "string") {
      const cleaned = cleanText(val.replace(/<[^>]+>/g, " "));
      if (cleaned && cleaned.length >= 2 && cleaned.length <= 400) return cleaned;
    }
  }
  return void 0;
}
function extractComponentsFromJsonLd(obj) {
  if (Array.isArray(obj.recipeIngredient)) {
    const list = obj.recipeIngredient.map((x) => typeof x === "string" ? cleanText(x) : "").filter((x) => x.length >= 2 && x.length <= 120);
    if (list.length > 0) return list.slice(0, 20);
  }
  return void 0;
}
function walkJsonLdNode(node, sections, currentSectionTitle = "Menu", baseUrl) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const el of node) walkJsonLdNode(el, sections, currentSectionTitle, baseUrl);
    return;
  }
  const obj = node;
  const rawType = obj["@type"];
  const types = Array.isArray(rawType) ? rawType : typeof rawType === "string" ? [rawType] : [];
  const lowerTypes = types.map((t) => String(t).toLowerCase());
  if (obj["@graph"]) {
    walkJsonLdNode(obj["@graph"], sections, currentSectionTitle, baseUrl);
  }
  if (obj.hasMenu) {
    walkJsonLdNode(obj.hasMenu, sections, currentSectionTitle, baseUrl);
  }
  if (lowerTypes.includes("menusection") || obj.hasMenuSection || obj.hasMenuItem) {
    const secTitle = typeof obj.name === "string" && cleanText(obj.name) ? cleanText(obj.name) : currentSectionTitle;
    if (obj.hasMenuSection) {
      walkJsonLdNode(obj.hasMenuSection, sections, secTitle, baseUrl);
    }
    if (obj.hasMenuItem) {
      const itemsArr = Array.isArray(obj.hasMenuItem) ? obj.hasMenuItem : [obj.hasMenuItem];
      const sectionItems = [];
      for (const rawItem of itemsArr) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const mi = rawItem;
        const miType = String(mi["@type"] || "").toLowerCase();
        if (miType === "menusection") {
          walkJsonLdNode(mi, sections, secTitle, baseUrl);
          continue;
        }
        const name = typeof mi.name === "string" ? cleanText(mi.name) : "";
        if (!name) continue;
        const description = extractDescriptionFromJsonLd(mi);
        const components = extractComponentsFromJsonLd(mi);
        const offerObj = Array.isArray(mi.offers) ? mi.offers[0] : mi.offers;
        const offerUrl = offerObj && typeof offerObj === "object" ? offerObj.url : void 0;
        const detailsUrl = toSafeDetailsUrl(mi.url ?? offerUrl, baseUrl);
        const { price, currency, priceNumeric } = formatOfferPrice(mi.offers);
        const dietStr = `${name} ${description || ""} ${(components || []).join(" ")} ${JSON.stringify(mi.suitableForDiet || "")}`;
        sectionItems.push({
          name,
          description,
          components,
          detailsUrl,
          price,
          priceNumeric,
          currency,
          tags: detectDietTags(dietStr)
        });
      }
      if (sectionItems.length > 0) {
        sections.push({ title: secTitle, items: sectionItems });
      }
    }
    return;
  }
  if (lowerTypes.includes("menuitem")) {
    const name = typeof obj.name === "string" ? cleanText(obj.name) : "";
    if (!name) return;
    const description = extractDescriptionFromJsonLd(obj);
    const components = extractComponentsFromJsonLd(obj);
    const offerObj = Array.isArray(obj.offers) ? obj.offers[0] : obj.offers;
    const offerUrl = offerObj && typeof offerObj === "object" ? offerObj.url : void 0;
    const detailsUrl = toSafeDetailsUrl(obj.url ?? offerUrl, baseUrl);
    const { price, currency, priceNumeric } = formatOfferPrice(obj.offers);
    const existing = sections.find((s) => s.title === currentSectionTitle);
    const item = {
      name,
      description,
      components,
      detailsUrl,
      price,
      priceNumeric,
      currency,
      tags: detectDietTags(`${name} ${description || ""} ${(components || []).join(" ")}`)
    };
    if (existing) existing.items.push(item);
    else sections.push({ title: currentSectionTitle, items: [item] });
  }
}
function enrichItemsFromDom($, sections, baseUrl) {
  const needsEnrich = /* @__PURE__ */ new Map();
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
  $("h2, h3, h4, h5, h6, strong, span, div, a, p").each((_, el) => {
    const node = $(el);
    if (node.children().length > 1) return;
    const txt = cleanText(node.text());
    if (!txt || txt.length > 90) return;
    const matchedItems = needsEnrich.get(txt.toLowerCase());
    if (!matchedItems) return;
    let card = node.parent();
    for (let step = 0; step < 3; step++) {
      if (!card.length) break;
      const cardText = cleanText(card.text());
      if (cardText.length > txt.length + 3 && cardText.length <= 360) {
        const stripped = cleanText(
          cardText.replace(txt, "").replace(PRICE_REGEX, "").replace(/\d{1,4}(?:[.,]\d{1,2})?(?:\s?\/\s?\d{1,4}(?:[.,]\d{1,2})?)?\s?(?:zł(?:otych|ote)?\.?|PLN|EUR|USD|GBP|CHF|€|\$|£|,-)/gi, "").replace(/\b(zamów|dodaj|więcej|sprawdź|szczegóły|order|add)\b/gi, "")
        );
        const anchorHref = card.is("a[href]") ? card.attr("href") : card.find("a[href]").first().attr("href");
        const safeHref = toSafeDetailsUrl(anchorHref, baseUrl);
        const anchorId = getAnchorHash(anchorHref);
        for (const item of matchedItems) {
          if (!item.description && stripped.length >= 4 && stripped.length <= 240 && stripped.toLowerCase() !== item.name.toLowerCase()) {
            item.description = stripped;
            item.tags = detectDietTags(`${item.name} ${item.description} ${(item.components || []).join(" ")}`);
          }
          if (!item.detailsUrl && safeHref) {
            item.detailsUrl = safeHref;
          }
          if ((!item.components || item.components.length === 0) && anchorId) {
            const target = $(`#${anchorId}`);
            if (target.length) {
              const liItems = target.find("li").toArray().map((li) => cleanText($(li).text())).filter((s) => s.length >= 2 && s.length <= 140);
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
function extractFromJsonLd($, baseUrl) {
  const sections = [];
  const scripts = $('script[type="application/ld+json"]');
  scripts.each((_, el) => {
    const raw = $(el).html();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      walkJsonLdNode(parsed, sections, "Menu", baseUrl);
    } catch {
    }
  });
  const deduped = deduplicateSections(sections);
  if (deduped.length > 0) {
    enrichItemsFromDom($, deduped, baseUrl);
  }
  return { sections: deduped, blockCount: scripts.length };
}
function walkEmbeddedJsonForItems(node, found, currentCategory = "Menu", depth = 0) {
  if (depth > 8 || !node || typeof node !== "object" || found.length > 150) return;
  if (Array.isArray(node)) {
    for (const el of node) {
      walkEmbeddedJsonForItems(el, found, currentCategory, depth + 1);
    }
    return;
  }
  const obj = node;
  const nameRaw = typeof obj.name === "string" ? obj.name : typeof obj.title === "string" ? obj.title : "";
  const priceRaw = obj.price ?? obj.cost ?? obj.cena;
  const nestedItems = obj.items ?? obj.products ?? obj.dishes ?? obj.menuItems ?? obj.pozycje;
  if (Array.isArray(nestedItems) && nestedItems.length > 0) {
    const nextCat = nameRaw && nameRaw.length <= 50 && !PRICE_REGEX.test(nameRaw) ? cleanText(nameRaw) : currentCategory;
    walkEmbeddedJsonForItems(nestedItems, found, nextCat, depth + 1);
    return;
  }
  if (nameRaw && nameRaw.length >= 2 && nameRaw.length <= 90 && priceRaw !== void 0 && priceRaw !== null && (typeof priceRaw === "number" || typeof priceRaw === "string")) {
    const descRaw = typeof obj.description === "string" ? obj.description : typeof obj.desc === "string" ? obj.desc : typeof obj.ingredients === "string" ? obj.ingredients : typeof obj.opis === "string" ? obj.opis : void 0;
    const priceStrRaw = String(priceRaw).trim();
    const numeric = parseFloat(priceStrRaw.replace(",", "."));
    if (Number.isFinite(numeric) && numeric >= 2 && numeric <= 999) {
      const currency = typeof obj.currency === "string" ? obj.currency.toUpperCase() : detectCurrency(priceStrRaw) || "PLN";
      const formattedPrice = STRICT_CURRENCY_REGEX.test(priceStrRaw) ? normalizePriceString(priceStrRaw) : `${Number.isInteger(numeric) ? numeric : numeric.toFixed(2).replace(".", ",")} ${currency === "PLN" ? "z\u0142" : currency === "EUR" ? "\u20AC" : currency === "USD" ? "$" : currency}`;
      const cleanName = cleanText(nameRaw);
      const cleanDesc = descRaw ? cleanText(descRaw.replace(/<[^>]+>/g, " ")) : void 0;
      if (!looksLikeNoiseItem(cleanName, formattedPrice)) {
        found.push({
          category: currentCategory,
          item: {
            name: cleanName,
            description: cleanDesc && cleanDesc.length <= 260 ? cleanDesc : void 0,
            price: formattedPrice,
            priceNumeric: numeric,
            currency,
            tags: detectDietTags(`${cleanName} ${cleanDesc || ""}`)
          }
        });
      }
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") {
      walkEmbeddedJsonForItems(val, found, currentCategory, depth + 1);
    }
  }
}
function extractFromEmbeddedJson($) {
  const found = [];
  const nextData = $("script#__NEXT_DATA__").html();
  if (nextData) {
    try {
      walkEmbeddedJsonForItems(JSON.parse(nextData), found);
    } catch {
    }
  }
  if (found.length < 3) return [];
  const grouped = /* @__PURE__ */ new Map();
  for (const entry of found) {
    const list = grouped.get(entry.category) || [];
    list.push(entry.item);
    grouped.set(entry.category, list);
  }
  const sections = Array.from(grouped.entries()).map(([title, items]) => ({
    title,
    items
  }));
  return deduplicateSections(sections);
}
function isInIgnoredContainer($, el) {
  let curr = $(el);
  for (let i = 0; i < 6; i++) {
    const parent = curr.parent();
    if (!parent.length) break;
    const tag = (parent.prop("tagName") || "").toString().toLowerCase();
    if (tag === "footer" || tag === "nav" || tag === "script" || tag === "style" || tag === "noscript") {
      return true;
    }
    const clsId = `${parent.attr("class") || ""} ${parent.attr("id") || ""}`;
    if (SOCIAL_OR_ADMIN_CLASSES.test(clsId) && !/menu|karta|dish|food/i.test(clsId)) {
      return true;
    }
    curr = parent;
  }
  return false;
}
function findNearestHeading($, el) {
  let curr = $(el);
  for (let depth = 0; depth < 5; depth++) {
    const prevHeading = curr.prevAll('h1, h2, h3, h4, h5, [class*="category-title"], [class*="section-title"], [class*="menu-category"]').first();
    if (prevHeading.length) {
      const txt = cleanText(prevHeading.text());
      if (txt && txt.length >= 2 && txt.length <= 60 && !PRICE_REGEX.test(txt) && !NOISE_PHRASES_REGEX.test(txt)) {
        return txt;
      }
    }
    const parent = curr.parent();
    if (!parent.length) break;
    const containerHeading = parent.children("h1, h2, h3, h4, h5, .category-title, .section-title").first();
    if (containerHeading.length && containerHeading[0] !== el) {
      const txt = cleanText(containerHeading.text());
      if (txt && txt.length >= 2 && txt.length <= 60 && !PRICE_REGEX.test(txt) && !NOISE_PHRASES_REGEX.test(txt)) {
        return txt;
      }
    }
    curr = parent;
  }
  return "Menu";
}
function extractFromTablesAndDl($) {
  const sections = [];
  let currentSection = "Menu";
  $("table tr").each((_, tr) => {
    if (isInIgnoredContainer($, tr)) return;
    const cells = $(tr).find("td, th").toArray().map((c) => cleanText($(c).text())).filter(Boolean);
    if (cells.length === 0) return;
    if (cells.length === 1 && cells[0].length <= 50 && !PRICE_REGEX.test(cells[0])) {
      if (MENU_SECTION_KEYWORDS.test(cells[0]) || $(tr).find("th").length > 0) {
        currentSection = cells[0];
      }
      return;
    }
    const lastCell = cells[cells.length - 1];
    if (PRICE_ONLY_REGEX.test(lastCell) && STRICT_CURRENCY_REGEX.test(lastCell) && cells.length >= 2) {
      const priceStr = normalizePriceString(lastCell);
      const { name, description } = splitNameAndDescription(cells[0]);
      const extraDesc = cells.length >= 3 ? cells.slice(1, -1).join(" \xB7 ") : description;
      if (!looksLikeNoiseItem(name, priceStr)) {
        const secTitle = currentSection !== "Menu" ? currentSection : findNearestHeading($, tr);
        const item = {
          name,
          description: extraDesc && extraDesc.length <= 260 ? extraDesc : void 0,
          price: priceStr,
          priceNumeric: parsePriceNumber(priceStr),
          currency: detectCurrency(priceStr),
          tags: detectDietTags(`${name} ${extraDesc || ""}`)
        };
        const existing = sections.find((s) => s.title === secTitle);
        if (existing) existing.items.push(item);
        else sections.push({ title: secTitle, items: [item] });
      }
    }
  });
  $("dl").each((_, dl) => {
    if (isInIgnoredContainer($, dl)) return;
    const secTitle = findNearestHeading($, dl);
    $(dl).children("dt").each((__, dt) => {
      const dtText = cleanText($(dt).text());
      const ddText = cleanText($(dt).next("dd").text());
      const combined = `${dtText} ${ddText}`;
      const priceMatch = combined.match(PRICE_REGEX);
      if (!priceMatch) return;
      const priceStr = normalizePriceString(priceMatch[0]);
      const nameClean = cleanText(dtText.replace(PRICE_REGEX, ""));
      const descClean = cleanText(ddText.replace(PRICE_REGEX, ""));
      const { name, description } = splitNameAndDescription(nameClean);
      if (!looksLikeNoiseItem(name, priceStr)) {
        const item = {
          name,
          description: descClean || description,
          price: priceStr,
          priceNumeric: parsePriceNumber(priceStr),
          currency: detectCurrency(priceStr),
          tags: detectDietTags(`${name} ${descClean || description || ""}`)
        };
        const existing = sections.find((s) => s.title === secTitle);
        if (existing) existing.items.push(item);
        else sections.push({ title: secTitle, items: [item] });
      }
    });
  });
  return deduplicateSections(sections);
}
var ITEM_CARD_SELECTORS = [
  ".menu-item",
  ".menu__item",
  ".menu_item",
  ".menu-row",
  ".dish",
  ".dish-item",
  ".food-item",
  ".meal-item",
  ".meal",
  ".karta-item",
  ".pozycja",
  ".danie",
  ".cennik-item",
  ".price-item",
  ".price-list-item",
  ".product-item",
  '[class*="menu-item"]',
  '[class*="MenuItem"]',
  '[class*="dish-card"]',
  '[class*="food-card"]',
  '[class*="menu-position"]',
  '[class*="price-row"]',
  '[data-testid*="menu-item"]',
  '[itemprop="hasMenuItem"]'
].join(",");
var NAME_SELECTORS = 'h2, h3, h4, h5, h6, strong, [class*="name"], [class*="title"], [class*="nazwa"], [itemprop="name"]';
var DESC_SELECTORS = 'p, [class*="desc"], [class*="opis"], [class*="ingredient"], [class*="sklad"], [class*="subtitle"], [itemprop="description"]';
var PRICE_SELECTORS = '[class*="price"], [class*="cena"], [class*="cost"], [class*="koszt"], [class*="amount"], [itemprop="price"]';
function extractFromHtmlDom($) {
  const sections = [];
  $(ITEM_CARD_SELECTORS).each((_, el) => {
    if (isInIgnoredContainer($, el)) return;
    const node = $(el);
    const fullText = cleanText(node.text());
    if (!fullText || fullText.length > 500) return;
    const priceEl = node.find(PRICE_SELECTORS).first();
    let priceRaw = cleanText(priceEl.text());
    if (!priceRaw || !/\d/.test(priceRaw)) {
      const m = fullText.match(PRICE_REGEX);
      priceRaw = m ? m[0] : "";
    }
    if (!priceRaw) return;
    const priceMatch = priceRaw.match(PRICE_REGEX);
    const priceStr = priceMatch ? normalizePriceString(priceMatch[0]) : "";
    if (!priceStr) return;
    const nameEl = node.find(NAME_SELECTORS).first();
    let name = cleanText(nameEl.text()).replace(PRICE_REGEX, "").trim();
    if (!name) {
      name = cleanText(fullText.replace(priceRaw, "").replace(PRICE_REGEX, ""));
    }
    let description = cleanText(node.find(DESC_SELECTORS).first().text()).replace(PRICE_REGEX, "").trim();
    if (description && description.toLowerCase() === name.toLowerCase()) {
      description = "";
    }
    if (!description) {
      const split = splitNameAndDescription(name);
      name = split.name;
      description = split.description || "";
    }
    if (looksLikeNoiseItem(name, priceStr)) return;
    const secTitle = findNearestHeading($, el);
    const item = {
      name,
      description: description && description.length <= 280 ? description : void 0,
      price: priceStr,
      priceNumeric: parsePriceNumber(priceStr),
      currency: detectCurrency(priceStr),
      tags: detectDietTags(`${name} ${description}`)
    };
    const existing = sections.find((s) => s.title === secTitle);
    if (existing) existing.items.push(item);
    else sections.push({ title: secTitle, items: [item] });
  });
  const passACount = countItems(deduplicateSections(sections));
  if (passACount >= 4) {
    return deduplicateSections(sections);
  }
  const priceCandidates = $("span, div, td, p, strong, b, em").filter((_, el) => {
    const node = $(el);
    if (node.children().length > 1) return false;
    const txt = cleanText(node.text());
    return txt.length >= 3 && txt.length <= 22 && PRICE_ONLY_REGEX.test(txt) && STRICT_CURRENCY_REGEX.test(txt);
  });
  priceCandidates.each((_, priceNode) => {
    if (isInIgnoredContainer($, priceNode)) return;
    const priceStr = normalizePriceString(cleanText($(priceNode).text()));
    if (!priceStr) return;
    let container = $(priceNode).parent();
    for (let step = 0; step < 3; step++) {
      if (!container.length) break;
      const text = cleanText(container.text());
      const withoutPrice = cleanText(text.replace(priceStr, "").replace(PRICE_REGEX, ""));
      if (withoutPrice.length >= 3 && withoutPrice.length <= 260) {
        const headingText = cleanText(
          container.find("h2, h3, h4, h5, h6, strong, b").first().text()
        ).replace(PRICE_REGEX, "").trim();
        let name = "";
        let description = "";
        if (headingText && headingText.length >= 2 && headingText.length <= 80 && !PRICE_ONLY_REGEX.test(headingText)) {
          name = headingText;
          const rest = cleanText(withoutPrice.replace(headingText, ""));
          if (rest.length >= 4 && rest.length <= 240) {
            description = rest;
          }
        } else {
          const split = splitNameAndDescription(withoutPrice);
          name = split.name;
          description = split.description || "";
        }
        if (!looksLikeNoiseItem(name, priceStr)) {
          const secTitle = findNearestHeading($, container[0]);
          const item = {
            name,
            description: description || void 0,
            price: priceStr,
            priceNumeric: parsePriceNumber(priceStr),
            currency: detectCurrency(priceStr),
            tags: detectDietTags(`${name} ${description}`)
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
function extractFromRegexLines($) {
  const clone = cheerio.load($.html());
  clone("script, style, noscript, svg, nav, footer, iframe").remove();
  clone("br, p, div, li, tr, h1, h2, h3, h4, h5, h6, dt, dd, section, article").each((_, el) => {
    clone(el).append("\n");
  });
  const rawText = clone("body").text() || "";
  const lines = rawText.split("\n").map((l) => cleanText(l)).filter((l) => l.length >= 2 && l.length <= 260);
  const sections = [];
  const rawLines = [];
  let currentSection = "Menu";
  const pushItem = (secTitle, item) => {
    const existing = sections.find((s) => s.title === secTitle);
    if (existing) existing.items.push(item);
    else sections.push({ title: secTitle, items: [item] });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length <= 42 && !PRICE_REGEX.test(line) && !NOISE_PHRASES_REGEX.test(line) && MENU_SECTION_KEYWORDS.test(line)) {
      currentSection = line.replace(/:$/, "");
      continue;
    }
    const priceMatch = line.match(PRICE_REGEX);
    if (priceMatch && STRICT_CURRENCY_REGEX.test(priceMatch[0])) {
      rawLines.push(line);
      const priceStr = normalizePriceString(priceMatch[0]);
      const rest = cleanText(line.replace(priceMatch[0], ""));
      if (rest.length >= 3) {
        const { name, description } = splitNameAndDescription(rest);
        let finalDesc = description;
        const nextLine = lines[i + 1];
        if (!finalDesc && nextLine && nextLine.length >= 8 && nextLine.length <= 160 && !PRICE_REGEX.test(nextLine) && !MENU_SECTION_KEYWORDS.test(nextLine) && !NOISE_PHRASES_REGEX.test(nextLine)) {
          finalDesc = nextLine;
        }
        if (!looksLikeNoiseItem(name, priceStr)) {
          pushItem(currentSection, {
            name,
            description: finalDesc,
            price: priceStr,
            priceNumeric: parsePriceNumber(priceStr),
            currency: detectCurrency(priceStr),
            tags: detectDietTags(`${name} ${finalDesc || ""}`)
          });
        }
      } else if (i > 0) {
        const prev = lines[i - 1];
        const prevPrev = i > 1 ? lines[i - 2] : void 0;
        if (prev && !PRICE_REGEX.test(prev) && !MENU_SECTION_KEYWORDS.test(prev)) {
          const prevLooksLikeDesc = prevPrev && prevPrev.length <= 45 && prev.length > prevPrev.length + 10 && prev.includes(",") && !PRICE_REGEX.test(prevPrev) && !MENU_SECTION_KEYWORDS.test(prevPrev);
          const nameCandidate = prevLooksLikeDesc && prevPrev ? prevPrev : prev;
          const descCandidate = prevLooksLikeDesc ? prev : void 0;
          const { name, description } = splitNameAndDescription(nameCandidate);
          if (!looksLikeNoiseItem(name, priceStr)) {
            pushItem(currentSection, {
              name,
              description: descCandidate || description,
              price: priceStr,
              priceNumeric: parsePriceNumber(priceStr),
              currency: detectCurrency(priceStr),
              tags: detectDietTags(`${name} ${descCandidate || description || ""}`)
            });
          }
        }
      }
    }
  }
  return {
    sections: deduplicateSections(sections),
    rawLines: rawLines.slice(0, 60)
  };
}
function discoverLinks($, baseUrl) {
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return { menuLinks: [], pdfLinks: [] };
  }
  const menuScored = [];
  const pdfMap = /* @__PURE__ */ new Map();
  const seenMenuUrls = /* @__PURE__ */ new Set([base.toString().replace(/\/$/, "")]);
  $("a[href]").each((_, el) => {
    const hrefRaw = ($(el).attr("href") || "").trim();
    if (!hrefRaw || hrefRaw.startsWith("#") || /^(mailto|tel|javascript|data):/i.test(hrefRaw)) {
      return;
    }
    let absUrl;
    try {
      absUrl = new URL(hrefRaw, base);
    } catch {
      return;
    }
    if (absUrl.protocol !== "http:" && absUrl.protocol !== "https:") return;
    absUrl.hash = "";
    const absStr = absUrl.toString();
    const label = cleanText($(el).text()).slice(0, 60) || absUrl.pathname.split("/").pop() || "Menu";
    if (/\.pdf(\?|$)/i.test(absUrl.pathname + absUrl.search)) {
      const pdfScore = MENU_LINK_REGEX.test(`${label} ${absUrl.pathname}`) ? 2 : 1;
      if (!pdfMap.has(absStr)) {
        pdfMap.set(absStr, {
          label: pdfScore === 2 ? label : `PDF: ${label}`,
          url: absStr
        });
      }
      return;
    }
    if (/\.(jpe?g|png|webp|gif|svg|avif|bmp|ico|mp4|webm|zip|rar|docx?|xlsx?)(\?|$)/i.test(absUrl.pathname + absUrl.search)) {
      return;
    }
    const baseApex = getApexDomain(base.hostname);
    const linkApex = getApexDomain(absUrl.hostname);
    const isMenuSubdomain = absUrl.hostname !== base.hostname && Boolean(baseApex && linkApex && baseApex === linkApex) && /^(menu|karta|zamow|order|sklep|online)\./i.test(absUrl.hostname);
    if (absUrl.hostname !== base.hostname && !isMenuSubdomain) return;
    const normalized = absStr.replace(/\/$/, "");
    if (seenMenuUrls.has(normalized)) return;
    if (NON_MENU_LINK_REGEX.test(absStr)) return;
    const isRootLink = absUrl.pathname === "/" || absUrl.pathname === "";
    if (isRootLink && base.pathname !== "/" && base.pathname !== "") {
      return;
    }
    if (/\/(danie|produkt|product|dish|item|pozycja)\//i.test(absUrl.pathname)) {
      return;
    }
    const inlinePriceLike = PRICE_REGEX.test(label) || /\d{1,4}(?:[.,]\d{1,2})?\s?(?:zł|pln|eur|usd|gbp|chf|€|\$|£)/i.test(label);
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
    pdfLinks: pdfLinks.slice(0, 6)
  };
}
function detectJsRenderedShell($) {
  const bodyTextLen = cleanText($("body").text()).length;
  const hasSpaRoot = $("#root").length > 0 || $("#app").length > 0 || $("#__next").length > 0 || $("app-root").length > 0;
  return hasSpaRoot && bodyTextLen < 180;
}
function parseMenuFromHtml(html, pageUrl) {
  const $ = cheerio.load(html);
  const pageTitle = cleanText($("title").first().text()).slice(0, 120) || void 0;
  const { menuLinks, pdfLinks } = discoverLinks($, pageUrl);
  const isJsRenderedLikely = detectJsRenderedShell($);
  const candidates = [];
  const jsonLdRes = extractFromJsonLd($, pageUrl);
  const jsonLdCount = countItems(jsonLdRes.sections);
  if (jsonLdRes.sections.length > 0) {
    candidates.push({
      strategy: "json-ld",
      sections: jsonLdRes.sections,
      score: jsonLdCount * 3 + 20
    });
  }
  const embedded = extractFromEmbeddedJson($);
  const embeddedCount = countItems(embedded);
  if (embedded.length > 0) {
    candidates.push({ strategy: "embedded-json", sections: embedded, score: embeddedCount * 2.2 + 10 });
  }
  const tableDl = extractFromTablesAndDl($);
  const tableDlCount = countItems(tableDl);
  if (tableDl.length > 0) {
    candidates.push({ strategy: "table-dl", sections: tableDl, score: tableDlCount * 2 + 6 });
  }
  const htmlDom = extractFromHtmlDom($);
  const htmlDomCount = countItems(htmlDom);
  if (htmlDom.length > 0) {
    candidates.push({ strategy: "html-dom", sections: htmlDom, score: htmlDomCount * 1.8 + 4 });
  }
  const { sections: regexSections, rawLines } = extractFromRegexLines($);
  const regexCount = countItems(regexSections);
  if (regexSections.length > 0) {
    candidates.push({ strategy: "regex-lines", sections: regexSections, score: regexCount * 1.3 });
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const diagnostics = {
    redirects: [],
    counts: {
      jsonLdBlocks: jsonLdRes.blockCount,
      jsonLdItems: jsonLdCount,
      embeddedJsonItems: embeddedCount,
      tableDlItems: tableDlCount,
      htmlDomItems: htmlDomCount,
      regexItems: regexCount,
      pdfLinks: pdfLinks.length,
      menuLinks: menuLinks.length
    },
    steps: [
      {
        stage: "Analiza HTML",
        detail: `Tytu\u0142: "${pageTitle || "brak"}" \xB7 JSON-LD: ${jsonLdRes.blockCount} blok\xF3w (${jsonLdCount} poz.), embedded JSON: ${embeddedCount}, tabele/dl: ${tableDlCount}, HTML/CSS: ${htmlDomCount}, regex: ${regexCount}, PDF: ${pdfLinks.length}, podstrony /menu: ${menuLinks.length}`,
        status: best || pdfLinks.length > 0 ? "ok" : "warn"
      }
    ]
  };
  if (!best && pdfLinks.length > 0) {
    return {
      ok: true,
      sourceUrl: pageUrl,
      finalUrl: pageUrl,
      pageTitle,
      strategy: "pdf-only",
      strategyLabel: STRATEGY_LABELS["pdf-only"],
      confidence: "medium",
      totalItems: 0,
      sections: [],
      pdfLinks,
      rawLines,
      discoveredMenuLinks: menuLinks,
      warning: "Ta restauracja udost\u0119pnia menu w pliku PDF. Otw\xF3rz link poni\u017Cej.",
      isJsRenderedLikely,
      diagnostics
    };
  }
  if (!best) {
    diagnostics.failureCode = isJsRenderedLikely ? "empty_spa" : "no_items";
    diagnostics.steps.push({
      stage: "Brak pozycji",
      detail: isJsRenderedLikely ? "Wykryto pusty kontener SPA (#root/#app/#__next) \u2014 tre\u015B\u0107 renderowana przez JS po stronie przegl\u0105darki." : "\u017Badna ze strategii (JSON-LD, embedded JSON, tabele/dl, HTML/CSS, regex) nie znalaz\u0142a pozycji z cenami.",
      status: "warn"
    });
    return {
      ok: true,
      sourceUrl: pageUrl,
      finalUrl: pageUrl,
      pageTitle,
      strategy: "none",
      strategyLabel: STRATEGY_LABELS.none,
      confidence: "none",
      totalItems: 0,
      sections: [],
      pdfLinks,
      rawLines,
      discoveredMenuLinks: menuLinks,
      warning: isJsRenderedLikely ? "Strona \u0142aduje tre\u015B\u0107 dynamicznie w JavaScript (SPA), dlatego parser HTML nie zobaczy\u0142 pozycji menu." : "Nie znaleziono pozycji menu z cenami w kodzie HTML tej strony.",
      isJsRenderedLikely,
      diagnostics
    };
  }
  const totalItems = countItems(best.sections);
  const confidence = computeConfidence(best.strategy, best.sections);
  diagnostics.steps.push({
    stage: "Wybrana strategia",
    detail: `${STRATEGY_LABELS[best.strategy]} (${totalItems} poz., pewno\u015B\u0107: ${confidence})`,
    status: "ok"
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
    diagnostics
  };
}
async function fetchAndParseMenu(rawUrl) {
  const startedAt = Date.now();
  let fetchedPages = 0;
  const collectedSteps = [];
  let redirects = [];
  let httpStatus;
  let contentType;
  let htmlBytes;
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
        stage: "Analiza PDF",
        detail: `Wykryto bezpo\u015Bredni plik PDF: ${mainPage.finalUrl} \u2014 pr\xF3buj\u0119 odczyta\u0107 tekst...`,
        status: "ok",
        elapsedMs: Date.now() - startedAt
      });
      const pdfParsed = await fetchAndParsePdfMenu(mainPage.finalUrl, rawUrl, "PDF menu (tekst)");
      collectedSteps.push({
        stage: "Wynik PDF",
        detail: pdfParsed.note,
        status: pdfParsed.ok ? "ok" : "warn",
        elapsedMs: Date.now() - startedAt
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
            steps: collectedSteps
          }
        };
      }
      return {
        ok: true,
        sourceUrl: rawUrl,
        finalUrl: mainPage.finalUrl,
        strategy: "pdf-only",
        strategyLabel: STRATEGY_LABELS["pdf-only"],
        confidence: "medium",
        totalItems: 0,
        sections: [],
        pdfLinks: [{ label: "Otw\xF3rz menu PDF", url: mainPage.finalUrl }],
        rawLines: [],
        discoveredMenuLinks: [],
        warning: pdfParsed.note || "Podany adres prowadzi bezpo\u015Brednio do pliku PDF z menu.",
        fetchedPages,
        parseTimeMs: Date.now() - startedAt,
        diagnostics: {
          httpStatus,
          contentType,
          htmlBytes: 0,
          redirects,
          steps: collectedSteps
        }
      };
    }
    if (isHeyzineUrl(mainPage.finalUrl)) {
      const pdfUrls = extractHeyzinePdfUrls(mainPage.html);
      if (pdfUrls.length > 0) {
        collectedSteps.push({
          stage: "Wykryto Heyzine",
          detail: `Znaleziono oryginalny PDF flipbooka: ${pdfUrls[0]}`,
          status: "ok",
          elapsedMs: Date.now() - startedAt
        });
        const pdfParsed = await fetchAndParsePdfMenu(
          pdfUrls[0],
          rawUrl,
          "Heyzine Flipbook \u2192 PDF"
        );
        collectedSteps.push({
          stage: "Wynik PDF",
          detail: pdfParsed.note,
          status: pdfParsed.ok ? "ok" : "warn",
          elapsedMs: Date.now() - startedAt
        });
        if (pdfParsed.result) {
          return {
            ...pdfParsed.result,
            pdfLinks: [
              { label: "Otw\xF3rz oryginalny PDF", url: pdfUrls[0] },
              { label: "Otw\xF3rz flipbook (Heyzine)", url: mainPage.finalUrl }
            ],
            fetchedPages,
            parseTimeMs: Date.now() - startedAt,
            diagnostics: {
              httpStatus,
              contentType,
              htmlBytes,
              redirects,
              steps: collectedSteps
            }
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
    const flipbookMap = /* @__PURE__ */ new Map();
    for (const fb of extractExternalFlipbookUrls(mainPage.html, mainPage.finalUrl)) {
      flipbookMap.set(fb.url, fb);
    }
    if (isChoiceQrHtml(mainPage.html)) {
      const choiceResult = await tryFetchChoiceQrMenu(mainPage.finalUrl, mainPage.html, collectedSteps, startedAt);
      if (choiceResult && choiceResult.totalItems > bestResult.totalItems) {
        bestResult = {
          ...choiceResult,
          sourceUrl: rawUrl,
          finalUrl: mainPage.finalUrl,
          discoveredMenuLinks: bestResult.discoveredMenuLinks
        };
        fetchedPages += 1;
      }
    }
    const hasExplicitMenuPdf = bestResult.pdfLinks.some(
      (pdf) => /\b(menu|karta|cennik|breakfast|śniadan|alkohol|drinks)\b/i.test(`${pdf.label} ${pdf.url}`)
    );
    const shouldFollowSubpage = bestResult.discoveredMenuLinks.length > 0 && !hasExplicitMenuPdf && (bestResult.totalItems < 6 || bestResult.confidence === "low" || bestResult.confidence === "none");
    if (shouldFollowSubpage) {
      const allPdfLinks = /* @__PURE__ */ new Map();
      for (const pdf of bestResult.pdfLinks) allPdfLinks.set(pdf.url, pdf);
      const candidatesToTry = bestResult.discoveredMenuLinks.slice(0, 2);
      for (const link of candidatesToTry) {
        collectedSteps.push({
          stage: "Podstrona /menu",
          detail: `Sprawdzam wykryty link: ${link.url}`,
          status: "ok",
          elapsedMs: Date.now() - startedAt
        });
        try {
          const subPage = await safeFetchHtml(link.url);
          fetchedPages += 1;
          if (subPage.isPdf) {
            allPdfLinks.set(subPage.finalUrl, {
              label: link.label || "Menu PDF",
              url: subPage.finalUrl
            });
            collectedSteps.push({
              stage: "Podstrona PDF",
              detail: `Znaleziono plik PDF: ${subPage.finalUrl}`,
              status: "ok",
              elapsedMs: Date.now() - startedAt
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
                discoveredMenuLinks: bestResult.discoveredMenuLinks
              };
            }
          }
          if (subParsed.totalItems > bestResult.totalItems || subParsed.totalItems >= 3 && bestResult.confidence === "none") {
            bestResult = {
              ...subParsed,
              sourceUrl: rawUrl,
              finalUrl: mainPage.finalUrl,
              menuPageUrl: subPage.finalUrl,
              discoveredMenuLinks: bestResult.discoveredMenuLinks
            };
          }
          if (bestResult.confidence === "high" && bestResult.totalItems >= 8) {
            break;
          }
        } catch (subErr) {
          collectedSteps.push({
            stage: "Podstrona b\u0142\u0105d",
            detail: `Nie uda\u0142o si\u0119 pobra\u0107 ${link.url}: ${subErr instanceof Error ? subErr.message : "b\u0142\u0105d"}`,
            status: "warn",
            elapsedMs: Date.now() - startedAt
          });
        }
      }
      bestResult.pdfLinks = Array.from(allPdfLinks.values()).slice(0, 6);
    }
    if (bestResult.totalItems < 6 && flipbookMap.size > 0) {
      const fbList = Array.from(flipbookMap.values());
      const firstFb = fbList[0];
      collectedSteps.push({
        stage: "Wykryto Heyzine",
        detail: `Sprawdzam flipbook menu: ${firstFb.url}`,
        status: "ok",
        elapsedMs: Date.now() - startedAt
      });
      try {
        const hzPage = await safeFetchHtml(firstFb.url, { timeoutMs: 8e3 });
        fetchedPages += 1;
        const pdfUrls = extractHeyzinePdfUrls(hzPage.html);
        if (pdfUrls.length > 0) {
          collectedSteps.push({
            stage: "Heyzine PDF",
            detail: `Znaleziono oryginalny plik PDF: ${pdfUrls[0]}`,
            status: "ok",
            elapsedMs: Date.now() - startedAt
          });
          const pdfParsed = await fetchAndParsePdfMenu(
            pdfUrls[0],
            rawUrl,
            "Heyzine Flipbook \u2192 PDF"
          );
          collectedSteps.push({
            stage: "Wynik PDF",
            detail: pdfParsed.note,
            status: pdfParsed.ok ? "ok" : "warn",
            elapsedMs: Date.now() - startedAt
          });
          if (pdfParsed.result && pdfParsed.result.totalItems > bestResult.totalItems) {
            bestResult = {
              ...pdfParsed.result,
              sourceUrl: rawUrl,
              finalUrl: mainPage.finalUrl,
              menuPageUrl: firstFb.url,
              pdfLinks: [
                { label: "Otw\xF3rz oryginalny PDF", url: pdfUrls[0] },
                ...fbList.slice(0, 2)
              ],
              discoveredMenuLinks: bestResult.discoveredMenuLinks
            };
          } else {
            bestResult.pdfLinks = [
              { label: "Otw\xF3rz oryginalny PDF", url: pdfUrls[0] },
              ...fbList.slice(0, 2),
              ...bestResult.pdfLinks
            ].slice(0, 6);
          }
        }
      } catch (hzErr) {
        collectedSteps.push({
          stage: "Heyzine b\u0142\u0105d",
          detail: `Nie uda\u0142o si\u0119 pobra\u0107 flipbooka: ${hzErr instanceof Error ? hzErr.message : "b\u0142\u0105d"}`,
          status: "warn",
          elapsedMs: Date.now() - startedAt
        });
      }
    }
    if (bestResult.totalItems === 0 && bestResult.pdfLinks.length > 0) {
      const firstPdf = bestResult.pdfLinks.find((p) => /\.pdf(\?|$)/i.test(p.url));
      if (firstPdf) {
        collectedSteps.push({
          stage: "Analiza PDF",
          detail: `Pr\xF3buj\u0119 odczyta\u0107 tekst z PDF: ${firstPdf.url}`,
          status: "ok",
          elapsedMs: Date.now() - startedAt
        });
        const pdfParsed = await fetchAndParsePdfMenu(firstPdf.url, rawUrl, "PDF menu (tekst)");
        collectedSteps.push({
          stage: "Wynik PDF",
          detail: pdfParsed.note,
          status: pdfParsed.ok ? "ok" : "warn",
          elapsedMs: Date.now() - startedAt
        });
        if (pdfParsed.result) {
          bestResult = {
            ...pdfParsed.result,
            sourceUrl: rawUrl,
            finalUrl: mainPage.finalUrl,
            pdfLinks: bestResult.pdfLinks,
            discoveredMenuLinks: bestResult.discoveredMenuLinks
          };
        } else {
          bestResult.strategy = "pdf-only";
          bestResult.strategyLabel = STRATEGY_LABELS["pdf-only"];
          bestResult.confidence = "medium";
          bestResult.warning = "Menu jest udost\u0119pniane w pliku PDF. Otw\xF3rz link poni\u017Cej.";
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
        steps: collectedSteps
      }
    };
  } catch (err) {
    if (err instanceof SafeFetchError) {
      if ((err.failureCode === "timeout" || err.failureCode === "network" || err.failureCode === "dns") && rawUrl) {
        const subFallback = await tryMenuSubdomainFallback(rawUrl, [...collectedSteps, ...err.steps], startedAt);
        if (subFallback) {
          return subFallback;
        }
      }
      return {
        ok: false,
        sourceUrl: rawUrl,
        finalUrl: err.finalUrl || rawUrl,
        strategy: "none",
        strategyLabel: STRATEGY_LABELS.none,
        confidence: "none",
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
          steps: [...collectedSteps, ...err.steps]
        }
      };
    }
    const message = err instanceof Error ? err.message : "Nie uda\u0142o si\u0119 pobra\u0107 strony restauracji.";
    return {
      ok: false,
      sourceUrl: rawUrl,
      finalUrl: rawUrl,
      strategy: "none",
      strategyLabel: STRATEGY_LABELS.none,
      confidence: "none",
      totalItems: 0,
      sections: [],
      pdfLinks: [],
      rawLines: [],
      discoveredMenuLinks: [],
      error: message,
      fetchedPages,
      parseTimeMs: Date.now() - startedAt,
      diagnostics: {
        failureCode: "network",
        redirects,
        steps: [
          ...collectedSteps,
          {
            stage: "Nieoczekiwany b\u0142\u0105d",
            detail: message,
            status: "error",
            elapsedMs: Date.now() - startedAt
          }
        ]
      }
    };
  }
}
function isNoiseComponentLine(text) {
  if (!text || text.length < 2 || text.length > 130) return true;
  if (NOISE_PHRASES_REGEX.test(text)) return true;
  if (/^(zamów|udostępnij|kopiuj link|menu|powrót|zobacz|kup|dodaj|facebook|instagram|whatsapp|share)/i.test(text)) {
    return true;
  }
  return false;
}
function parseItemDetailsFromHtml(html, pageUrl) {
  const $ = cheerio.load(html);
  const components = [];
  const seen = /* @__PURE__ */ new Set();
  const addComponent = (raw) => {
    const normalized = raw.replace(
      /([a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ)])(\d{1,3}\s?(?:szt\.?|g|kg|ml|l|cm)\b)/g,
      "$1 \u2014 $2"
    );
    const cleaned = cleanText(normalized);
    if (isNoiseComponentLine(cleaned)) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    components.push(cleaned);
  };
  let description;
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html();
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      const visit = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(visit);
          return;
        }
        const obj = node;
        const t = String(obj["@type"] || "").toLowerCase();
        if (t.includes("menuitem") || t.includes("recipe") || t.includes("product")) {
          if (!description && typeof obj.description === "string") {
            const d = cleanText(obj.description.replace(/<[^>]+>/g, " "));
            if (d && d.length >= 6 && d.length <= 420 && !NOISE_PHRASES_REGEX.test(d)) {
              description = d;
            }
          }
          if (Array.isArray(obj.recipeIngredient)) {
            for (const ing of obj.recipeIngredient) {
              if (typeof ing === "string") addComponent(ing);
            }
          }
        }
        if (obj["@graph"]) visit(obj["@graph"]);
      };
      visit(data);
    } catch {
    }
  });
  $("script, style, noscript, svg, nav, footer, header, form").remove();
  const root = $('main, article, [role="main"]').first();
  const scope = root.length ? root : $("body");
  scope.find("h1, h2, h3, h4, h5, p, strong, div").each((_, el) => {
    const node = $(el);
    if (node.children().length > 0) return;
    const txt = cleanText(node.text()).replace(/:$/, "");
    if (!/^(skład|składniki|w zestawie|zawartość|opis|ingredients|what'?s included|contents)$/i.test(txt)) {
      return;
    }
    let container = node.next();
    if (!container.length) container = node.parent().next();
    if (!container.length) container = node.parent();
    const listItems = container.find("li").toArray();
    if (listItems.length > 0) {
      for (const li of listItems) {
        addComponent($(li).text());
      }
      return;
    }
    const rowChildren = container.children().toArray();
    if (rowChildren.length >= 1) {
      for (const row of rowChildren) {
        const sub = $(row).children().toArray().map((c) => cleanText($(c).text())).filter(Boolean);
        if (sub.length === 2 && sub[1].length <= 24) {
          addComponent(`${sub[0]} \u2014 ${sub[1]}`);
        } else {
          const rowText = cleanText($(row).text());
          if (rowText.length <= 120) addComponent(rowText);
        }
      }
    }
    let sib = node.next();
    for (let i = 0; i < 15 && sib.length; i++) {
      const sibTag = (sib.prop("tagName") || "").toString().toLowerCase();
      if (/^h[1-6]$/.test(sibTag)) break;
      const sibSub = sib.children().toArray().map((c) => cleanText($(c).text())).filter(Boolean);
      if (sibSub.length === 2 && sibSub[1].length <= 24) {
        addComponent(`${sibSub[0]} \u2014 ${sibSub[1]}`);
      } else {
        const t = cleanText(sib.text());
        if (t && !/^(zamów|udostępnij|kopiuj)/i.test(t) && t.length <= 120) {
          addComponent(t);
        }
      }
      sib = sib.next();
    }
  });
  if (components.length === 0) {
    scope.find("ul li").each((_, li) => {
      if (components.length < 18) addComponent($(li).text());
    });
  }
  if (!description) {
    const metaDesc = cleanText($('meta[name="description"]').attr("content") || "");
    const bestPara = scope.find("p").toArray().map((p) => cleanText($(p).text())).find((t) => t.length >= 12 && t.length <= 360 && !isNoiseComponentLine(t) && !PRICE_ONLY_REGEX.test(t));
    description = bestPara || (metaDesc && metaDesc.length >= 12 ? metaDesc : void 0);
  }
  const combinedText = `${description || ""} ${components.join(" ")}`;
  return {
    ok: true,
    url: pageUrl,
    description,
    components: components.slice(0, 24),
    tags: detectDietTags(combinedText)
  };
}
async function fetchAndParseItemDetails(rawUrl) {
  const startedAt = Date.now();
  try {
    const page = await safeFetchHtml(rawUrl);
    if (page.isPdf) {
      return {
        ok: true,
        url: page.finalUrl,
        description: "Szczeg\xF3\u0142y tej pozycji znajduj\u0105 si\u0119 w pliku PDF.",
        components: [],
        tags: [],
        parseTimeMs: Date.now() - startedAt
      };
    }
    const parsed = parseItemDetailsFromHtml(page.html, page.finalUrl);
    return {
      ...parsed,
      parseTimeMs: Date.now() - startedAt
    };
  } catch (err) {
    return {
      ok: false,
      url: rawUrl,
      components: [],
      tags: [],
      error: err instanceof Error ? err.message : "Nie uda\u0142o si\u0119 pobra\u0107 opisu pozycji.",
      parseTimeMs: Date.now() - startedAt
    };
  }
}
function getApexDomain(hostname) {
  const clean = hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join(".");
  if (/^(com|net|org|edu|gov|info|co|waw|krakow|poznan|wroc|gda)\.(pl|uk|au|jp|br)$/i.test(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}
function isChoiceQrHtml(html) {
  return /cdn-media\.choiceqr\.com|cdn-clients\.choiceqr\.com/i.test(html) || html.includes("__NEXT_DATA__") && html.includes('"areaSwitcher"') && html.includes('"place"');
}
function splitChoiceQrComponents(desc) {
  const lines = desc.split(/\r?\n/).map((l) => l.replace(/^\s*[*•·\-–—]\s*/, "").trim()).filter((l) => l.length >= 2 && l.length <= 160);
  if (lines.length >= 2) {
    const mod10 = lines.length % 10;
    const mod100 = lines.length % 100;
    const word = mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? "pozycje" : "pozycji";
    return {
      description: lines.length <= 3 ? lines.join(", ") : `${lines.length} ${word} w sk\u0142adzie`,
      components: lines
    };
  }
  const single = cleanText(desc);
  return {
    description: single || void 0,
    components: []
  };
}
function inferChoiceQrSectionTitle(name) {
  const n = name.toLowerCase();
  if (/sylwestr|świąt|promocj|nowoś|special/i.test(n)) return "Oferta specjalna";
  if (/zestaw|\bset\b|box|combo|dla dwojga/i.test(n)) return "Zestawy";
  if (/futomak/i.test(n)) return "Futomaki";
  if (/uramak|california|philadelphia/i.test(n)) return "Uramaki";
  if (/hosomak/i.test(n)) return "Hosomaki";
  if (/nigiri|sashimi|gunkan|tataki/i.test(n)) return "Nigiri i Sashimi";
  if (/sushi burger|burger|sushi dog|bowl|poke|tatar/i.test(n)) return "Burgery i specja\u0142y";
  if (/gyoza|spring roll|tempur|krewetk|kalmar|shimeji|przystawk|edamame|kimchi|wakame/i.test(n)) return "Przystawki i ciep\u0142e";
  if (/zup|ramen|udon|bulion|tom yum|miso/i.test(n)) return "Zupy i dania ciep\u0142e";
  if (/deser|lody|ciast|mochi|sernik|tiramisu/i.test(n)) return "Desery";
  if (/napój|napoje|kombucha|woda|sok|cola|lemoniad|herbata|kawa|piwo|wino|matcha|fanta|sprite/i.test(n)) return "Napoje";
  if (/sos|wasabi|imbir|pałeczk|dodatk|teriyaki|mayo|sojow/i.test(n)) return "Sosy i dodatki";
  if (/pizza|margherita|calzone/i.test(n)) return "Pizza";
  if (/makaron|pasta|spaghetti|tagliatelle|lasagne|risotto/i.test(n)) return "Makarony i Risotto";
  return "Pozosta\u0142e dania";
}
function formatNumericPrice(value, currency = "PLN") {
  const numStr = Number.isInteger(value) ? String(value) : value.toFixed(2).replace(".", ",");
  const code = currency.toUpperCase();
  if (code === "PLN") return `${numStr} z\u0142`;
  if (code === "EUR") return `${numStr} \u20AC`;
  if (code === "GBP") return `\xA3${numStr}`;
  if (code === "USD") return `$${numStr}`;
  return `${numStr} ${code}`;
}
function parseChoiceQrMenuJson(payload, pageUrl, currencyHint = "PLN") {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload;
  if (!Array.isArray(obj.menu) || obj.menu.length === 0) return null;
  const categoryMap = /* @__PURE__ */ new Map();
  if (Array.isArray(obj.categories)) {
    for (const cat of obj.categories) {
      if (!cat || !cat._id) continue;
      const label = cleanText(
        cat.i18n?.pl?.name || cat.i18n?.en?.name || cat.name || ""
      );
      if (label) categoryMap.set(cat._id, label);
    }
  }
  const sectionBuckets = /* @__PURE__ */ new Map();
  const seenItems = /* @__PURE__ */ new Set();
  let totalItems = 0;
  for (const raw of obj.menu) {
    if (!raw || raw.active === false) continue;
    const localized = raw.i18n?.pl || raw.i18n?.en || Object.values(raw.i18n || {})[0];
    const name = cleanText(localized?.name || raw.name || "");
    if (!name || name.length < 2) continue;
    const rawDesc = typeof localized?.description === "string" ? localized.description : typeof raw.description === "string" ? raw.description : "";
    const { description, components } = splitChoiceQrComponents(rawDesc);
    const priceMinor = typeof raw.price === "number" && Number.isFinite(raw.price) ? raw.price : void 0;
    const priceMajor = priceMinor !== void 0 && priceMinor > 0 ? priceMinor / 100 : void 0;
    const priceStr = priceMajor !== void 0 ? formatNumericPrice(priceMajor, currencyHint) : void 0;
    const dedupeKey = `${name.toLowerCase()}|${priceStr || ""}`;
    if (seenItems.has(dedupeKey)) continue;
    seenItems.add(dedupeKey);
    const labelText = (raw.menuLabels || []).map((l) => `${l?.name || ""} ${l?.type || ""}`).join(" ");
    const tags = detectDietTags(`${name} ${rawDesc} ${labelText}`);
    const sectionTitle = raw.category && categoryMap.get(raw.category) || inferChoiceQrSectionTitle(name);
    const arr = sectionBuckets.get(sectionTitle) || [];
    arr.push({
      name,
      description,
      components: components.length > 0 ? components : void 0,
      price: priceStr,
      priceNumeric: priceMajor,
      currency: priceMajor !== void 0 ? currencyHint : void 0,
      tags
    });
    sectionBuckets.set(sectionTitle, arr);
    totalItems += 1;
  }
  if (totalItems === 0) return null;
  const PREFERRED_ORDER = [
    "Oferta specjalna",
    "Zestawy",
    "Futomaki",
    "Uramaki",
    "Hosomaki",
    "Nigiri i Sashimi",
    "Burgery i specja\u0142y",
    "Pizza",
    "Makarony i Risotto",
    "Przystawki i ciep\u0142e",
    "Zupy i dania ciep\u0142e",
    "Desery",
    "Napoje",
    "Sosy i dodatki",
    "Pozosta\u0142e dania"
  ];
  const sections = Array.from(sectionBuckets.entries()).sort(([a], [b]) => {
    const ia = PREFERRED_ORDER.indexOf(a);
    const ib = PREFERRED_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b, "pl");
  }).map(([title, items]) => ({ title, items }));
  return {
    ok: true,
    sourceUrl: pageUrl,
    finalUrl: pageUrl,
    menuPageUrl: pageUrl,
    strategy: "embedded-json",
    strategyLabel: "ChoiceQR API (menu JSON)",
    confidence: "high",
    currency: currencyHint,
    totalItems,
    sections,
    pdfLinks: [],
    rawLines: [],
    discoveredMenuLinks: [],
    fetchedPages: 0,
    parseTimeMs: 0
  };
}
function extractCurrencyFromChoiceQrHtml(html) {
  const match = html.match(/"currency"\s*:\s*"([A-Z]{3})"/);
  return match?.[1] || "PLN";
}
async function tryFetchChoiceQrMenu(pageUrl, pageHtml, collectedSteps, startedAt) {
  let apiUrl;
  try {
    const u = new URL(pageUrl);
    apiUrl = `${u.origin}/api/public/menu/full`;
  } catch {
    return null;
  }
  collectedSteps.push({
    stage: "Wykryto ChoiceQR",
    detail: `Pobieram pe\u0142ne menu JSON: ${apiUrl}`,
    status: "ok",
    elapsedMs: Date.now() - startedAt
  });
  try {
    const res = await safeFetchHtml(apiUrl, { allowJson: true, timeoutMs: 8e3 });
    const payload = JSON.parse(res.html);
    const currencyHint = extractCurrencyFromChoiceQrHtml(pageHtml);
    const parsed = parseChoiceQrMenuJson(payload, pageUrl, currencyHint);
    if (parsed) {
      collectedSteps.push({
        stage: "ChoiceQR API",
        detail: `Wyekstrahowano ${parsed.totalItems} pozycji w ${parsed.sections.length} kategoriach`,
        status: "ok",
        elapsedMs: Date.now() - startedAt
      });
      return parsed;
    }
    collectedSteps.push({
      stage: "ChoiceQR API",
      detail: "API odpowiedzia\u0142o, ale lista pozycji menu jest pusta",
      status: "warn",
      elapsedMs: Date.now() - startedAt
    });
    return null;
  } catch (err) {
    collectedSteps.push({
      stage: "ChoiceQR API",
      detail: `Nie uda\u0142o si\u0119 pobra\u0107 ${apiUrl}: ${err instanceof Error ? err.message : "b\u0142\u0105d"}`,
      status: "warn",
      elapsedMs: Date.now() - startedAt
    });
    return null;
  }
}
async function tryMenuSubdomainFallback(rawUrl, priorSteps, startedAt) {
  let parsedUrl;
  try {
    parsedUrl = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  } catch {
    return null;
  }
  const apex = getApexDomain(parsedUrl.hostname);
  if (!apex || !apex.includes(".")) return null;
  const candidates = [`https://menu.${apex}/`, `https://karta.${apex}/`].filter((candidate) => {
    try {
      return new URL(candidate).hostname !== parsedUrl.hostname.toLowerCase();
    } catch {
      return false;
    }
  });
  for (const candidate of candidates) {
    const stepLog = {
      stage: "Fallback subdomeny",
      detail: `G\u0142\xF3wna domena nie odpowiedzia\u0142a \u2014 sprawdzam ${candidate}`,
      status: "ok",
      elapsedMs: Date.now() - startedAt
    };
    priorSteps.push(stepLog);
    try {
      const subPage = await safeFetchHtml(candidate, { timeoutMs: 6e3 });
      if (subPage.isPdf) {
        return {
          ok: true,
          sourceUrl: rawUrl,
          finalUrl: subPage.finalUrl,
          menuPageUrl: subPage.finalUrl,
          strategy: "pdf-only",
          strategyLabel: STRATEGY_LABELS["pdf-only"],
          confidence: "medium",
          totalItems: 0,
          sections: [],
          pdfLinks: [{ label: "Otw\xF3rz menu PDF", url: subPage.finalUrl }],
          rawLines: [],
          discoveredMenuLinks: [],
          fetchedPages: 1,
          parseTimeMs: Date.now() - startedAt,
          diagnostics: {
            httpStatus: subPage.status,
            contentType: subPage.contentType,
            redirects: subPage.redirects,
            steps: [...priorSteps, ...subPage.steps]
          }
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
            steps: stepsCombined
          }
        };
      }
    } catch {
      priorSteps.push({
        stage: "Fallback subdomeny",
        detail: `Subdomena ${candidate} nie odpowiedzia\u0142a lub nie istnieje`,
        status: "warn",
        elapsedMs: Date.now() - startedAt
      });
    }
  }
  return null;
}

// server.ts
var __dirname = path.dirname(fileURLToPath(import.meta.url));
var PORT = Number(process.env.PORT || 3e3);
var isProduction = process.env.NODE_ENV === "production";
var CACHE_TTL_MS = 5 * 60 * 1e3;
var CACHE_MAX = 80;
var menuCache = /* @__PURE__ */ new Map();
function getCachedMenu(key) {
  const entry = menuCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    menuCache.delete(key);
    return null;
  }
  return entry.data;
}
function setCachedMenu(key, data) {
  if (menuCache.size >= CACHE_MAX) {
    const oldestKey = menuCache.keys().next().value;
    if (oldestKey) menuCache.delete(oldestKey);
  }
  menuCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data });
}
var ITEM_CACHE_MAX = 160;
var itemCache = /* @__PURE__ */ new Map();
function getCachedItem(key) {
  const entry = itemCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    itemCache.delete(key);
    return null;
  }
  return entry.data;
}
function setCachedItem(key, data) {
  if (itemCache.size >= ITEM_CACHE_MAX) {
    const oldestKey = itemCache.keys().next().value;
    if (oldestKey) itemCache.delete(oldestKey);
  }
  itemCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data });
}
async function startServer() {
  const app = express();
  app.use(express.json({ limit: "32kb" }));
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.post("/api/parse-menu", async (req, res) => {
    const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    const skipCache = req.body?.refresh === true;
    const normalized = normalizeInputUrl(rawUrl);
    if (!normalized) {
      res.status(400).json({
        ok: false,
        error: "Podaj poprawny publiczny adres strony (np. https://example.com)."
      });
      return;
    }
    const cacheKey = normalized.toString();
    if (!skipCache) {
      const cached = getCachedMenu(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }
    }
    const result = await fetchAndParseMenu(cacheKey);
    if (result.ok) {
      setCachedMenu(cacheKey, result);
    }
    res.status(result.ok ? 200 : 502).json(result);
  });
  app.post("/api/parse-item-details", async (req, res) => {
    const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    const normalized = normalizeInputUrl(rawUrl);
    if (!normalized) {
      res.status(400).json({
        ok: false,
        url: rawUrl,
        components: [],
        tags: [],
        error: "Nieprawid\u0142owy adres URL pozycji menu.",
        parseTimeMs: 0
      });
      return;
    }
    const cacheKey = normalized.toString();
    const cached = getCachedItem(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }
    const result = await fetchAndParseItemDetails(cacheKey);
    if (result.ok) {
      setCachedItem(cacheKey, result);
    }
    res.status(result.ok ? 200 : 502).json(result);
  });
  app.post("/api/parse-html", express.json({ limit: "2mb" }), (req, res) => {
    const startedAt = Date.now();
    const rawHtml = typeof req.body?.html === "string" ? req.body.html : "";
    const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    if (rawHtml.trim().length < 20) {
      res.status(400).json({
        ok: false,
        error: "Wklej pe\u0142niejszy kod HTML strony (minimum 20 znak\xF3w)."
      });
      return;
    }
    const normalized = rawUrl ? normalizeInputUrl(rawUrl) : null;
    const baseUrl = normalized ? normalized.toString() : "https://wklejony-html.local/";
    const parsed = parseMenuFromHtml(rawHtml, baseUrl);
    const parseTimeMs = Date.now() - startedAt;
    const result = {
      ...parsed,
      ok: true,
      fetchedPages: 0,
      parseTimeMs,
      diagnostics: {
        ...parsed.diagnostics,
        redirects: [],
        htmlBytes: Buffer.byteLength(rawHtml, "utf8"),
        steps: [
          {
            stage: "Tryb offline (wklejony HTML)",
            detail: `Przetworzono lokalnie bez pobierania z sieci (${(Buffer.byteLength(rawHtml, "utf8") / 1024).toFixed(1)} KB)`,
            status: "ok",
            elapsedMs: 0
          },
          ...parsed.diagnostics?.steps || []
        ]
      }
    };
    res.json(result);
  });
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const disableHmr = process.env.DISABLE_HMR === "true" || Boolean(process.env.K_SERVICE);
    if (disableHmr) {
      process.env.DISABLE_HMR = "true";
      app.get("/@vite/client", (_req, res) => {
        res.type("application/javascript").send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url) { return url; }
export function createHotContext() {
  return {
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
    data: {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...disableHmr ? { hmr: false, ws: false } : {}
      },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`MenuMapa server listening on http://localhost:${PORT}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
