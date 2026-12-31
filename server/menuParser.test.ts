import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectDietTags,
  getApexDomain,
  isChoiceQrHtml,
  parseChoiceQrMenuJson,
  parseItemDetailsFromHtml,
  parseMenuFromHtml,
} from './menuParser';
import {
  extractExternalFlipbookUrls,
  extractHeyzinePdfUrls,
  parsePdfMenuLines,
} from './pdfMenuParser';

test('extracts Schema.org JSON-LD restaurant menu with sections and prices', () => {
  const html = `
    <html><head>
      <title>Trattoria Bella</title>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "Restaurant",
        "name": "Trattoria Bella",
        "hasMenu": {
          "@type": "Menu",
          "hasMenuSection": [
            {
              "@type": "MenuSection",
              "name": "Pizza",
              "hasMenuItem": [
                {
                  "@type": "MenuItem",
                  "name": "Margherita",
                  "description": "Sos pomidorowy, mozzarella fior di latte, bazylia (wege)",
                  "offers": { "@type": "Offer", "price": "38.50", "priceCurrency": "PLN" }
                },
                {
                  "@type": "MenuItem",
                  "name": "Diavola",
                  "description": "Salami pikantne, chili, mozzarella",
                  "offers": { "@type": "Offer", "price": "44", "priceCurrency": "PLN" }
                },
                {
                  "@type": "MenuItem",
                  "name": "Marinara",
                  "description": "Pomidory San Marzano, czosnek, oregano (vegan)",
                  "offers": { "@type": "Offer", "price": "32", "priceCurrency": "PLN" }
                }
              ]
            }
          ]
        }
      }
      </script>
    </head><body><h1>Trattoria Bella</h1></body></html>
  `;

  const result = parseMenuFromHtml(html, 'https://trattoriabella.pl/');
  assert.equal(result.strategy, 'json-ld');
  assert.equal(result.confidence, 'high');
  assert.equal(result.totalItems, 3);
  assert.equal(result.currency, 'PLN');
  assert.equal(result.sections[0].title, 'Pizza');
  assert.equal(result.sections[0].items[0].price, '38,50 zł');
  assert.deepEqual(result.sections[0].items[0].tags, ['veg']);
  assert.deepEqual(result.sections[0].items[1].tags, ['spicy']);
  assert.deepEqual(result.sections[0].items[2].tags, ['vegan']);
});

test('extracts BeautifulSoup-style HTML DOM menu cards and ignores footer noise', () => {
  const html = `
    <html><body>
      <main>
        <h2>Burgery</h2>
        <div class="menu-item">
          <h3 class="menu-item__name">Klasyk Wołowy</h3>
          <p class="menu-item__desc">Wołowina 180g, cheddar, pikle, sos autorski</p>
          <span class="menu-item__price">39 zł</span>
        </div>
        <div class="menu-item">
          <h3 class="menu-item__name">Vege Halloumi</h3>
          <p class="menu-item__desc">Grillowany ser halloumi, rukola, konfitura z cebuli (wege)</p>
          <span class="menu-item__price">36,90 zł</span>
        </div>
        <div class="menu-item">
          <h3 class="menu-item__name">Chili Smash</h3>
          <p class="menu-item__desc">Podwójna wołowina, jalapeno, ostre mayo</p>
          <span class="menu-item__price">45 PLN</span>
        </div>
        <div class="menu-item">
          <h3 class="menu-item__name">Frytki belgijskie</h3>
          <p class="menu-item__desc">Duża porcja z solą morską (bezglutenowe)</p>
          <span class="menu-item__price">18 zł</span>
        </div>
      </main>
      <footer>
        <p>Polityka prywatności · tel. 500 600 700 · Copyright 2026</p>
      </footer>
    </body></html>
  `;

  const result = parseMenuFromHtml(html, 'https://burgerownia.pl/menu');
  assert.equal(result.strategy, 'html-dom');
  assert.equal(result.totalItems, 4);
  assert.equal(result.sections[0].title, 'Burgery');
  assert.equal(result.sections[0].items[1].price, '36,90 zł');
  assert.equal(result.sections[0].items[3].tags.includes('gf'), true);
});

