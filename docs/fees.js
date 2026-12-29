'use strict';
/**
 * Reads the monthly fees on top of the rent from a Polish ad text.
 * parseFees(text, price) -> {fees, included?, none?} or null when the ad doesn't say.
 * Explicit amounts always win over phrases like "w tym media", which usually describe the fee, not the rent.
 */
(root => {
  const N = '(?:\\d{1,2}[ .]\\d{3}|\\d{2,5})(?:[.,]\\d{1,2})?(?!\\d)';
  const CUR = '(?:zł|zl|pln)(?![a-ząćęłńóśźż])|złotych|zlotych|,-';
  // groups: 1 = "ok.", 2 = amount, 3 = upper end of a range, 4 = currency
  const AMOUNT = new RegExp(`(ok\\.?\\s*|około\\s*|~\\s*|pln\\s*)?(?<![\\d.,])(${N})(?:\\s*[-–/]\\s*(${N}))?(?:\\s*(?:dla|za|przy)\\s+\\d\\s*(?:-\\d\\s*)?os[a-ząćęłńóśźż]*\\.?)?\\s*(${CUR})?`, 'gi');
  const val = s => parseFloat(s.replace(/[ .](?=\d{3})/g, '').replace(',', '.'));

  const RENT = '(?:\\s+(?:najmu|wynajmu|za\\s+(?:wy)?najem|za\\s+mieszkanie|dla\\s+(?:właściciel|wynajmuj)|właściciel|odstępne|netto|podstawow))';
  const ADMIN = `(?:czynsz\\p{L}*\\s+(?:adm\\p{L}*\\.?|eksploatac\\p{L}*|dodatkow\\p{L}*|(?:do|dla)\\s+(?:spółdzielni|wspólnoty|administracji|sm\\b))|opłat\\p{L}*\\s+(?:adm\\p{L}*\\.?|eksploatac\\p{L}*|dodatkow\\p{L}*|(?:do|dla)\\s+(?:spółdzielni|wspólnoty|administracji)|za\\s+korzystanie\\s+z\\s+części\\s+wspólnych))`;
  const PLAIN = `(?:czynsz(?!\\p{L})(?!${RENT})|opłaty(?!\\p{L})|admin(?!\\p{L}))`;
  const MEDIA = '(?:media(?!\\p{L})|opłat\\p{L}*\\s+(?:stał\\p{L}*\\s+)?za\\s+media)';

  const OTHER = 'kaucj|depozyt|prowizj|parking|postojow|garaż|komórk|piwnic|internet|wynagrodzeni';
  const UTIL = 'prąd|energi|gaz';
  const badAfter = new RegExp(`^\\s*(?:/?\\s*(?:mc|msc|m-c|mies\\p{L}*\\.?|miesiąc))?\\s*[-–:(]*\\s*(?:tytułem\\s+|za\\s+|to\\s+)?(?:${OTHER}|${UTIL}|miejsc|czynsz\\p{L}*\\s+(?:najmu|dla\\s+właś)|(?:wy)?naj(?:em|mu)|odstępne|netto)`, 'u');
  // "990 PLN Kaucja: 3800", "850 zł - kaucja - ...": the next item's own label, not what this amount is for
  const nextLabel = /^[^\n\d]{0,40}?(?:\n|:|\s[-–]\s*\p{L}[^-–:\n\d]{0,25}\s*[-–:])/u;
  const UNIT = /^\s*(?:m2|m²|m\b|mb|mkw|km|min|%|os\b|osob|osób|l\b|rok|r\.|\.\d\d)/i;

  function amountsAfter(t, from, len) {
    AMOUNT.lastIndex = from;
    const m = AMOUNT.exec(t);
    if (!m || m.index - from > len) return null;
    const end = m.index + m[0].length;
    if (!m[4] && (!(m[1] || /[.,]00$/.test(m[2])) || UNIT.test(t.slice(end, end + 8)))) return null;
    return { v: val(m[3] || m[2]), gap: t.slice(from, m.index), after: t.slice(end, end + 45) };
  }
  const okFee = (v, price) => v >= 40 && v <= 3500 && (!price || v < price * 0.95);

  // "750 PLN – czynsz administracyjny • 200 PLN – parking": here the amount stands before its label
  const amountFirst = new RegExp(`(?<![\\d.,])(${N})\\s*(?:${CUR})\\s*(?:/?\\s*(?:mc|msc|m-c|mies\\p{L}*\\.?|miesiąc))?[ \\t]*[-–]?[ \\t]*(?:to\\s+)?$`, 'iu');
  const direct = /^[ \t]*(?:dla[ \t][^:\n\d]{1,30}(?=:))?(?:[:;–-][ \t]*)?(?:to|wynosi|w wysokości)?[ \t]*$/i;

  function forward(t, key, price, stop, max) {
    for (const k of t.matchAll(new RegExp(key, 'giu'))) {
      if (/jednorazow\p{L}*\s*$/iu.test(t.slice(0, k.index).slice(-15))) continue;
      if (/(kaucj\p{L}*|depozyt\p{L}*|jednomiesięczn\p{L}*|miesięczn(?!ie)\p{L}*)[\s:–-]*(?:w\s+wysokości\s+)?$/iu.test(t.slice(Math.max(0, k.index - 35), k.index))) continue;
      const a = amountsAfter(t, k.index + k[0].length, max);
      if (!a || !okFee(a.v, price)) continue;
      const g = a.gap;
      const pre = amountFirst.exec(t.slice(Math.max(0, k.index - 40), k.index));
      // "czynsz administracyjny 1050 zł prąd wg zużycia": the amount right behind the label belongs to it
      if (badAfter.test(a.after) && !nextLabel.test(a.after) && !(direct.test(g) && !pre)) continue;
      if (pre && okFee(val(pre[1]), price) && !direct.test(g)) continue;
      if (stop.test(g) || (/;/.test(g) && !direct.test(g)) || /\p{L}{3}\.\s+\p{Lu}|\p{Ll}\.\p{Lu}/u.test(g)) continue;
      if (/\+(?!\s*media)/.test(g)) continue;
      if (/\n/.test(g) && g.trim().length > 6) continue;
      return a.v;
    }
    return null;
  }
  function backward(t, key, price) {
    // "+ ok. 900 PLN opłaty administracyjne", "500 zł czynsz administracyjny"
    const re = new RegExp(`(?<![\\d.,])(${N})(?:\\s*[-–/]\\s*(${N}))?\\s*(?:(?:${CUR})\\s*)?(?:/?\\s*(?:mc|msc|m-c|mies\\p{L}*\\.?|miesiąc)\\.?)?[ \\t]*[-–(]?[ \\t]*(?:za\\s+|to\\s+)?${key}`, 'giu');
    for (const m of t.matchAll(re)) { const v = val(m[2] || m[1]); if (okFee(v, price) && !/^\p{L}*\s*(?::|ok|\d)/iu.test(t.slice(m.index + m[0].length))) return v; }
    return null;
  }

  function parseFees(text, price) {
    const raw = String(text || '').replace(/\u00a0/g, ' ');
    if (!raw.trim()) return null;
    // Drop brackets without amounts: "czynsz administracyjny (woda, śmieci, ogrzewanie): 1200 zł"
    const t = raw.replace(/\((?:(?!\d{3})[^()]){0,200}\)/g, ' ').replace(/[ \t]+/g, ' ');
    const stop = new RegExp(`${OTHER}|${UTIL}`, 'i'), stopMedia = new RegExp(OTHER, 'i');
    const v = forward(t, ADMIN, price, stop, 95) ?? backward(t, ADMIN, price)
      ?? forward(t, PLAIN, price, stop, 45) ?? backward(t, `(?:czynsz(?!\\p{L})(?!${RENT})|admin(?!\\p{L}))`, price)
      ?? forward(t, MEDIA, price, stopMedia, 95) ?? backward(t, '(?:media|opłat)(?!\\s+(?:wg|według))', price);
    if (v != null) return { fees: Math.round(v), included: false };
    if (/(brak|bez|nie\s+ma)\s+(dodatkowego\s+)?czynszu\s+(adm|dodatk|do\s+(spółdz|wspóln|admin))|bezczynszow/i.test(raw)) return { fees: 0, none: true };
    const p = price ? String(Math.round(price)).replace(/(\d)(?=(\d{3})+$)/g, '$1[ .]?') : null;
    const what = '(?:wszystki\\p{L}*\\s+)?(?:opłat|media|czynsz\\p{L}*\\s+adm)';
    if ((p && new RegExp(`${p}(?:[.,]00)?\\s*(?:zł|zl|pln)?[^\\d.;+]{0,25}(?:w\\s+tym|wliczon|zawiera|razem\\s+z|łącznie\\s+z|ze?\\s+wszystkimi|wszystkie)[^\\d.;+]{0,12}${what.replace('opłat|', 'opłat|wliczone|')}`, 'iu').test(raw))
      || /wszystkie\s+(opłaty|koszty|media)\s+(są\s+)?(wliczone|w\s+cenie)|(cena|kwota)\s+(najmu\s+)?(zawiera|obejmuje)\s+(już\s+)?(wszystkie\s+)?(opłat|media|czynsz\s+adm)|(opłaty|czynsz\s+adm\S*)\s+(są\s+)?wliczon\S*\s+w\s+cen/i.test(raw)) return { fees: 0, included: true };
    return null;
  }
  root.parseFees = parseFees;
  if (typeof module !== 'undefined') module.exports = { parseFees };
})(typeof window !== 'undefined' ? window : globalThis);
