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
  const sellers = Array.from({ length: 2 + Math.floor(R() * 5) }, (_, i) => { const x = any(T); return { tiers: R() < 0.1 ? x.tracked : x.all, offers: Array.from({ length: 1 + Math.floor(R() * 2) }, (_, k) => ({ id: `${i}-${k}`, price: Math.round((dear ? 6 + R() * 9 : 0.02 + R() * 2.5) * 100) / 100, qty: 1 + Math.floor(R() * 4), vat: R() < 0.08 ? 0.22 : 0 })) }; });
  const p = BEST.plans(sellers, n), b = brute(sellers, n), low = Math.min(Infinity, ...Object.values(b)), last = p[p.length - 1];
  if ((last ? last.cost : Infinity) - low > 0.0051 || (!last && low < Infinity)) wrong('total', t, last && last.cost, low);
  for (const x of p) {
    const at = Math.min(...Object.entries(b).filter(([k]) => +k <= x.packages).map(e => e[1])); if (Math.abs(x.cost - at) > 0.0051) wrong(`with ${x.packages} packages`, t, x.cost, at);
    if (x.parts.reduce((a, q) => a + q.n, 0) !== n || Math.abs(x.parts.reduce((a, q) => a + q.cost, 0) - x.cost) > 1e-6 || x.parts.some(q => [...q.take].some(([id, k]) => k > q.seller.offers.find(o => o.id === id).qty))) wrong('parts do not add up', t);
  }
  if (last && last.packages > 1) mixes++;
  // "no offer further down can beat this" has to hold for whatever comes at the last price or above
  const end = Math.max(...sellers.flatMap(s => s.offers.map(o => o.price))), post = (k, v) => Math.min(...T.map(x => { const m = CMO.shipFor(x.all, k, v); return m ? m.price : Infinity; }));
  if (last && BEST.certain(p, n, end, post)) {
    sure++;
    for (let i = 0; i < 6; i++) { const more = [...sellers, { tiers: T[i].all, offers: [{ id: 'x', price: end + R() * 0.2, qty: 8, vat: 0 }] }, { tiers: T[5 - i].all, offers: [{ id: 'y', price: end, qty: 2, vat: 0 }] }], q = BEST.plans(more, n); if (q[q.length - 1].cost < last.cost - 0.0051) wrong('was not certain', t); }
  }
}
console.log(`best buy: 600 trials, ${bad} wrong, ${mixes} were a mix of sellers, ${sure} certain without the rest of the list`);
process.exit(bad ? 1 : 0);