test('extracts HTML table menu with dual pizza prices', () => {
  const html = `
    <html><body>
      <table>
        <tr><th colspan="3">Pizza 32cm / 40cm</th></tr>
        <tr><td>Capricciosa</td><td>Szynka, pieczarki, ser</td><td>34/46 zł</td></tr>
        <tr><td>Quattro Formaggi</td><td>Cztery sery włoskie</td><td>38/52 zł</td></tr>
        <tr><td>Prosciutto Crudo</td><td>Szynka parmeńska, rukola</td><td>42/56 zł</td></tr>
      </table>
    </body></html>
  `;

  const result = parseMenuFromHtml(html, 'https://pizzeria.pl/karta');
  assert.equal(result.strategy, 'table-dl');
  assert.equal(result.totalItems, 3);
  assert.equal(result.sections[0].items[0].price, '34/46 zł');
});

test('falls back to regex line extraction on unstructured text', () => {
  const html = `
    <html><body>
      <div>
        Zupy<br>
        Żurek staropolski z jajkiem i białą kiełbasą — 24 zł<br>
        Krem z pomidorów z bazylią — 22,50 zł<br>
        Dania główne<br>
        Pierogi ruskie z cebulką (8 szt.) — 31 zł<br>
        Kotlet schabowy z ziemniakami i kapustą — 44 zł<br>
        Kontakt: ul. Marszałkowska 10, 00-590 Warszawa, tel. 22 100 20 30<br>
        Dostawa gratis od 100 zł
      </div>
    </body></html>
  `;

  const result = parseMenuFromHtml(html, 'https://bistro.pl/');
  assert.equal(result.strategy, 'regex-lines');
  assert.equal(result.totalItems, 4);
  const allNames = result.sections.flatMap((s) => s.items.map((i) => i.name));
  assert.ok(allNames.some((n) => n.includes('Żurek')));
  assert.ok(!allNames.some((n) => n.includes('Dostawa gratis')));
});

test('discovers internal /menu links and PDF menu links while skipping social links', () => {
  const html = `
    <html><body>
      <nav>
        <a href="/o-nas">O nas</a>
        <a href="/menu">Menu</a>
        <a href="/files/karta-jesien.pdf">Pobierz kartę PDF</a>
        <a href="https://facebook.com/naszarestauracja">Facebook</a>
        <a href="/kontakt">Kontakt</a>
      </nav>
      <p>Zapraszamy codziennie!</p>
    </body></html>
  `;

  const result = parseMenuFromHtml(html, 'https://restauracja.pl/');
  assert.equal(result.discoveredMenuLinks.length, 1);
  assert.equal(result.discoveredMenuLinks[0].url, 'https://restauracja.pl/menu');
  assert.equal(result.pdfLinks.length, 1);
  assert.equal(result.pdfLinks[0].url, 'https://restauracja.pl/files/karta-jesien.pdf');
  assert.equal(result.strategy, 'pdf-only');
});

