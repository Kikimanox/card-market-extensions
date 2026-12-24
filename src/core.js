/* Optimizer v2 core: shipping tiers, model preparation, exact MILP (HiGHS) and DP fallback.
   Pure JS, no DOM, so it runs in the userscript and in Node tests. */
const CMO = (() => {
  const EPS_SHIP = 0.0001; // tiny tie-break: among equal totals prefer fewer shipments
  const BIG = 1000; // cost per copy we could not find at all (keeps the model feasible)

  const money = s => {
    if (typeof s === 'number') return s;
    const t = String(s).replace(/[^\d,.]/g, '');
    // Cardmarket format: 1.234,56
    return parseFloat(t.replace(/\./g, '').replace(',', '.'));
  };
  const salesNum = s => {
    const m = String(s || '').match(/([\d.,]+)\s*K/i);
    return m ? parseFloat(m[1].replace(',', '.')) * 1000 : (parseInt(s, 10) || 0);
  };
  // Cardmarket help: letter up to 20 g = max 4 cards, 50 g = 17, 100 g = 40.
  const cardsForWeight = g => (g <= 20 ? 4 : g <= 50 ? 17 : g <= 100 ? 40 : Math.max(40, Math.floor((g - 11) / 2.2)));

  // what a tier costs the optimiser: its price plus an optional bias (a small preference for the main address)
  const tcost = t => t.price + (t.bias || 0);
  function pruneTiers(list) {
    return list.filter(a => !list.some(b => b !== a && b.maxCards >= a.maxCards && b.maxValue >= a.maxValue && tcost(b) <= tcost(a) &&
      (b.maxCards > a.maxCards || b.maxValue > a.maxValue || tcost(b) < tcost(a) || list.indexOf(b) < list.indexOf(a))));
  }
  /* Shipping to several addresses: every tier is tagged with its address, and each package goes where it is
     cheapest. parts: [{ dest, tiers: {all, tracked}, bias }], the main address first (it wins ties). */
  function mergeTiers(parts) {
    const tag = (list, p) => list.map(t => Object.assign({}, t, { dest: p.dest, bias: p.bias || 0 }));
    return { all: pruneTiers(parts.flatMap(p => tag(p.tiers.all, p))), tracked: pruneTiers(parts.flatMap(p => tag(p.tiers.tracked, p))) };
  }

  // methods: raw objects from help.cardmarket.com/api/shippingCosts
  function makeTiers(methods) {
    const all = (methods || []).filter(m => !m.isVirtual).map(m => ({
      name: m.name, tracked: !!m.isTracked, letter: !!m.isLetter,
      maxCards: cardsForWeight(m.maxWeight), maxWeight: m.maxWeight, maxValue: money(m.maxValue), price: money(m.price),
    })).filter(t => isFinite(t.price) && isFinite(t.maxValue));
    return { all: pruneTiers(all), tracked: pruneTiers(all.filter(t => t.tracked)) };
  }

  function shipFor(tiers, count, value) {
    let best = null;
    for (const t of tiers) if (t.maxCards >= count && t.maxValue + 1e-9 >= value && (!best || tcost(t) < tcost(best))) best = t;
    return best;
  }

  /* input: {cards:[{key,name,need}], offers:[{key, seller, country, price, qty, sales, trackedOnly, customs, cannotBuy, ...}],
             tiers:{country:{all,tracked}}, opts:{excludeCustoms, excludeSellers:[], excludeCountries:[], minSales, capExtra}}
     capExtra: keep this many copies beyond need per seller/card (what-if +1). */
  function prepare(input) {
    const { cards, offers, tiers } = input;
    const o = Object.assign({ excludeCustoms: true, excludeSellers: [], excludeCountries: [], minSales: 0, capExtra: 1 }, input.opts || {});
    const idx = new Map(cards.map((c, i) => [c.key, i]));
    const cap = cards.map(c => c.need + o.capExtra);
    const exS = new Set(o.excludeSellers), exC = new Set(o.excludeCountries);
    // offers already in the buyer's Cardmarket cart (offer id -> copies): the solver must keep them
    const keep = o.keep instanceof Map ? o.keep : new Map();
    const kq = of => Math.min(of.qty, keep.get(of.id) || 0);
    const stats = { offers: 0, cannotBuy: 0, customs: 0, noShipping: 0, excluded: 0, lowSales: 0, sellers: 0, dominated: 0 };
    const S = new Map();
    for (const of of offers) {
      const c = idx.get(of.key);
      if (c === undefined || cap[c] <= 0) continue;
      stats.offers++;
      if (of.cannotBuy) { stats.cannotBuy++; continue; }
      if (of.customs && o.excludeCustoms) { stats.customs++; continue; }
      if (!of.country || !tiers[of.country]) { stats.noShipping++; continue; }
      if (exS.has(of.seller) || exC.has(of.country)) { stats.excluded++; continue; }
      if (salesNum(of.sales) < o.minSales) { stats.lowSales++; continue; }
      if (!(of.price >= 0) || !(of.qty >= 1)) continue;
      const k = of.seller + '|' + of.country;
      if (!S.has(k)) S.set(k, { name: of.seller, country: of.country, sales: of.sales, trackedOnly: false, pro: false, byCard: cards.map(() => []) });
      const s = S.get(k);
      if (of.trackedOnly) s.trackedOnly = true;
      if (of.pro) s.pro = true;
      if (kq(of)) s.kept = true;
      s.byCard[c].push(of);
    }
    let sellers = [];
    for (const s of S.values()) {
      s.offers = [];
      let n = 0, v = 0;
      s.byCard.forEach((list, c) => {
        // offers already in the cart first, then the cheapest
        list.sort((a, b) => (kq(b) > 0) - (kq(a) > 0) || a.price - b.price);
        let left = Math.max(cap[c], list.reduce((a, of) => a + kq(of), 0));
        for (const of of list) {
          if (left <= 0) break;
          const lot = of.lot > 1 && kq(of) % of.lot === 0 ? of.lot : 0; // only sold so many at once
          const q = lot ? Math.floor(Math.min(of.qty, cap[c]) / lot) * lot : Math.min(of.qty, left);
          if (!q) continue;
          const x = { c, price: of.price, qty: q, ref: of };
          if (lot) x.lot = lot;
          if (kq(of)) x.keep = Math.min(kq(of), q);
          s.offers.push(x);
          if (!lot) left -= q; // dearer single copies can still be needed next to a lot
          n += q; v += q * of.price;
        }
      });
      delete s.byCard;
      if (!s.offers.length) continue;
      const base = s.trackedOnly ? tiers[s.country].tracked : tiers[s.country].all;
      s.tiersFull = base;
      // tiers as they matter for this seller (capacity/value beyond what it can supply is irrelevant)
      s.tiers = pruneTiers(base.map(t => Object.assign({}, t, { maxCards: Math.min(t.maxCards, n), maxValue: Math.min(t.maxValue, v + 0.005) })));
      if (!s.tiers.length) { stats.noShipping++; continue; }
      s.maxUnits = n;
      sellers.push(s);
    }
    // Exact pruning: a seller selling only one of the wanted cards is useless if `need` other single-card
    // sellers from the same country (same shipping) beat it copy for copy: one of them is always unused.
    const groups = new Map();
    for (const s of sellers) {
      const cs = new Set(s.offers.map(x => x.c));
      if (cs.size !== 1 || s.kept || s.offers.some(x => x.lot)) continue; // a seller with copies already in the cart, or lots, is never pruned
      const c = s.offers[0].c;
      const units = [];
      for (const x of s.offers) for (let q = 0; q < x.qty; q++) units.push(x.price);
      const P = [0];
      units.forEach((p, i) => P.push(P[i] + p));
      s._P = P; s._L = units.length; s._c = c;
      const g = c + '|' + s.country + '|' + (s.trackedOnly ? 'T' : 'A');
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(s);
    }
    const drop = new Set();
    if (!o.noPrune) for (const list of groups.values()) {
      const c = list[0]._c, need = cap[list[0]._c];
      list.sort((a, b) => a._P[1] - b._P[1] || b._L - a._L);
      const kept = [];
      for (const s of list) {
        let dom = 0;
        for (const k of kept) {
          if (k._L < s._L) continue;
          let ok = true;
          for (let i = 1; i <= s._L; i++) if (k._P[i] > s._P[i] + 1e-9) { ok = false; break; }
          if (ok && ++dom >= need) break;
        }
        if (dom >= need) drop.add(s); else kept.push(s);
      }
    }
    stats.dominated = drop.size;
    sellers = sellers.filter(s => !drop.has(s));
    stats.sellers = sellers.length;
    return { cards, sellers, stats };
  }

  const fmt = x => {
    const s = (Math.round(x * 10000) / 10000).toString();
    return s.includes('e') ? x.toFixed(6) : s;
  };

  // CPLEX LP text for HiGHS. needs: array per card. opt.maxShipments limits the number of packages.
  function buildLP(model, needs, opt = {}) {
    const obj = [], rows = [], bounds = [], gen = [], bin = [];
    const cols = { x: [], y: [], z: [] };
    const dem = needs.map(() => []);
    const allY = [];
    const remain = needs.slice(); // copies already in the cart are forced, never beyond what is needed
    model.sellers.forEach((s, si) => {
      const ys = s.tiers.map((t, ti) => { const n = 'y' + cols.y.length; cols.y.push({ si, ti }); obj.push([tcost(t) + EPS_SHIP, n]); bin.push(n); allY.push(n); return n; });
      const cnt = [], val = [];
      s.offers.forEach((x, oi) => {
        if (!needs[x.c]) return;
        const n = 'x' + cols.x.length; cols.x.push({ si, oi });
        obj.push([x.price, n]); dem[x.c].push(n); cnt.push([1, n]); val.push([x.price, n]);
        const lo = x.keep ? Math.min(x.keep, x.qty, remain[x.c]) : 0;
        if (lo) remain[x.c] -= lo;
        bounds.push(`${lo} <= ${n} <= ${x.qty}`); gen.push(n);
        if (x.lot) { const w = 'w' + n; rows.push([`s${n}`, [[1, n], [-x.lot, w]], '=', 0]); bounds.push(`0 <= ${w} <= ${x.qty / x.lot}`); gen.push(w); }
        const u = Math.min(x.qty, needs[x.c]);
        rows.push([`l${n}`, [[1, n], ...ys.map(y => [-u, y])], '<=', 0]);
      });
      if (!cnt.length) return;
      rows.push([`c${si}`, [...cnt, ...s.tiers.map((t, ti) => [-t.maxCards, ys[ti]])], '<=', 0]);
      rows.push([`v${si}`, [...val, ...s.tiers.map((t, ti) => [-t.maxValue, ys[ti]])], '<=', 0]);
      if (ys.length > 1) rows.push([`o${si}`, ys.map(y => [1, y]), '<=', 1]);
    });
    needs.forEach((nd, c) => {
      if (!nd) return;
      const z = 'z' + c; cols.z.push(c);
      obj.push([BIG, z]); bounds.push(`0 <= ${z} <= ${nd}`);
      rows.push([`d${c}`, [...dem[c].map(n => [1, n]), [1, z]], '=', nd]);
    });
    if (opt.maxShipments) rows.push(['k', allY.map(y => [1, y]), '<=', opt.maxShipments]);
    const expr = terms => {
      const out = [];
      terms.forEach(([a, n], i) => {
        const t = (a < 0 ? '- ' : (i ? '+ ' : '')) + fmt(Math.abs(a)) + ' ' + n;
        out.push(t);
      });
      const lines = [];
      for (let i = 0; i < out.length; i += 8) lines.push(' ' + out.slice(i, i + 8).join(' '));
      return lines.join('\n');
    };
    const L = ['Minimize', ' obj:', expr(obj), 'Subject To'];
    for (const [name, terms, sense, rhs] of rows) L.push(` ${name}:`, expr(terms), ` ${sense} ${fmt(rhs)}`);
    L.push('Bounds', ...bounds.map(b => ' ' + b));
    if (gen.length) { L.push('General'); for (let i = 0; i < gen.length; i += 20) L.push(' ' + gen.slice(i, i + 20).join(' ')); }
    if (bin.length) { L.push('Binary'); for (let i = 0; i < bin.length; i += 20) L.push(' ' + bin.slice(i, i + 20).join(' ')); }
    L.push('End');
    return { lp: L.join('\n'), cols };
  }

  // Turn chosen copies per seller into a readable plan, recomputing shipping from the full tier list.
  function planFrom(model, needs, take /* Map si -> [[oi, qty]] */, meta = {}) {
    const shipments = [];
    let cardsCost = 0, shipCost = 0;
    const got = needs.map(() => 0);
    for (const [si, list] of take) {
      const s = model.sellers[si];
      const items = new Map();
      let count = 0, value = 0;
      for (const [oi, q] of list) {
        if (q <= 0) continue;
        const x = s.offers[oi];
        if (!items.has(x.c)) items.set(x.c, { c: x.c, card: model.cards[x.c], qty: 0, cost: 0, lines: [] });
        const it = items.get(x.c);
        it.qty += q; it.cost += q * x.price; it.lines.push({ qty: q, price: x.price, ref: x.ref });
        count += q; value += q * x.price; got[x.c] += q;
      }
      if (!count) continue;
      const tier = shipFor(s.tiersFull, count, value);
      shipments.push({ seller: s.name, country: s.country, sales: s.sales, trackedOnly: s.trackedOnly, pro: s.pro,
        items: [...items.values()].sort((a, b) => a.c - b.c), count, value, tier });
      cardsCost += value; shipCost += tier ? tier.price : NaN;
    }
    shipments.sort((a, b) => (b.value + (b.tier ? b.tier.price : 0)) - (a.value + (a.tier ? a.tier.price : 0)));
    const missing = needs.map((n, c) => ({ c, card: model.cards[c], missing: Math.max(0, n - got[c]) })).filter(m => m.missing > 0);
    return Object.assign({ total: cardsCost + shipCost, cardsCost, shipCost, shipments, missing }, meta);
  }

  async function solveMILP(highs, model, needs, opt = {}) {
    const t0 = Date.now();
    const { lp, cols } = buildLP(model, needs, opt);
    // opt.gap: how many euros above the best is good enough (big lists, in between); nothing given = exact
    const options = { mip_rel_gap: 0, mip_abs_gap: opt.gap || 1e-6, time_limit: opt.timeLimit || 60, output_flag: false };
    const sol = await highs.solve(lp, options);
    const ms = Date.now() - t0;
    if (!/Optimal|Time limit|Interrupt/i.test(sol.Status) || !sol.Columns) return { status: sol.Status, ms, total: Infinity, shipments: [], missing: [] };
    const take = new Map();
    cols.x.forEach(({ si, oi }, i) => {
      const v = Math.round(sol.Columns['x' + i]?.Primal || 0);
      if (v > 0) { if (!take.has(si)) take.set(si, []); take.get(si).push([oi, v]); }
    });
    return planFrom(model, needs, take, { status: sol.Status, ms, solver: 'HiGHS', exact: /Optimal/i.test(sol.Status), vars: cols.x.length + cols.y.length });
  }

  // Exact DP over sellers (state = copies still needed). Only for small lists: states = prod(need+1).
  function solveDP(model, needs, opt = {}) {
    const t0 = Date.now();
    const n = needs.length, rad = needs.map(d => d + 1);
    const P = rad.reduce((a, b) => a * b, 1);
    if (P > (opt.maxStates || 200000)) return null;
    const enc = v => v.reduce((acc, x, i) => acc * rad[i] + x, 0);
    const dec = st => { const v = new Array(n); for (let i = n - 1; i >= 0; i--) { v[i] = st % rad[i]; st = Math.floor(st / rad[i]); } return v; };
    const K = (opt.maxShipments || 99);
    let dp = new Float64Array(P).fill(Infinity), ships = new Int16Array(P);
    dp[0] = 0;
    const layers = [];
    model.sellers.forEach((s) => {
      // units per card sorted, with offer index
      const units = needs.map(() => []);
      s.offers.forEach((x, oi) => { for (let q = 0; q < x.qty; q++) units[x.c].push([x.price, oi]); });
      units.forEach(u => u.sort((a, b) => a[0] - b[0]));
      const pre = units.map(u => { const p = [0]; u.forEach((x, i) => p.push(p[i] + x[0])); return p; });
      const avail = units.map((u, c) => Math.min(u.length, needs[c]));
      const opts = [];
      const rec = (i, cur) => {
        if (i === n) {
          const tot = cur.reduce((a, b) => a + b, 0);
          if (!tot) return;
          const val = cur.reduce((a, x, j) => a + pre[j][x], 0);
          const t = shipFor(s.tiersFull, tot, val);
          if (t) opts.push([cur.slice(), val + tcost(t) + EPS_SHIP]);
          return;
        }
        for (let x = 0; x <= avail[i]; x++) { cur[i] = x; rec(i + 1, cur); }
        cur[i] = 0;
      };
      rec(0, new Array(n).fill(0));
      const nd = dp.slice(), ns = ships.slice(), ch = new Map();
      for (let st = 0; st < P; st++) {
        const base = dp[st];
        if (base === Infinity || ships[st] >= K) continue;
        const b = dec(st);
        for (const [a, c] of opts) {
          let ok = true;
          for (let i = 0; i < n; i++) if (b[i] + a[i] > needs[i]) { ok = false; break; }
          if (!ok) continue;
          const to = enc(b.map((x, i) => x + a[i]));
          if (base + c < nd[to] - 1e-9) { nd[to] = base + c; ns[to] = ships[st] + 1; ch.set(to, [st, a]); }
        }
      }
      layers.push({ ch, units });
      dp = nd; ships = ns;
    });
    let st = enc(needs);
    if (dp[st] === Infinity) return { status: 'Infeasible', total: Infinity, shipments: [], missing: needs.map((m, c) => ({ c, card: model.cards[c], missing: m })), ms: Date.now() - t0 };
    const take = new Map();
    for (let L = layers.length - 1; L >= 0; L--) {
      const got = layers[L].ch.get(st);
      if (!got) continue;
      const [prev, a] = got;
      const per = new Map();
      a.forEach((q, c) => layers[L].units[c].slice(0, q).forEach(([, oi]) => per.set(oi, (per.get(oi) || 0) + 1)));
      take.set(L, [...per.entries()]);
      st = prev;
    }
    return planFrom(model, needs, take, { status: 'Optimal', ms: Date.now() - t0, solver: 'DP', exact: true });
  }

  /* Price cutoff for one card: no copy priced above it can be in the cheapest cart.
     Proof: take any cart that buys a copy at price p from seller A. Drop it (A's shipping can only fall)
     and buy one copy instead from a seller B the cart does not use at all, as its own 1-card package,
     costing c_B + ship1(B). The cart uses at most `totalCopies` sellers and needs at most `need`
     such swaps, so among the K = totalCopies + need cheapest such B, enough are unused. If p is above
     the K-th value, every swap saves money, so p is never part of the optimum (without a package limit).
     rows: offers seen so far for this card (any order); same filters as prepare(). */
  function cutoff(rows, need, totalCopies, tiers, opts = {}) {
    const o = Object.assign({ excludeCustoms: true, excludeSellers: [], excludeCountries: [], minSales: 0 }, opts);
    const exS = new Set(o.excludeSellers), exC = new Set(o.excludeCountries);
    const best = new Map();
    for (const r of rows) {
      if (r.cannotBuy || (r.customs && o.excludeCustoms) || !tiers[r.country]) continue;
      if (exS.has(r.seller) || exC.has(r.country) || salesNum(r.sales) < o.minSales) continue;
      if (!(r.price >= 0) || !(r.qty >= 1)) continue;
      const t = shipFor(r.trackedOnly ? tiers[r.country].tracked : tiers[r.country].all, 1, r.price);
      if (!t) continue;
      const k = r.seller + '|' + r.country, v = r.price + tcost(t);
      if (!best.has(k) || v < best.get(k)) best.set(k, v);
    }
    const K = totalCopies + need;
    if (best.size < K) return Infinity;
    const vals = [...best.values()].sort((a, b) => a - b);
    return vals[K - 1] + 0.001;
  }

  /* What a buyer gets by hand: every copy at its cheapest price wherever it is, then each seller's
     shipping on top. Shown next to the optimum so the saving from bundling is visible. */
  function naiveCart(model, needs) {
    const take = new Map();
    needs.forEach((need, c) => {
      if (!(need > 0)) return;
      const units = [];
      model.sellers.forEach((s, si) => s.offers.forEach((x, oi) => {
        if (x.c === c) for (let q = 0, k = x.lot || 1; q < x.qty; q += k) units.push({ si, oi, p: x.price, k });
      }));
      units.sort((a, b) => a.p - b.p);
      let left = need;
      for (const u of units) {
        if (!left) break;
        if (u.k > left) continue;
        if (!take.has(u.si)) take.set(u.si, new Map());
        const m = take.get(u.si);
        m.set(u.oi, (m.get(u.oi) || 0) + u.k); left -= u.k;
      }
    });
    return planFrom(model, needs, new Map([...take].map(([si, m]) => [si, [...m]])), { naive: true });
  }

  /* What sellers write next to an offer, as far as it changes what one can buy. lot: only so many at once ("Playsets only"
     = 4), no: not for sale ("reserved for Max"), min: least worth of an order in euros. The rest is advertising. */
  const ONLY = '(?:only|just|exclusively|nur|ausschlie(?:ß|ss)lich|solo|sólo|solamente|soltanto|[uú]nicamente|uniquement|seulement|exclusivement|apenas|só|somente|alleen|enkel)';
  const FOUR = '(?:play[ -]?sets?|sets? of (?:4|four)|4er[ -]?sets?|x ?4|4 ?x|vierers?[ -]?sets?)(?! ?\\d)(?!\\W*(?:left|available|in stock|noch|übrig|verf|restant|dispo))';
  const GLUE = '(?:\\W+(?:sold|sell|selling|sale|for|as|in|by|a|an|the|full|whole|complete|vendo|vendu|vendus|venta|en|de|par|al?|il|un|una|per|completi?|completos?|als?|im|ganze[ns]?|komplette[ns]?|volle[ns]?|verkaufe|verkauf|te koop))*';
  const LOT = new RegExp(`(?<![\\wäöüß])${ONLY}${GLUE}\\W+${FOUR}|${FOUR}${GLUE}\\W+${ONLY}(?![\\wäöüß])|${FOUR}\\W+(?:no|not|kein|keine|pas|nicht)\\W+(?:\\w+\\W+){0,2}?(?:singles?|einzel\\w*|unit\\w*|suelt\\w*)`, 'i');
  const KEPT = /\br[eé]serv(?:ed|iert|ée?|ad[oa]|at[oa])(?![a-zà-ÿ])|\b(?:do not|don.?t|please not) (?:buy|order)\b|\bnot for sale\b|\bnicht (?:kaufen|bestellen)\b|\bunverk(?:ä|ae)uflich\b|\bno comprar\b|\bnon (?:comprare|acquistare)\b|\bne pas (?:acheter|commander)\b/i;
  const LEAST = /(?:\bmin(?:dest\w*|imum|imo|imal\w*|imale)?\b|m[íi]nimo\b)[^\n\d€]{0,26}(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:€|eur\b|euros?\b)|(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:€|eur|euros?)\s*(?:min\b|minimum|mindest|m[íi]nimo)/i;
  function noteOf(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim(), m = t.match(LEAST);
    return { note: t.slice(0, 160), lot: LOT.test(t) ? 4 : 1, no: KEPT.test(t), min: m ? parseFloat((m[1] || m[2]).replace(',', '.')) : 0 };
  }

  /* How much of all offers comes from a seller country (two fully recorded markets, December 2026). Cardmarket answers with
     50 offers at a time, so a big country crowds the small ones out of an answer. together: the countries of a list, the most
     promising first, that can be asked at once: the first one, and more as long as all of them hold no more than `limit`. */
  const SHARE = { Germany: 0.27, Italy: 0.22, Spain: 0.16, France: 0.07, Netherlands: 0.05, Greece: 0.04, Portugal: 0.035, Austria: 0.03, Belgium: 0.02, Poland: 0.015, Slovakia: 0.01, 'Czech Republic': 0.01 }, share = name => SHARE[name] || 0.005;
  function together(list, limit, part = share) {
    const out = []; let sum = 0;
    for (const c of list) if (!out.length || sum + part(c) <= limit) { out.push(c); sum += part(c); }
    return out;
  }

  return { money, salesNum, cardsForWeight, makeTiers, mergeTiers, shipFor, prepare, cutoff, naiveCart, buildLP, solveMILP, solveDP, planFrom, noteOf, share, together };
})();
if (typeof module !== 'undefined') module.exports = CMO;
