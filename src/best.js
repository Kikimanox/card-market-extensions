/* The cheapest way to buy n copies of one card, post included: from one seller or a mix of several. Exact, not a guess:
   for every seller the price of 1, 2... n copies (cheapest copies first, plus the letter that fits), then the best
   combination of sellers. Pure logic, no page (test/test_best.js checks it against trying everything). */
const BEST = (() => {
  // what 1..n copies from one seller cost. s: { offers: [{ id, price, qty, vat }], tiers }
  function ladder(s, n) {
    const list = s.offers.filter(o => o.qty > 0).sort((a, b) => a.price * (1 + (a.vat || 0)) - b.price * (1 + (b.vat || 0))), out = [null], take = new Map();
    let i = 0, left = list.length ? list[0].qty : 0, value = 0, vat = 0;
    for (let k = 1; k <= n; k++) {
      while (i < list.length && left < 1) { i++; left = i < list.length ? list[i].qty : 0; }
      if (i >= list.length) break;
      const o = list[i]; left--; value += o.price; vat += o.price * (o.vat || 0); take.set(o.id, (take.get(o.id) || 0) + 1);
      const m = CMO.shipFor(s.tiers, k, value);
      out.push(m ? { n: k, cards: value + vat, post: m.price, cost: value + vat + m.price, method: m, take: new Map(take) } : null);
    }
    return out;
  }
  /* The cheapest plan for each number of packages: [{ packages, cost, parts: [{ seller, n, cards, post, cost, take }] }],
     fewest packages first; only plans that are cheaper than every one with fewer packages. The last one is the cheapest. */
  function plans(sellers, n) {
    const best = Array.from({ length: n + 1 }, () => Array(n + 1).fill(null)); // [packages][copies]
    best[0][0] = { cost: 0, parts: [] };
    for (const s of sellers) {
      const steps = ladder(s, n);
      for (let p = n; p >= 1; p--) for (let j = n; j >= p; j--) for (let k = 1; k <= j && k < steps.length; k++) {
        const o = steps[k], b = o && best[p - 1][j - k]; if (!b) continue;
        const cost = b.cost + o.cost; if (!best[p][j] || cost < best[p][j].cost - 1e-9) best[p][j] = { cost, parts: [...b.parts, Object.assign({ seller: s }, o)] };
      }
    }
    const out = [];
    for (let p = 1; p <= n; p++) { const x = best[p][n]; if (x && (!out.length || x.cost < out[out.length - 1].cost - 0.004)) out.push({ packages: p, cost: x.cost, parts: x.parts.slice().sort((a, b) => b.n - a.n || a.cost - b.cost) }); }
    // the cheapest cost for fewer copies, for the question below
    out.upTo = Array.from({ length: n + 1 }, (_, j) => Math.min(...best.map(r => (r[j] ? r[j].cost : Infinity))));
    return out;
  }
  /* Can an offer that is not loaded yet beat this? The list goes by price, so every further card costs at least `price`;
     post(k, value) is the cheapest letter for k cards from anywhere. */
  function certain(list, n, price, post) {
    if (!list.length) return false;
    const known = list.upTo, unseen = [Infinity];
    for (let j = 1; j <= n; j++) { unseen[j] = Infinity; for (let k = 1; k <= j; k++) unseen[j] = Math.min(unseen[j], k * price + post(k, k * price) + Math.min(known[j - k], unseen[j - k])); }
    return unseen[n] >= list[list.length - 1].cost - 0.004;
  }
  return { ladder, plans, certain };
})();
if (typeof module !== 'undefined') module.exports = BEST;
