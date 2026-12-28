// Fee parser on real ad snippets. Run: node fees.test.js
const { parseFees } = require('../docs/fees.js');
const cases = [
  ['Dodatkowe opłaty związane z użytkowaniem mieszkania obejmują:\n\na) czynsz administracyjny wraz z zaliczką na ogrzewanie obecnie około 670 zł miesięcznie;\nb) opłaty za media', 3150, 670],
  ['- 4000 PLN czynszu najmu + ok. 900 PLN opłaty administracyjne dla 2 osób (ogrzewanie), kaucja zwrotna - 4000 PLN, -300 PLN miejsce postojowe', 4000, 900],
  ['Czynsz administracyjny ok. 1000 PLN przy dwóch osobach (w tym opłata za wodę (10m3), ogrzewanie)+opłata za prąd (ok 150 zł)', 3000, 1000],
  ['Czynsz administracyjny wynosi 850 dla 2 osób zł i zawiera opłaty za : wodę', 2800, 850],
  ['Czynsz administracyjny: ok. 1 064 PLN / miesiąc (zawiera opłaty za ogrzewanie)', 2700, 1064],
  ['Opłata administracyjna: ok 670 zł w tym media (zależne od zużycia)', 3300, 670],
  ['500 PLN - opłaty administracyjne (wliczony czynsz administracyjny)', 3500, 500],
  ['czynsz administracyjny (woda, śmieci, ogrzewanie): 1200 zł • Kaucja', 2700, 1200],
  ['Opłaty: 2700 zł czynsz najmu + czynsz administracyjny 717,57 zł', 2700, 718],
  ['3200 zł czynsz najmu + 300 złotych miejsce postojowe + ok. 900 złotych czynsz administracyjny + prąd', 3200, 900],
  ['czynsz administracyjny + prąd wg zużycia + 300 PLN - miejsce postojowe', 2800, null],
  ['czynsz administracyjny + prąd + 2700 PLN - kaucja zwrotna', 2800, null],
  ['Czynsz najmu: 950 zł Media: 450 zł', 950, 450],
  ['Czynsz: 990 PLN Kaucja: 3800 PLN', 3800, 990],
  ['3500 zł czynsz dla Właściciela, - 500 zł czynsz administracyjny, - Internet ok. 100 zł', 3500, 500],
  ['Media według zużycia (prąd, ogrzewanie gazowe): około 630 zł miesięcznie dla 2 osób', 3100, 630],
  ['Cena za wynajem to 2700 w tym czynsz administracyjny oraz ogrzewanie centralne', 2700, 0],
  ['Cena: 1500 zł miesięcznie – wszystkie opłaty w cenie.', 1500, 0],
  ['2 pokoje - osobna kuchnia - brak czynszu administracyjnego', 2500, 0],
  ['Kaucja 3000 zł. Prowizja 50%.', 3000, null],
  ['Mieszkanie 2500 zł + media', 2500, null],
  ['3 500 PLN – czynsz najmu. • 750 PLN – czynsz administracyjny. • 200 PLN – miejsce postojowe', 3500, 750],
  ['Miejsce postojowe w garażu podziemnym: 200 zł - Czynsz administracyjny: 960 zł', 3300, 960],
  ['Kaucja: jednomiesięczny czynsz 2000 zł', 2500, null]
];
let bad = 0;
for (const [t, p, want] of cases) { const r = parseFees(t, p); const got = r ? r.fees : null; if (got !== want) { bad++; console.log('BAD want', want, 'got', got, '|', t.slice(0, 90)); } }
console.log(`${cases.length - bad}/${cases.length} fee cases passed`);
process.exit(bad ? 1 : 0);
