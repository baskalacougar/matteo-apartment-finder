'use strict';
/**
 * Scheduled scrape: pulls the newest listings from every portal, merges them into
 * docs/data/listings.json (keeping first-seen dates), enriches a batch of listings that
 * lack photos or full descriptions, and writes docs/data/meta.json for the site.
 */
const fs = require('fs');
const path = require('path');
const { closeBrowser } = require('./lib/page');
const details = require('./scrapers/details');
const SCRAPERS = [require('./scrapers/olx'), require('./scrapers/otodom'), require('./scrapers/morizon'), require('./scrapers/nol'), require('./scrapers/gratka')];

const DATA_DIR = path.join(__dirname, '..', 'docs', 'data');
const LISTINGS = path.join(DATA_DIR, 'listings.json');
const META = path.join(DATA_DIR, 'meta.json');
const KEEP_DAYS = 14;
const ENRICH_PER_RUN = +(process.env.ENRICH_PER_RUN || 30);
const ENRICH_OTODOM = +(process.env.ENRICH_OTODOM || 150);
const PAGES = +(process.env.PAGES || 3);

const filters = { type: 'all', pages: PAGES, priceMin: '', priceMax: '', areaMin: '', areaMax: '', rooms: [], keyword: '', onlyPrivate: false };
const log = (src, msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] [${src}] ${msg}`);

function load() {
  try { return JSON.parse(fs.readFileSync(LISTINGS, 'utf8')); } catch (_) { return []; }
}

function loadPicks() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'ai-picks.json'), 'utf8')).picks || {}; } catch (_) { return {}; }
}
/** Drop AI picks whose ad was taken down; the scan itself only sees the newest pages. */
async function checkPicks(all) {
  const picks = loadPicks(), gone = new Set();
  for (const l of all.filter(x => picks[x.id])) {
    try {
      const r = await fetch(l.url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' }, signal: AbortSignal.timeout(15000) });
      // Morizon answers 200 for a finished ad and only says so on the page
      const over = r.ok && l.source === 'morizon' && /To ogłoszenie nie jest już dostępne/i.test(await r.text());
      if (r.status === 404 || r.status === 410 || over) gone.add(l.id);
      else if (r.ok) l.lastSeenAt = new Date().toISOString();
      log('ai', `${l.id}: ${over ? 'zakończone' : r.status}`);
    } catch (e) { log('ai', `${l.id}: ${e.message}`); }
  }
  return all.filter(l => !gone.has(l.id));
}

/** Nieruchomosci-online gives re-uploaded photos new addresses and the old ones return 404: find those ads. */
async function findDeadPhotos(all) {
  const dead = [], queue = all.filter(l => l.source === 'nol' && (l.images || []).length && (l.deadTries || 0) < 3);
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let l; (l = queue.pop());) {
      try {
        const r = await fetch(l.images[0], { method: 'HEAD', signal: AbortSignal.timeout(10000) });
        if (r.status === 404 || r.status === 410) dead.push(l);
      } catch (_) { /* network trouble says nothing about the photo */ }
    }
  }));
  return dead;
}

function merge(existing, fresh, runId) {
  const now = new Date().toISOString();
  const byId = new Map(existing.map(l => [l.id, l]));
  const byUrl = new Map(existing.map(l => [l.url, l]));
  let added = 0;
  // Gratka and Morizon publish the same ads under different URLs: skip a Gratka ad that duplicates one we already have.
  const fp = l => [String(l.title || '').toLowerCase().replace(/\s+/g, ' ').trim(), l.price || '', l.area || ''].join('|');
  const seenFp = new Set([...existing, ...fresh].filter(l => l.source !== 'gratka').map(fp));
  for (const l of fresh) {
    if (l.source === 'gratka' && !byId.has(l.id) && seenFp.has(fp(l))) continue;
    const prev = byId.get(l.id) || byUrl.get(l.url);
    if (prev) {
      const keep = prev.detailsFetched && !l.detailsFetched
        ? { description: prev.description, images: (prev.images && prev.images.length) ? prev.images : l.images, image: (prev.images && prev.images.length) ? prev.image || prev.images[0] : l.image, descriptionComplete: prev.descriptionComplete, detailsFetched: true, floor: prev.floor || l.floor, features: prev.features, freeFrom: prev.freeFrom }
        : {};
      // Remember a price cut, forget it once the price goes back up. Tiny or absurd jumps are typos, not discounts.
      const cut = prev.price && l.price ? prev.price - l.price : 0;
      if (cut >= 20 && cut <= prev.price * 0.5) { prev.priceWas = prev.price; prev.priceDropAt = now; }
      else if (cut < 0) { delete prev.priceWas; delete prev.priceDropAt; }
      Object.assign(prev, l, keep, { id: prev.id, firstSeenAt: prev.firstSeenAt, lastSeenAt: now, lastRunId: runId });
    } else {
      const n = { ...l, firstSeenAt: now, lastSeenAt: now, lastRunId: runId };
      byId.set(n.id, n); byUrl.set(n.url, n); added++;
    }
  }
  const cutoff = Date.now() - KEEP_DAYS * 86400e3, picks = loadPicks();
  // AI picks stay longer: they are checked one by one in checkPicks()
  const all = [...byId.values()].filter(l => new Date(l.lastSeenAt).getTime() >= cutoff - (picks[l.id] ? 30 * 86400e3 : 0));
  return { all, added };
}

async function main() {
  const started = Date.now();
  const runId = Date.now().toString(36);
  const existing = load();
  log('app', `start; ${existing.length} zapisanych ogłoszeń`);

  const results = [];
  const status = {};
  await Promise.all(SCRAPERS.map(async s => {
    const t0 = Date.now();
    try {
      const rows = await s.run(filters, { log: m => log(s.id, m), stopped: () => false });
      results.push(...rows);
      status[s.id] = { ok: true, count: rows.length, ms: Date.now() - t0 };
    } catch (e) {
      status[s.id] = { ok: false, error: e.message, ms: Date.now() - t0 };
      log(s.id, 'BŁĄD: ' + e.message);
    }
  }));

  const merged = merge(existing, results, runId), added = merged.added;
  let all = await checkPicks(merged.all);
  log('app', `zebrano ${results.length}, nowych ${added}, łącznie ${all.length}`);

  // Morizon/Gratka ads that picked up photos of other offers: read their own photos again.
  const broken = all.filter(details.hasForeignPhotos);
  let repaired = 0, gone = 0;
  for (const l of broken) {
    let d = null;
    try { d = await details.fetchPortalLd(l.url); } catch (e) { log(l.source, `zdjęcia nieodczytane: ${e.message}`); }
    // Wrong photos are worse than none, so they go in every case; unread ads are retried by the enrich pass below.
    l.images = (d && d.images) || []; l.image = l.images[0] || null;
    if (l.images.length) repaired++;
    else if (d && d.gone) gone++;
    else { l.detailsFetched = false; l.enrichTried = false; l.enrichTries = 0; }
    await new Promise(r => setTimeout(r, 250 + Math.random() * 250));
  }
  for (const l of all) {
    if (l.source !== 'morizon' && l.source !== 'gratka' || !(l.images || []).length) continue;
    const own = details.cleanPortalPhotos(l.images);          // drop agency logos and duplicates
    if (own.length && own.length < l.images.length) { l.images = own; if (!own.includes(l.image)) l.image = own[0]; }
  }
  if (broken.length) log('app', `naprawiono zdjęcia: ${repaired}/${broken.length}, nieaktualnych ${gone}`);

  const dead = await findDeadPhotos(all);
  for (const l of dead) { l.deadTries = (l.deadTries || 0) + 1; l.images = []; l.image = null; }
  if (dead.length) log('nol', `podmienione zdjęcia do odczytania: ${dead.length}`);

  // Enrich newest listings that still lack full data (Morizon/NOL descriptions, missing photos).
  // Otodom's search page only has a ~200-character snippet ending in "...", so every Otodom ad needs its
  // own page for the full description; it gets a separate, larger budget so it doesn't starve the rest.
  const newest = (a, b) => new Date(b.firstSeenAt) - new Date(a.firstSeenAt);
  // A failed page (timeouts under load are common) is retried in later runs, up to 3 attempts.
  const tries = l => l.enrichTries || (l.enrichTried ? 1 : 0);
  // Otodom ads saved while its photo format was unreadable: fetch their pages again for the photos (2 attempts).
  const needsPhotos = l => l.source === 'otodom' && !(l.images || []).length && (l.photoTries || 0) < 2;
  // One to three photos usually means only the search-page snippet was saved, or the ad has ended: look once more.
  const fewPhotos = l => l.source === 'otodom' && (l.images || []).length <= 3 && !l.fewTried;
  const pending = all.filter(l => !dead.includes(l)).filter(l => (!l.detailsFetched && (!l.enrichTried || (l.detailsError && tries(l) < 3))) || needsPhotos(l) || fewPhotos(l));
  const todo = [
    ...dead,
    ...pending.filter(l => l.source === 'otodom').sort(newest).slice(0, ENRICH_OTODOM),
    ...pending.filter(l => l.source !== 'otodom').sort(newest).slice(0, ENRICH_PER_RUN)
  ];
  let enriched = 0;
  for (const l of todo) {
    if (fewPhotos(l)) l.fewTried = true;
    if (needsPhotos(l)) l.photoTries = (l.photoTries || 0) + 1;
    try {
      Object.assign(l, await details.fetchDetails(l), { enrichTried: true, enrichTries: tries(l) + 1, detailsError: undefined });
      if (!l.image && l.images && l.images.length) l.image = l.images[0];
      enriched++;
    } catch (e) {
      l.enrichTried = true; l.enrichTries = tries(l) + 1; l.detailsError = e.message;
      log(l.source, `szczegóły nieudane (próba ${l.enrichTries}/3): ${e.message}`);
    }
    await new Promise(r => setTimeout(r, 300 + Math.random() * 400));   // be gentle with the portals
  }
  log('app', `uzupełniono szczegóły: ${enriched}/${todo.length}`);
  const ended = all.filter(l => l.gone).length;
  if (ended) { all = all.filter(l => !l.gone); log('app', `usunięto zakończone ogłoszenia: ${ended}`); }

  all.sort((a, b) => new Date(b.postedAt || b.firstSeenAt) - new Date(a.postedAt || a.firstSeenAt));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(LISTINGS, JSON.stringify(all));
  fs.writeFileSync(META, JSON.stringify({
    updatedAt: new Date().toISOString(),
    runId,
    total: all.length,
    added,
    seconds: Math.round((Date.now() - started) / 1000),
    sources: status,
    counts: all.reduce((m, l) => { m[l.source] = (m[l.source] || 0) + 1; return m; }, {})
  }, null, 2));
  writeStaticPages(all);
  details.shutdown();
  await closeBrowser();
  log('app', `gotowe w ${Math.round((Date.now() - started) / 1000)}s`);
  const failed = Object.values(status).filter(s => !s.ok).length;
  if (failed === SCRAPERS.length) { console.error('Wszystkie źródła zawiodły'); process.exit(1); }
}

function siteUrl() {
  try { return 'https://' + fs.readFileSync(path.join(__dirname, '..', 'docs', 'CNAME'), 'utf8').trim(); } catch (_) { return 'https://baskalacougar.github.io/matteo-apartment-finder'; }
}

const escHtml = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Crawlable static list of current listings + sitemap; the app itself renders client-side. */
function writeStaticPages(all) {
  const site = siteUrl();
  const docs = path.join(__dirname, '..', 'docs');
  const rows = all.filter(l => !l.seeker).map(l => `<li><a href="${escHtml(l.url)}" rel="nofollow noopener" target="_blank">${escHtml(l.title)}</a> – ${l.price ? l.price + ' zł' : 'cena do uzgodnienia'}${l.area ? ', ' + l.area + ' m²' : ''}${l.rooms ? ', ' + l.rooms + ' pok.' : ''}${l.district ? ', ' + escHtml(l.district) : ''} <small>(${escHtml(l.source)})</small></li>`).join('\n');
  const html = `<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Lista ogłoszeń wynajmu w Krakowie (${all.length}) | WynajemRadar</title><meta name="description" content="Pełna lista ${all.length} aktualnych ogłoszeń wynajmu mieszkań i pokoi w Krakowie z OLX, Otodom, Morizon, Gratka i Nieruchomosci-online."><link rel="canonical" href="${site}/lista.html"><link rel="icon" href="icon.png"><style>body{font-family:system-ui,Segoe UI,sans-serif;max-width:900px;margin:30px auto;padding:0 16px;line-height:1.5;color:#222}a{color:#3b4cca}li{margin:4px 0}small{color:#777}</style></head><body><h1>Mieszkania i pokoje do wynajęcia w Krakowie</h1><p>${all.length} ogłoszeń z OLX, Otodom, Morizon, Gratka i Nieruchomosci-online, stan na ${new Date().toLocaleString('pl-PL')}. <a href="./">Wyszukiwarka z filtrami</a>.</p><ul>${rows}</ul></body></html>`;
  fs.writeFileSync(path.join(docs, 'lista.html'), html);
  const today = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(docs, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${site}/</loc><lastmod>${today}</lastmod><changefreq>hourly</changefreq><priority>1.0</priority></url>
<url><loc>${site}/lista.html</loc><lastmod>${today}</lastmod><changefreq>hourly</changefreq><priority>0.8</priority></url>
</urlset>
`);
  for (const f of ['index.html', 'robots.txt']) {
    const p = path.join(docs, f);
    // Idempotent: swaps the placeholder or one of our own previous origins for the current one.
    // Only known origins: a generic domain pattern once rewrote the Google Fonts URL.
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/https:\/\/(SITE_URL|baskalacougar\.github\.io\/matteo-apartment-finder|(?:www\.)?wynajemradar\.pl)(?=\/)/g, site));
  }
}

main().catch(e => { console.error(e); process.exit(1); });
