/* The cheapest way to buy n copies of one card, post included: from one seller or a mix of several. Exact, not a guess:
   for every seller the price of 1, 2... n copies (cheapest copies first, plus the letter that fits), then the best
   combination of sellers. Pure logic, no page (test/test_best.js checks it against trying everything). */
const BEST = (() => {
  // what 1..n copies from one seller cost. s: { offers: [{ id, price, qty, vat, lot }], tiers }; lot: only so many at once
  function ladder(s, n) {
    const list = s.offers.filter(o => o.qty > 0).sort((a, b) => a.price * (1 + (a.vat || 0)) - b.price * (1 + (b.vat || 0))), out = [null], take = new Map();
    if (list.some(o => o.lot > 1)) return lots(s, list, n);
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
  /* The same when some of it is only sold in lots ("Playsets only"): every number of lots, the rest one by one. A lot may
     bring more copies than wanted, that can still be the cheapest way. take holds what is really bought. */
  function lots(s, list, n) {
    const packs = list.filter(o => o.lot > 1), ones = list.filter(o => !(o.lot > 1)), out = Array(n + 1).fill(null);
    const go = (i, got, value, vat, take) => {
      if (i < packs.length) { const o = packs[i]; for (let k = 0; k * o.lot <= o.qty && (!k || (k - 1) * o.lot < n); k++) go(i + 1, got + k * o.lot, value + k * o.lot * o.price, vat + k * o.lot * o.price * (o.vat || 0), k ? [...take, [o.id, k * o.lot]] : take); return; }
      const t = new Map(take); let j = 0, left = ones.length ? ones[0].qty : 0, at = 0, c = got, v = value, w = vat;
      for (let k = 1; k <= n; k++) {
        while (c < k) { while (at < ones.length && left < 1) { at++; left = at < ones.length ? ones[at].qty : 0; } if (at >= ones.length) return; const o = ones[at]; left--; j++; c++; v += o.price; w += o.price * (o.vat || 0); t.set(o.id, (t.get(o.id) || 0) + 1); }
        const m = CMO.shipFor(s.tiers, c, v); if (m && (!out[k] || v + w + m.price < out[k].cost - 1e-9)) out[k] = { n: k, cards: v + w, post: m.price, cost: v + w + m.price, method: m, take: new Map(t) };
      }
    };
    go(0, 0, 0, 0, []); return out;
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
  /* Where could something cheaper still be? lands: seller countries that are not read to the end, [{ key, price, tiers }]:
     every offer from there that is not on the page costs at least `price`. sellers: the ones the plans were made from, with
     `from` = their country; they can have more copies too, and those would travel in the same letter. Returns the countries
     that could still beat the plans, the most promising first, with the lowest total they could lead to. None left = the
     best buy is proven. */
  function open(list, n, lands, sellers = []) {
    const now = list.upTo ? list.upTo[n] : Infinity, by = new Map(lands.map(l => [String(l.key), l])), post = (l, k) => { const m = CMO.shipFor(l.tiers, k, k * l.price); return m ? m.price : Infinity; };
    // the cheapest package of k copies with something unseen in it: a seller nobody has seen yet, or a known one with more copies
    const parcel = new Map(lands.map(l => [l.key, Array.from({ length: n + 1 }, (_, k) => (k ? k * l.price + post(l, k) : Infinity))])), steps = [];
    for (const s of sellers) {
      const l = by.get(String(s.from)), more = l ? [{ id: '?', price: l.price, qty: n, vat: 0 }] : [], x = ladder(l ? Object.assign({}, s, { offers: [...s.offers, ...more] }) : s, n); steps.push(x);
      if (l) x.forEach((o, k) => { if (o && o.take.has('?')) parcel.get(l.key)[k] = Math.min(parcel.get(l.key)[k], o.cost); });
    }
    const any = Array(n + 1).fill(Infinity); any[0] = 0; // the least j copies can cost, whatever is still unseen
    for (const x of steps) for (let j = n; j >= 1; j--) for (let k = 1; k <= j && k < x.length; k++) if (x[k]) any[j] = Math.min(any[j], any[j - k] + x[k].cost);
    for (let j = 1; j <= n; j++) for (const c of parcel.values()) for (let k = 1; k <= j; k++) any[j] = Math.min(any[j], any[j - k] + c[k]);
    return lands.map(l => ({ key: l.key, low: Math.min(...parcel.get(l.key).map((c, k) => (k ? c + any[n - k] : Infinity))) })).filter(x => x.low < now - 0.004).sort((a, b) => a.low - b.low);
  }
  /* The search for something cheaper: which seller countries to ask next. An answer has the 50 cheapest offers of the countries
     asked, so several are asked at once as long as they hold at most 40 % of all offers. If one could still beat the plans
     after that, it is asked again in a smaller group, at last alone. On two fully recorded markets that proved the best buy
     of 4 copies with 1.5 pages on average and 5 at most. */
  function hunt(part) { // part(country): how much of all offers it holds
    const level = new Map(), done = new Set(), cap = new Map(), most = c => (cap.has(c) ? cap.get(c) : 0.4);
    return {
      /* post: { country: its shipping steps }, floor: what every offer that is not loaded yet costs at least.
         -> { open: countries that could still beat the plans, ask: those to ask now, low: the least it could cost then };
         open without ask = it cannot be told */
      next(list, n, post, floor, sellers) {
        const left = open(list, n, Object.keys(post).filter(c => !done.has(c)).map(c => ({ key: c, price: Math.max(floor, level.get(c) || 0), tiers: post[c] })), sellers), can = left.map(x => x.key).filter(c => most(c) > 0);
        return { open: left.map(x => x.key), ask: CMO.together(can, can.length ? most(can[0]) : 0, part), low: left.length ? left[0].low : Infinity };
      },
      // the answer: prices of the offers in the order they came; all = there were no more
      got(ask, prices, all) {
        const low = floor(prices) || 0, limit = most(ask[0]);
        ask.forEach(c => { if (all) done.add(c); else { level.set(c, Math.max(level.get(c) || 0, low)); cap.set(c, ask.length === 1 ? 0 : limit / 3); } });
      },
    };
  }
  /* A list in order of price, as Cardmarket sends it: what does every further offer cost at least? The order is off by a cent
     here and there (seen live), so the largest slip is taken off. null = this list is not sorted by price. */
  function floor(prices) {
    let top = 0, slip = 0; for (const p of prices) if (isFinite(p)) { slip = Math.max(slip, top - p); top = Math.max(top, p); }
    return slip > Math.max(0.05, top * 0.1) ? null : Math.max(0, top - slip);
  }
  return { ladder, plans, open, floor, hunt };
})();
if (typeof module !== 'undefined') module.exports = BEST;
