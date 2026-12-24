// The best buy of one card (src/best.js) against trying every combination. The post prices here are made up.
// usage: node test/test_best.js
global.CMO = require('../src/core.js');
const BEST = require('../src/best.js');
const letter = (g, price, tracked, max = 25) => ({ name: `${tracked ? 'Tracked letter' : 'Letter'} ${g} g`, maxWeight: g, maxValue: tracked ? 500 : max, price, isTracked: !!tracked, isLetter: true });
// the usual kinds of post: a step at 5 cards, one at 18, hardly any step, dear, only tracked above 4 cards
const T = [
  [letter(20, 1.55), letter(50, 7.99), letter(100, 9.5, 1)], [letter(50, 2.6), letter(100, 4.45), letter(100, 8.3, 1)], [letter(20, 1.75), letter(50, 2.4), letter(100, 3.9), letter(50, 5.2, 1)],
  [letter(20, 2.41), letter(50, 4.1), letter(100, 6.2), letter(100, 11, 1)], [letter(20, 2.55), letter(100, 5.35), letter(100, 8.15, 1)], [letter(20, 1.3), letter(50, 6.9, 1), letter(100, 7.4, 1)],
].map(m => CMO.makeTiers(m));
let seed = 7; const R = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, any = l => l[Math.floor(R() * l.length)];
// every way to take n copies, seller after seller: { packages: cheapest cost }
function brute(sellers, n) {
  const costs = sellers.map(s => { // the cheapest k copies of a seller, all splits over their offers
    const out = [0];
    for (let k = 1; k <= n; k++) {
      let low = Infinity;
      const go = (i, left, v, w) => { if (!left) { const m = CMO.shipFor(s.tiers, k, v); if (m) low = Math.min(low, v + w + m.price); return; } if (i >= s.offers.length) return; const o = s.offers[i]; for (let q = 0; q <= Math.min(left, o.qty); q++) go(i + 1, left - q, v + q * o.price, w + q * o.price * o.vat); };
      go(0, k, 0, 0); out.push(low);
    }
    return out;
  });
  const best = {}, go = (i, left, cost, packs) => { if (!left) { best[packs] = Math.min(best[packs] ?? Infinity, cost); return; } if (i >= sellers.length) return; for (let k = 0; k <= left; k++) if (costs[i][k] < Infinity) go(i + 1, left - k, cost + costs[i][k], packs + (k ? 1 : 0)); };
  go(0, n, 0, 0); return best;
}
let bad = 0, mixes = 0, sure = 0; const wrong = (...a) => { bad++; console.log('wrong:', ...a); };
for (let t = 0; t < 600; t++) {
  const n = 1 + Math.floor(R() * 8), dear = R() < 0.25;
  const sellers = Array.from({ length: 2 + Math.floor(R() * 5) }, (_, i) => { const from = Math.floor(R() * 6), x = T[from]; return { from, tiers: R() < 0.1 ? x.tracked : x.all, offers: Array.from({ length: 1 + Math.floor(R() * 2) }, (_, k) => ({ id: `${i}-${k}`, price: Math.round((dear ? 6 + R() * 9 : 0.02 + R() * 2.5) * 100) / 100, qty: 1 + Math.floor(R() * 4), vat: R() < 0.08 ? 0.22 : 0 })) }; });
  const p = BEST.plans(sellers, n), b = brute(sellers, n), low = Math.min(Infinity, ...Object.values(b)), last = p[p.length - 1];
  if ((last ? last.cost : Infinity) - low > 0.0051 || (!last && low < Infinity)) wrong('total', t, last && last.cost, low);
  for (const x of p) {
    const at = Math.min(...Object.entries(b).filter(([k]) => +k <= x.packages).map(e => e[1])); if (Math.abs(x.cost - at) > 0.0051) wrong(`with ${x.packages} packages`, t, x.cost, at);
    if (x.parts.reduce((a, q) => a + q.n, 0) !== n || Math.abs(x.parts.reduce((a, q) => a + q.cost, 0) - x.cost) > 1e-6 || x.parts.some(q => [...q.take].some(([id, k]) => k > q.seller.offers.find(o => o.id === id).qty))) wrong('parts do not add up', t);
  }
  if (last && last.packages > 1) mixes++;
  // when no country is open, nothing that comes at its price or above may win: not from new sellers and not from the known ones
  const end = BEST.floor(sellers.flatMap(s => s.offers.map(o => o.price)).sort((a, b) => a - b)), lands = T.map((x, i) => ({ key: i, price: end, tiers: x.all })), open = BEST.open(p, n, lands, sellers);
  const later = () => { const i = Math.floor(R() * 6), old = R() < 0.5 && any(sellers), o = { id: 'x' + R(), price: end + (R() < 0.5 ? 0 : R() * 0.2), qty: 1 + Math.floor(R() * 8), vat: 0 }; return old ? Object.assign({}, old, { offers: [...old.offers, o], old }) : { from: i, tiers: T[i].all, offers: [o] }; };
  if (last && !open.length) {
    sure++;
    for (let i = 0; i < 12; i++) { const a = later(), b = later(), more = [...sellers.filter(s => s !== a.old && s !== b.old), a, ...(a.old && a.old === b.old ? [] : [b])], q = BEST.plans(more, n); if (q[q.length - 1].cost < last.cost - 0.0051) wrong('was not certain', t); }
  }
  // and the lowest total a country promises is never above what it can really do
  for (const o of open) for (const s of [null, ...sellers.filter(s => s.from === o.key)]) { const z = { id: 'z', price: end, qty: 9, vat: 0 }, x = BEST.plans(s ? [...sellers.filter(y => y !== s), Object.assign({}, s, { offers: [...s.offers, z] })] : [...sellers, { tiers: T[o.key].all, offers: [z] }], n); if (x.length && o.low > x[x.length - 1].cost + 0.0051) wrong('promise too high', t); }
}
if (BEST.floor([0.02, 0.03, 0.02, 0.05, 0.04]) !== 0.04 || BEST.floor([1, 9, 2, 5]) !== null || BEST.floor([]) !== 0) wrong('floor of a list');
/* The search over the countries on made up markets of 60 to 1000 offers: Cardmarket shows the 50 cheapest, every further page
   the 50 cheapest of the countries asked. In the end it must be the best buy of the whole market. */
