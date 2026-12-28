'use strict';
/**
 * Web adapter: provides the same `finder` API the desktop renderer expects, backed by the
 * static JSON produced by the scheduled scraper plus localStorage for personal state.
 */
(() => {
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* private mode */ } }
  };
  const DEFAULT_FILTERS = {
    type: 'mieszkanie', priceMin: '', priceMax: '', areaMin: '', areaMax: '', rooms: [], district: '', keyword: '',
    onlyPrivate: false, hideSeekers: true, includeFees: true, pages: 2, fbScrolls: 6,
    sources: { olx: true, otodom: true, morizon: true, nol: true, gratka: true, facebook: false }
  };
  let settings = { filters: { ...DEFAULT_FILTERS, ...LS.get('filters', {}) }, sort: LS.get('sort', 'newest'), view: LS.get('view', 'grid'), fbGroups: [] };
  let flags = LS.get('flags', {});          // id -> {fav, hidden}
  let seen = LS.get('seen', {});            // id -> first time this browser saw it
  /** Monthly fees on top of the rent, read from the ad text. Returns {fees, included} or null. */
  function parseFees(text, price) {
    const t = String(text || '').replace(/\u00a0/g, ' ');
    if (!t) return null;
    if (/(w\s+tym|wliczon\w*|włącznie\s+z|z\s+wliczonymi|zawiera)\s+(wszystkie\s+)?(opłat|media|czynsz\s+adm)|wszystkie\s+opłaty\s+(wliczone|w\s+cenie)|(cena|kwota)\s+(zawiera|obejmuje)\s+(wszystkie\s+)?(opłat|media)|all\s+inclusive|z\s+(wszystkimi\s+)?(opłatami|mediami)\s+(w\s+cenie|wliczon)/i.test(t)) return { fees: 0, included: true };
    const NUM = '(\\d{1,2}(?:[ .]\\d{3})|\\d{2,4})(?:[.,]\\d{1,2})?';
    const QUAL = '(?:czynsz\\w*\\s+(?:administracyjn\\w*|adm\\.?|eksploatacyjn\\w*|do\\s+(?:spółdzielni|wspólnoty|administracji|sm)|dla\\s+(?:spółdzielni|wspólnoty))|opłat\\w*\\s+(?:administracyjn\\w*|eksploatacyjn\\w*|stał\\w*\\s+za\\s+media|za\\s+media|dodatkow\\w*\\s+za\\s+media|licznikow\\w*)|opłat\\w*\\s+adm\\.?|media|admin\\w*)';
    const res = [
      // "czynsz administracyjny: ok. 900 zł", "media – 300 zł"
      new RegExp(QUAL + '[^\\d\\n]{0,25}?' + NUM + '\\s*(?:zł|zl|pln|,-)', 'i'),
      // "+ opłaty 300 zł/mc", "+ media: ok. 350 zł"
      new RegExp('\\+\\s*(?:opłat\\w*|media|czynsz\\w*\\s+adm\\w*)\\s*[:\\-–]?\\s*(?:ok\\.?|około)?\\s*' + NUM + '\\s*(?:zł|zl|pln)', 'i'),
      // "+ ok. 900 PLN opłaty administracyjne", "+ 450 zł czynsz", "+ 300 zł media"
      new RegExp('\\+\\s*(?:ok\\.?|około|ok)?\\s*' + NUM + '\\s*(?:zł|zl|pln)?\\s*(?:/\\s*mc\\.?|/\\s*mies\\.?|mies\\.?)?\\s*(?:\\(?\\s*)?(?:opłat|czynsz(?!\\s+najmu)|media|admin)', 'i')
    ];
    for (const re of res) {
      const m = t.match(re);
      if (!m) continue;
      const v = parseFloat(m[1].replace(/[ .]/g, ''));
      if (!Number.isFinite(v) || v < 40 || v > 3000) continue;
      if (price && v >= price) continue;           // a rent amount, not a fee
      return { fees: Math.round(v), included: false };
    }
    if (/(brak|bez)\s+(dodatkowego\s+)?czynszu\s+adm/i.test(t)) return { fees: 0, none: true };
    return null;
  }

  const BAD_DISTRICT = /(wynaj|mieszkan|kawaler|apartament|pok(oj|ój|oje|oi)\b|^\d)/i;
  let listings = [];
  let meta = null;

  const cloudSave = () => { if (window.cloudSync && window.cloudSync.user) window.cloudSync.save({ flags, filters: settings.filters }); };
  const bust = () => '?t=' + Math.floor(Date.now() / 60000);
  async function loadData() {
    const [l, m] = await Promise.all([
      fetch('data/listings.json' + bust()).then(r => r.ok ? r.json() : []).catch(() => []),
      fetch('data/meta.json' + bust()).then(r => r.ok ? r.json() : null).catch(() => null)
    ]);
    meta = m;
    const now = new Date().toISOString();
    listings = l.map(x => {
      if (!seen[x.id]) seen[x.id] = x.firstSeenAt || now;
      const f = flags[x.id] || {};
      if (x.district && BAD_DISTRICT.test(x.district)) x.district = null;   // older Morizon rows: title text instead of district
      // Real monthly cost: the portal's own "czynsz dodatkowo" field, otherwise what the ad text says.
      let fees = null, feesSrc = null;
      if (x.extraRent > 0) { fees = Math.round(x.extraRent); feesSrc = 'portal'; }
      else { const p = parseFees([x.title, x.description].join(' \n '), x.price); if (p) { fees = p.fees; feesSrc = p.none ? 'brak' : p.included ? 'wliczone' : 'opis'; } }
      const total = x.price != null && fees != null ? x.price + fees : null;
      return { ...x, fees, feesSrc, total, fav: !!f.fav, hidden: !!f.hidden, firstSeenAt: x.firstSeenAt || seen[x.id], detailsFetched: true };
    });
    LS.set('seen', seen);
    return listings;
  }

  window.finder = {
    isWeb: true,
    getMeta: () => meta,
    getSettings: async () => settings,
    setSettings: async patch => {
      settings = { ...settings, ...patch };
      if (patch.filters) { settings.filters = { ...DEFAULT_FILTERS, ...patch.filters, sources: { ...patch.filters.sources, facebook: false } }; LS.set('filters', settings.filters); cloudSave(); }
      if (patch.sort) LS.set('sort', patch.sort);
      if (patch.view) LS.set('view', patch.view);
      return settings;
    },
    getListings: loadData,
    setFlag: async (id, key, value) => {
      flags[id] = { ...(flags[id] || {}), [key]: value };
      LS.set('flags', flags);
      const l = listings.find(x => x.id === id);
      if (l) l[key] = value;
      cloudSave();
      return l || null;
    },
    clearListings: async () => { flags = {}; LS.set('flags', flags); cloudSave(); return true; },
    /** Called by auth.js after sign-in: union of account state and this browser's state. */
    mergeCloud: cloud => {
      for (const [id, f] of Object.entries(cloud.flags || {})) flags[id] = { ...(flags[id] || {}), ...f, fav: !!((flags[id] || {}).fav || f.fav), hidden: !!((flags[id] || {}).hidden || f.hidden) };
      LS.set('flags', flags);
      if (cloud.filters && !LS.get('filters', null)) { settings.filters = { ...DEFAULT_FILTERS, ...cloud.filters, sources: { ...cloud.filters.sources, facebook: false } }; LS.set('filters', settings.filters); }
      listings.forEach(l => { const f = flags[l.id] || {}; l.fav = !!f.fav; l.hidden = !!f.hidden; });
      document.dispatchEvent(new CustomEvent('cloud:merged'));
      return { flags, filters: settings.filters };
    },
    startScrape: async () => ({ ok: false, error: 'Na stronie dane odświeżają się automatycznie co godzinę.' }),
    stopScrape: async () => true,
    fetchDetails: async id => listings.find(x => x.id === id) || null,
    enrichMissing: async () => true,
    fbLogin: async () => true, fbLogout: async () => ({ loggedIn: false }), fbStatus: async () => ({ loggedIn: false }), fbFindGroup: async () => true,
    openExternal: async url => { window.open(url, '_blank', 'noopener'); return true; },
    exportCsv: async rows => {
      const cols = ['source', 'title', 'price', 'fees', 'total', 'area', 'rooms', 'district', 'type', 'postedText', 'url'];
      const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"';
      const csv = '﻿' + [cols.join(';'), ...rows.map(r => cols.map(c => esc(r[c])).join(';'))].join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      a.download = 'mieszkania-krakow.csv';
      a.click();
      return true;
    },
    onLog: () => () => {}, onSourceStatus: () => () => {}, onDone: () => () => {}, onFbStatus: () => () => {}, onListingUpdated: () => () => {}
  };
})();