test('detects JS-rendered empty SPA shells', () => {
  const html = `<html><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;
  const result = parseMenuFromHtml(html, 'https://spa-restauracja.pl/');
  assert.equal(result.isJsRenderedLikely, true);
  assert.equal(result.strategy, 'none');
});

test('detectDietTags classifies Polish and English tags correctly', () => {
  assert.deepEqual(detectDietTags('Tofu curry (vegan, spicy)'), ['vegan', 'spicy']);
  assert.deepEqual(detectDietTags('Risotto grzybowe bezglutenowe wege'), ['veg', 'gf']);
});

test('excludes image files and root homepage links from discovered menu subpages', () => {
  const html = `
    <html><body>
      <a href="/">Menu</a>
      <a href="/uploads/menu-page-1.jpg">Menu JPG</a>
      <a href="/uploads/menu-full.pdf">Pobierz menu restauracji</a>
    </body></html>
  `;
  const result = parseMenuFromHtml(html, 'https://pizzeria.pl/warszawa/');
  assert.equal(result.discoveredMenuLinks.length, 0);
  assert.equal(result.pdfLinks.length, 1);
});

test('skips individual dish/product links and price-bearing labels in discoveredMenuLinks', () => {
  const html = `
    <html><body>
      <nav>
        <a href="/menu">Pełny cennik</a>
        <a href="/danie/sushi-dog-tunczyk/">Sushi dog z tuńczykiem45 zł</a>
        <a href="/produkt/zestaw-1/">Zestaw 1</a>
        <a href="/karta/burger/">Sushi burger wege39 złwege</a>
      </nav>
    </body></html>
  `;
  const result = parseMenuFromHtml(html, 'https://novasushi.com.pl/lokal/bialystok/');
  assert.equal(result.discoveredMenuLinks.length, 1);
  assert.equal(result.discoveredMenuLinks[0].label, 'Pełny cennik');
});

test('captures JSON-LD detailsUrl and enriches missing description from DOM card', () => {
  const html = `
    <html><head>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "Menu",
        "hasMenuSection": [{
          "@type": "MenuSection",
          "name": "Zestawy",
          "hasMenuItem": [{
            "@type": "MenuItem",
            "name": "Zestaw 1",
            "url": "https://novasushi.com.pl/danie/zestaw-1/?lokal=bialystok",
            "offers": { "@type": "Offer", "price": "55", "priceCurrency": "PLN" }
          }]
        }]
      }
      </script>
    </head><body>
      <main>
        <article>
          <h3><a href="/danie/zestaw-1/?lokal=bialystok">Zestaw 1</a></h3>
          <p>14 szt. + 6 szt. = 20 szt.</p>
          <span>55 zł</span>
        </article>
      </main>
    </body></html>
  `;
  const result = parseMenuFromHtml(html, 'https://novasushi.com.pl/lokal/bialystok/menu/');
  assert.equal(result.strategy, 'json-ld');
  const item = result.sections[0].items[0];
  assert.equal(item.detailsUrl, 'https://novasushi.com.pl/danie/zestaw-1/?lokal=bialystok');
  assert.ok(item.description?.includes('14 szt.'));
  assert.equal(result.diagnostics?.counts?.jsonLdItems, 1);
});

test('parseItemDetailsFromHtml extracts Skład rows and skips noise buttons', () => {
  const html = `
    <html><head><title>Zestaw 1</title></head><body>
      <main>
        <h1>Zestaw 1</h1>
        <p>Idealny zestaw na start dla dwóch osób.</p>
        <h2>Skład</h2>
        <div>
          <div><span>Futomaki łosoś pieczony</span><span>6 szt.</span></div>
          <div><span>Hosomaki oshinko</span><span>4 szt.</span></div>
          <div><span>Hosomaki ogórek</span><span>4 szt.</span></div>
          <div><span>Gratis</span><span>6 szt.</span></div>
        </div>
        <button>Zamów online</button>
        <button>Udostępnij</button>
      </main>
    </body></html>
  `;
  const details = parseItemDetailsFromHtml(html, 'https://novasushi.com.pl/danie/zestaw-1/');
  assert.equal(details.ok, true);
  assert.ok(details.components.some((c) => c.includes('Futomaki łosoś pieczony') && c.includes('6 szt.')));
  assert.ok(details.components.some((c) => c.includes('Hosomaki oshinko') && c.includes('4 szt.')));
  assert.ok(!details.components.some((c) => c.includes('Zamów online')));
  assert.ok(!details.components.some((c) => c.includes('Udostępnij')));
});

test('populates diagnostics failureCode for empty SPA and no_items pages', () => {
  const spaHtml = `<html><body><div id="root"></div><script src="/app.js"></script></body></html>`;
  const spaRes = parseMenuFromHtml(spaHtml, 'https://spa.example.pl/');
  assert.equal(spaRes.diagnostics?.failureCode, 'empty_spa');
  assert.ok(spaRes.diagnostics && spaRes.diagnostics.steps.length > 0);

  const plainHtml = `<html><body><main><h1>O nas</h1><p>Rodzinna restauracja od 1998 roku w centrum miasta. Zapraszamy serdecznie codziennie na pyszne domowe obiady i wyjątkową atmosferę dla całej rodziny i przyjaciół.</p></main></body></html>`;
  const plainRes = parseMenuFromHtml(plainHtml, 'https://plain.example.pl/');
  assert.equal(plainRes.diagnostics?.failureCode, 'no_items');
});

test('allows same-domain menu subdomain links like menu.restauracja.pl in discoveredMenuLinks', () => {
  const html = `
    <html><body>
      <nav>
        <a href="https://menu.wytworniasushi.pl/pl/takeaway">Nasze menu</a>
        <a href="https://menu.otherplace.pl/">Obce menu</a>
      </nav>
    </body></html>
  `;
  const result = parseMenuFromHtml(html, 'https://wytworniasushi.pl/');
  assert.equal(result.discoveredMenuLinks.length, 1);
  assert.equal(result.discoveredMenuLinks[0].url, 'https://menu.wytworniasushi.pl/pl/takeaway');
});

test('parses ChoiceQR /api/public/menu/full JSON with grosze prices and split set components', () => {
  const sample = {
    categories: [
      { _id: 'cat-spec', active: true, i18n: { pl: { name: 'Zestawy Specjalne' } } },
    ],
    menu: [
      {
        _id: 'i1',
        active: true,
        price: 11950,
        category: 'cat-other',
        i18n: {
          pl: {
            name: 'Zestaw 1 – 28 kawałków',
            description: '* Futomaki dorsz w tempurze (6szt)\n* Uramaki tofu hoisin (8szt)\n* Hosomaki tykwa (8szt)',
          },
        },
      },
      {
        _id: 'i2',
        active: true,
        price: 3650,
        category: 'cat-spec',
        i18n: {
          pl: {
            name: 'Krewetki w Panko',
            description: '5 sztuk, sos do wyboru',
          },
        },
      },
    ],
  };

  assert.equal(getApexDomain('menu.wytworniasushi.pl'), 'wytworniasushi.pl');
  assert.equal(isChoiceQrHtml('<script src="https://cdn-clients.choiceqr.com/app.js"></script>'), true);

  const parsed = parseChoiceQrMenuJson(sample, 'https://menu.wytworniasushi.pl/pl/takeaway', 'PLN');
  assert.ok(parsed);
  assert.equal(parsed.totalItems, 2);
  assert.equal(parsed.strategyLabel, 'ChoiceQR API (menu JSON)');
  const setSection = parsed.sections.find((s) => s.title === 'Zestawy');
  assert.ok(setSection);
  assert.equal(setSection.items[0].price, '119,50 zł');
  assert.equal(setSection.items[0].components?.length, 3);
  const specSection = parsed.sections.find((s) => s.title === 'Zestawy Specjalne');
  assert.ok(specSection);
  assert.equal(specSection.items[0].price, '36,50 zł');
});

test('extracts Heyzine flipbook PDF links and parses Polish printed PDF menu lines', () => {
  const menuHtml = `<a href="https://heyzine.com/flip-book/4868ff8e2b.html#page/3">Otwórz menu</a>`;
  const flipbooks = extractExternalFlipbookUrls(menuHtml, 'https://kokusushi.pl/menu/');
  assert.equal(flipbooks.length, 1);
  assert.equal(flipbooks[0].url, 'https://heyzine.com/flip-book/4868ff8e2b.html');

  const heyzineHtml = `{"pdf":"https:\\/\\/cdnm.heyzine.com\\/files\\/uploaded\\/v3\\/abc123.pdf"}`;
  const pdfs = extractHeyzinePdfUrls(heyzineHtml);
  assert.equal(pdfs[0], 'https://cdnm.heyzine.com/files/uploaded/v3/abc123.pdf');

  const lines = [
    'ZUPY 300 g',
    'Miso shiru 20.00',
    'tofu, omlet, grzyby shiitake, wakame, sezam',
    'Ramen z wołowiną 500 g 34.00',
    'ZESTAWY',
    'KOKU 2 20 szt. 99.00',
    'futomaki rainbow, uramaki z krewetkami, hosomaki z krewetkami',
    'Pozycje w menu z owocami morza zawierają 23% VAT.',
  ];
  const parsed = parsePdfMenuLines(lines, 'https://kokusushi.pl/', 'https://cdnm.heyzine.com/abc.pdf', 24, 'Heyzine Flipbook → PDF');
  assert.ok(parsed);
  assert.equal(parsed.totalItems, 3);
  assert.equal(parsed.sections[0].title, 'Zupy');
  assert.equal(parsed.sections[0].items[0].price, '20 zł');
  assert.equal(parsed.sections[1].title, 'Zestawy');
  assert.equal(parsed.sections[1].items[0].price, '99 zł');
  assert.equal(parsed.sections[1].items[0].components?.length, 3);
});