let pages = 0, most = 0, better = 0; const LANDS = [7, 17, 10, 12, 23, 14, 26, 1, 2, 25, 31, 6, 30, 35], weight = [27, 22, 16, 7, 5, 4, 4, 3, 2, 2, 1, 1, 1, 1];
for (let t = 0; t < 400; t++) {
  const n = 1 + Math.floor(R() * 8), post = Object.fromEntries(LANDS.map(c => [c, any(T).all])), base = R() < 0.7 ? 0.02 : 2 + R() * 8, market = [], size = 60 + Math.floor(R() * R() * 940);
  while (market.length < size) { let w = R() * 96, c = 0; while ((w -= weight[c]) > 0) c++; const from = LANDS[Math.min(c, 13)], s = `${from}-${Math.floor(R() * size * weight[Math.min(c, 13)] / 70)}`; market.push({ id: String(market.length), seller: s, from, price: Math.round((base + R() * R() * Math.max(0.4, base)) * 100) / 100, qty: 1 + Math.floor(R() * R() * 5), vat: 0 }); }
  market.sort((a, b) => a.price - b.price + (R() - 0.5) * 0.011); // the real order is off by a cent now and then, too
  const group = l => { const by = new Map(); l.forEach(o => { if (!by.has(o.seller)) by.set(o.seller, { from: o.from, tiers: post[o.from], offers: [] }); by.get(o.seller).offers.push(o); }); return [...by.values()]; };
  const seen = new Set(market.slice(0, 50)), h = BEST.hunt(c => (weight[LANDS.indexOf(+c)] || 1) / 96), low = market.length > 50 ? BEST.floor(market.slice(0, 50).map(o => o.price)) : Infinity, start = BEST.plans(group([...seen]), n); let k = 0, end;
  for (; k < 60; k++) {
    const s = group([...seen]), x = h.next(BEST.plans(s, n), n, post, low, s); end = x; if (!x.ask.length) break;
    const part = market.filter(o => x.ask.includes(String(o.from))), page = part.slice(0, 50); page.forEach(o => seen.add(o)); h.got(x.ask, page.map(o => o.price), part.length <= 50);
  }
  const cost = l => { const p = BEST.plans(group(l), n); return p.length ? p[p.length - 1].cost : Infinity; }, a = cost([...seen]), b = cost(market);
  if (!end.open.length && a > b + 0.005) wrong('the search missed something', t, a, b);
  if (end.open.length && a > b + 0.005) console.log(`  not proven and not the best: ${a.toFixed(2)} instead of ${b.toFixed(2)}`);
  pages += k; most = Math.max(most, k); if (!start.length || a < start[start.length - 1].cost - 0.005) better++;
}
console.log(`best buy: 600 trials, ${bad} wrong, ${mixes} were a mix of sellers, ${sure} certain without the rest of the list; search: 400 markets, ${(pages / 400).toFixed(1)} pages on average, ${most} at most, ${better} got cheaper`);
process.exit(bad ? 1 : 0);
