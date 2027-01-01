// ==UserScript==
// @name         Cardmarket Optimizer v2
// @namespace    kiki.cardmarket.optimizer
// @version      4.7.0
// @description  One Piece cards on Cardmarket: cheapest cart for a want list, real version and post on every offer, best buy for several copies, card languages on and off, want lists as a deck builder.
// @homepageURL  https://github.com/Kikimanox/card-market-extensions
// @supportURL   https://github.com/Kikimanox/card-market-extensions/issues
// @updateURL    https://raw.githubusercontent.com/Kikimanox/card-market-extensions/main/cardmarket-optimizer-v2.user.js
// @downloadURL  https://raw.githubusercontent.com/Kikimanox/card-market-extensions/main/cardmarket-optimizer-v2.user.js
// @match        https://www.cardmarket.com/*
// @noframes
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_listValues
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        unsafeWindow
// @connect      help.cardmarket.com
// @connect      downloads.s3.cardmarket.com
// @connect      cdn.jsdelivr.net
// @connect      raw.githubusercontent.com
// ==/UserScript==
/* Built from src/, see https://github.com/Kikimanox/card-market-extensions. Loaded when needed: the solver HiGHS (MIT, University of
   Edinburgh; WebAssembly build by lovasoa/highs-js) from jsDelivr, checked against its fingerprint, and card details from
   github.com/buhbbl/punk-records. */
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
/* Shared ground of all parts: the settings (kept for good, changes reach every open tab at once), storage and small
   tools. This part runs before the page is drawn. */
const CM = (() => {
  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const HOUR = 3600e3, DAY = 24 * HOUR;
  const $ = (sel, el = document) => el.querySelector(sel), $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = x => x.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const eur = x => (isFinite(x) && x !== null ? num(x) + ' €' : '-');
  const money = s => { const m = String(s || '').match(/\d[\d.]*,\d{2}/); return m ? parseFloat(m[0].replace(/\./g, '').replace(',', '.')) : NaN; };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const sum = (a, f = x => x) => a.reduce((n, x) => n + f(x), 0);
  const words = a => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

  /* ---------- storage ---------- */
  const load = (k, d) => { try { const v = GM_getValue(k); return v === undefined || v === null ? d : v; } catch (e) { return d; } };
  const save = (k, v) => { try { GM_setValue(k, v); } catch (e) { console.warn('cardmarket script: could not save', k, e); } };
  // big things (card catalog, last search) go to the browser's own database: Tampermonkey hands every saved value to every page
  let dbP = null, silent = 0;
  /* A page that is left while it sets up the database can keep the next one waiting for good (a very first start, one click too
     early). So nobody waits longer than a few seconds: the files are loaded afresh then, and a later page tries again. */
  const within = (ms, f) => new Promise((res, rej) => { const t = setTimeout(() => { silent = Date.now(); rej(new Error('the database does not answer')); }, ms); f(x => { clearTimeout(t); res(x); }, e => { clearTimeout(t); rej(e); }); });
  const db = () => (dbP = dbP || (Date.now() - silent < 20e3 ? Promise.reject(new Error('the database did not answer')) : within(3000, (res, rej) => {
    const r = indexedDB.open('cm-special', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  })).catch(e => { dbP = null; throw e; }));
  const ask = (mode, f) => db().then(d => within(10e3, (res, rej) => { const t = d.transaction('kv', mode), r = f(t.objectStore('kv')); t.oncomplete = () => res(r.result); t.onerror = t.onabort = () => rej(t.error); }));
  const big = { get: k => ask('readonly', s => s.get(k)), set: (k, v) => ask('readwrite', s => s.put(v, k)), del: k => ask('readwrite', s => s.delete(k)) };
  /* The last change before a page is left: the database may not finish in that moment, so the change also goes into the tab's
     own storage, and the next page picks it up from there. null = nothing to keep. */
  const late = {
    set(k, v) { try { sessionStorage.setItem(`cm:late:${k}`, JSON.stringify(v)); } catch (e) { /* then only the database */ } (v ? big.set(k, v) : big.del(k)).catch(() => {}); },
    async get(k) {
      let t = null; try { t = sessionStorage.getItem(`cm:late:${k}`); sessionStorage.removeItem(`cm:late:${k}`); } catch (e) { /* same */ }
      if (t === null) return big.get(k);
      const v = JSON.parse(t); await (v ? big.set(k, v) : big.del(k)).catch(() => {}); return v;
    },
  };
  const getText = (url, timeout = 60000) => new Promise((res, rej) => GM_xmlhttpRequest({
    method: 'GET', url, timeout, onload: r => (r.status === 200 ? res(r.responseText) : rej(new Error('HTTP ' + r.status))), onerror: () => rej(new Error('network')), ontimeout: () => rej(new Error('timeout')),
  }));

  /* ---------- languages ---------- */
  const flag = (id, cls = '') => `<svg class="cm-flag ${cls}" viewBox="0 0 18 12" aria-hidden="true">${FLAGS[id] || '<path fill="#7c8796" d="M0 0h18v12H0z"/>'}</svg>`;
  const bars = (dir, ...c) => c.map((f, i) => (dir === 'v' ? `<path fill="${f}" d="M${i * 18 / c.length} 0h${18 / c.length}v12h-${18 / c.length}z"/>` : `<path fill="${f}" d="M0 ${i * 12 / c.length}h18v${12 / c.length}H0z"/>`)).join('');
  const cross = (ground, line, inner) => `<path fill="${ground}" d="M0 0h18v12H0z"/><path stroke="${line}" stroke-width="${inner ? 3 : 2.200}" d="M6 0v12M0 6h18"/>${inner ? `<path stroke="${inner}" stroke-width="1.400" d="M6 0v12M0 6h18"/>` : ''}`;
  const star = (x, y, r, f) => { let d = ''; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? r * 0.4 : r; d += `${i ? 'L' : 'M'}${(x + q * Math.cos(a)).toFixed(2)} ${(y + q * Math.sin(a)).toFixed(2)}`; } return `<path fill="${f}" d="${d}Z"/>`; };
  const FLAGS = {
    1: '<path fill="#012169" d="M0 0h18v12H0z"/><path stroke="#fff" stroke-width="2.4" d="m0 0 18 12M18 0 0 12"/><path stroke="#c8102e" stroke-width="1" d="m0 0 18 12M18 0 0 12"/><path stroke="#fff" stroke-width="4" d="M9 0v12M0 6h18"/><path stroke="#c8102e" stroke-width="2.2" d="M9 0v12M0 6h18"/>',
    2: bars('v', '#0055a4', '#fff', '#ef4135'), 3: bars('h', '#111', '#dd0000', '#ffce00'), 4: '<path fill="#aa151b" d="M0 0h18v12H0z"/><path fill="#f1bf00" d="M0 3h18v6H0z"/>', 5: bars('v', '#009246', '#fff', '#ce2b37'),
    6: `<path fill="#de2910" d="M0 0h18v12H0z"/>${star(3.6, 3.8, 2.3, '#ffde00')}${star(7.2, 1.6, 0.8, '#ffde00')}${star(8.4, 3.2, 0.8, '#ffde00')}${star(8.4, 5.2, 0.8, '#ffde00')}${star(7.2, 6.8, 0.8, '#ffde00')}`,
    7: '<path fill="#fff" d="M0 0h18v12H0z"/><circle cx="9" cy="6" r="3.6" fill="#bc002d"/>', 8: '<path fill="#da291c" d="M0 0h18v12H0z"/><path fill="#046a38" d="M0 0h7v12H0z"/><circle cx="7" cy="6" r="2" fill="#ffe900"/>', 9: bars('h', '#fff', '#0039a6', '#d52b1e'),
    10: '<path fill="#fff" d="M0 0h18v12H0z"/><path fill="#cd2e3a" d="M6 6a3 3 0 0 1 6 0z"/><path fill="#0047a0" d="M6 6a3 3 0 0 0 6 0z"/><path stroke="#111" stroke-width=".8" d="m2.500 3.600 1.800-1.500M13.700 2.100l1.800 1.500M2.500 8.400l1.800 1.500M13.700 9.900l1.800-1.500"/>',
    11: `<path fill="#fe0000" d="M0 0h18v12H0z"/><path fill="#000095" d="M0 0h9v6H0z"/>${star(4.5, 3, 2, '#fff')}`, 12: bars('h', '#ae1c28', '#fff', '#21468b'), 13: bars('h', '#fff', '#dc143c'), 14: `${bars('h', '#fff', '#d7141a')}<path fill="#11457e" d="m0 0 8 6-8 6z"/>`,
    15: bars('h', '#ce2939', '#fff', '#477050'), 16: bars('h', '#ce1126', '#fff'), 17: '<path fill="#a51931" d="M0 0h18v12H0z"/><path fill="#fff" d="M0 2h18v8H0z"/><path fill="#2d2a4a" d="M0 4h18v4H0z"/>',
    // countries, for the post
    AT: bars('h', '#ed2939', '#fff', '#ed2939'), BE: bars('v', '#111', '#fae042', '#ed2939'), BG: bars('h', '#fff', '#00966e', '#d62612'), CH: '<path fill="#d52b1e" d="M0 0h18v12H0z"/><path fill="#fff" d="M7.500 2.500h3v2h2v3h-2v2h-3v-2h-2v-3h2z"/>', CY: '<path fill="#fff" d="M0 0h18v12H0z"/><path fill="#d57800" d="m5 6 5-2 3-1-2 3-4 1.500z"/>',
    CZ: `${bars('h', '#fff', '#d7141a')}<path fill="#11457e" d="m0 0 8 6-8 6z"/>`, DE: bars('h', '#111', '#dd0000', '#ffce00'), DK: cross('#c60c30', '#fff'), EE: bars('h', '#0072ce', '#111', '#fff'), ES: '<path fill="#aa151b" d="M0 0h18v12H0z"/><path fill="#f1bf00" d="M0 3h18v6H0z"/>', FI: cross('#fff', '#003580'), FR: bars('v', '#0055a4', '#fff', '#ef4135'),
    UK: '<path fill="#012169" d="M0 0h18v12H0z"/><path stroke="#fff" stroke-width="2.4" d="m0 0 18 12M18 0 0 12"/><path stroke="#fff" stroke-width="4" d="M9 0v12M0 6h18"/><path stroke="#c8102e" stroke-width="2.2" d="M9 0v12M0 6h18"/>', GR: `${bars('h', '#0d5eaf', '#fff', '#0d5eaf', '#fff', '#0d5eaf')}<path fill="#0d5eaf" d="M0 0h7v7.200H0z"/><path fill="#fff" d="M2.700 0h1.600v7.200H2.700zM0 2.800h7v1.600H0z"/>`,
    HU: bars('h', '#ce2939', '#fff', '#477050'), IE: bars('v', '#169b62', '#fff', '#ff883e'), IT: bars('v', '#009246', '#fff', '#ce2b37'), LI: bars('h', '#002b7f', '#ce1126'), LT: bars('h', '#fdb913', '#006a44', '#c1272d'), LU: bars('h', '#ed2939', '#fff', '#00a1de'), LV: '<path fill="#9e3039" d="M0 0h18v12H0z"/><path fill="#fff" d="M0 4.800h18v2.400H0z"/>', MT: bars('v', '#fff', '#cf142b'),
    NL: bars('h', '#ae1c28', '#fff', '#21468b'), NO: cross('#ef2b2d', '#fff', '#002868'), PL: bars('h', '#fff', '#dc143c'), PT: '<path fill="#da291c" d="M0 0h18v12H0z"/><path fill="#046a38" d="M0 0h7v12H0z"/><circle cx="7" cy="6" r="2" fill="#ffe900"/>', RO: bars('v', '#002b7f', '#fcd116', '#ce1126'), SE: cross('#006aa7', '#fecc00'), SG: bars('h', '#ed2939', '#fff'),
    SI: bars('h', '#fff', '#005da4', '#ed1c24'), SK: bars('h', '#fff', '#0b4ea2', '#ee1c25'), HR: bars('h', '#ff0000', '#fff', '#171796'), JP: '<path fill="#fff" d="M0 0h18v12H0z"/><circle cx="9" cy="6" r="3.600" fill="#bc002d"/>', IS: cross('#02529c', '#fff', '#dc1e35'),
  };
  // Cardmarket's language numbers. Chinese is one switch for both scripts
  const LANGS = { 1: ['English', 'EN'], 2: ['French', 'FR'], 3: ['German', 'DE'], 4: ['Spanish', 'ES'], 5: ['Italian', 'IT'], 6: ['S-Chinese', 'CN'], 7: ['Japanese', 'JP'], 8: ['Portuguese', 'PT'], 9: ['Russian', 'RU'], 10: ['Korean', 'KR'], 11: ['T-Chinese', 'TW'], 12: ['Dutch', 'NL'], 13: ['Polish', 'PL'], 14: ['Czech', 'CZ'], 15: ['Hungarian', 'HU'], 16: ['Indonesian', 'ID'], 17: ['Thai', 'TH'] };
  // the same flags on the German, French, Spanish and Italian version of the site
  const ALSO = { 1: ['Englisch', 'Anglais', 'Inglés', 'Inglese'], 2: ['Französisch', 'Français', 'Francés', 'Francese'], 6: ['S-Chinesisch', 'S-Chinois', 'Chino-S', 'S-Cinese'], 7: ['Japanisch', 'Japonais', 'Japonés', 'Giapponese'], 10: ['Koreanisch', 'Coréen', 'Coreano'], 11: ['T-Chinesisch', 'T-Chinois', 'Chino-T', 'T-Cinese'] };
  // the switches: [languages, name, short name]
  const SWITCHES = [[[1], 'English', 'EN'], [[2], 'French', 'FR'], [[7], 'Japanese', 'JP'], [[6, 11], 'Chinese', 'CN'], [[10], 'Korean', 'KR'], [[3], 'German', 'DE'], [[4], 'Spanish', 'ES'], [[5], 'Italian', 'IT'], [[8], 'Portuguese', 'PT'], [[17], 'Thai', 'TH'], [[16], 'Indonesian', 'ID'], [[9], 'Russian', 'RU'], [[12], 'Dutch', 'NL'], [[13], 'Polish', 'PL'], [[14], 'Czech', 'CZ'], [[15], 'Hungarian', 'HU']];
  const MAIN = 5; // the first five are the ones One Piece cards are printed in

  /* ---------- settings ---------- */
  const DEFAULTS = {
    hide: [2, 6, 7, 11], // card languages that are off at first: French, Chinese, Japanese
    asiaSets: true, // while Japanese is off: leave out whole Asian sets in search results and lists too
    askMine: true, // open offer lists with my languages only, so the first 50 offers are all useful
    ship: true, cards: 1, dests: [], sort: -1, // post under the price: for how many cards, to which countries (none = the account's own); sorted by which country's total (0 = card price, -1 = the first one)
    vanilla: false, // the list of offers as Cardmarket made it, nothing added and nothing moved (the button next to the sorting)
    best: true, // the cheapest way to get that many copies, in gold and on top
    auto: false, // look for something cheaper on all of Cardmarket by itself, on every card page
    noPost: 'dim', // offers of sellers who do not ship to the first country: 'show', 'dim' or 'hide'
    versions: true, strip: true, near: 1, // name and picture of the version on every offer; all versions on top; mark alt arts that cost at most this much more
    find: true, // the quick search under Cardmarket's search box
    lists: true, // want lists in the new look
    shop: true, shopAuto: false, shopSkip: [], // on a seller's page: what they have from my want lists; by itself; lists left out there
    wantLang: [1], wantCond: 7, // what a card gets that is added to a want list
    minSales: 0, minCond: 7, // offers of newer sellers, or in worse condition, are hidden (0 and 7 = nothing is)
    wide: true, // the new pages use the width of a big screen
  };
  const S = Object.assign({}, DEFAULTS, load('cm:settings', {}));
  const heard = [];
  const on = (keys, f) => { heard.push([keys, f]); };
  const tell = ch => member && heard.forEach(([k, f]) => { if (k === '*' || k.some(x => ch.includes(x))) { try { f(ch); } catch (e) { console.warn('cardmarket script', e); } } });
  const differs = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
  function set(patch) {
    const ch = Object.keys(patch).filter(k => differs(S[k], patch[k]));
    if (!ch.length) return;
    Object.assign(S, patch); save('cm:settings', Object.assign({}, S)); tell(ch);
  }
  try {
    GM_addValueChangeListener('cm:settings', (k, old, val, remote) => {
      if (!remote || !val) return;
      const next = Object.assign({}, DEFAULTS, val), ch = Object.keys(next).filter(x => differs(S[x], next[x]));
      Object.assign(S, next); if (ch.length) tell(ch);
    });
  } catch (e) { /* other tabs follow after a reload */ }
  const hidden = id => S.hide.includes(+id);
  const isOff = sw => sw[0].every(hidden);
  const flip = (ids, off) => set({ hide: off ? [...new Set([...S.hide, ...ids])] : S.hide.filter(x => !ids.includes(x)) });
  const shownLangs = () => Object.keys(LANGS).map(Number).filter(l => !hidden(l));
  const hiddenNames = () => SWITCHES.filter(isOff).map(s => s[1]);
  const asiaOff = () => S.asiaSets && hidden(7);

  /* Everything here is for people with an account who are logged in. Without that Cardmarket does not say who ships to you,
     and there are no want lists and no cart. So this is the one lock for all parts: what is handed to ready() only ever runs
     for a member, and nobody else hears of a changed setting. The cart link is in the header only when logged in. */
  const there = f => { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', f, { once: true }); else f(); };
  const loggedIn = () => !!document.querySelector('header a[href*="ShoppingCart"]');
  let member = load('cm:in', 0) === 1; // while the page is still loading: as it was on the last one
  there(() => { member = loggedIn(); if ($('header') && load('cm:in', 0) !== +member) save('cm:in', +member); });
  const ready = f => there(() => { if (member) f(); });
  const game = () => location.pathname.split('/')[2] || '';
  const site = () => `${location.origin}/${location.pathname.split('/')[1] || 'en'}/${game() || 'OnePiece'}`;

  // elements that did not change stay where they are, so pictures, open menus and the focus survive a redraw
  function keyed(parent, items) { // items: [[key, html]]
    const old = new Map([...parent.children].map(n => [n.dataset.k, n]));
    items.forEach(([k, html], i) => {
      let n = old.get(String(k));
      if (!n || n._html !== html) {
        const t = document.createElement('template'); t.innerHTML = html.trim();
        const f = t.content.firstElementChild; f.dataset.k = k; f._html = html;
        if (n) { f.style.animation = 'none'; n.replaceWith(f); }
        n = f;
      }
      old.delete(String(k));
      if (parent.children[i] !== n) parent.insertBefore(n, parent.children[i] || null);
    });
    old.forEach(n => n.remove());
  }
  const PICTURE = /product-images[^"'\s]*?\/(\d+)\/(\d+)\/\d+\.(?:jpg|png)/;
  function productOf(el) { // the camera icon of a row carries the number of its real version
    for (const e of [el, ...el.querySelectorAll('[data-bs-title],[data-bs-original-title],[title],img')]) for (const a of ['data-bs-title', 'data-bs-original-title', 'title', 'src', 'data-echo', 'data-src']) { const m = (e.getAttribute(a) || '').match(PICTURE); if (m) return +m[2]; }
    return 0;
  }
  const put = (el, html) => { if (el && el._html !== html) { el.innerHTML = html; el._html = html; } };
  // from the first moment on; once the page is there the rules move behind the site's own ones, which win otherwise
  const css = text => { const st = document.createElement('style'); st.textContent = text; (document.head || document.documentElement).append(st); there(() => document.head.append(st)); return st; };

  return { W, HOUR, DAY, $, $$, esc, num, eur, money, plural, sum, words, load, save, big, late, getText, flag, LANGS, ALSO, SWITCHES, MAIN, DEFAULTS, S, on, set, hidden, isOff, flip, shownLangs, hiddenNames, asiaOff, there, ready, loggedIn, get member() { return member; }, game, site, keyed, put, css, productOf };
})();
/* The card catalog: every One Piece product Cardmarket has (all versions of a card, English and Asian sets) with its
   price, plus what is printed on the card (colour, cost, power...). Only public files, no Cardmarket page is opened:
   - downloads.s3.cardmarket.com: products, sealed products (they carry the names and regions of the sets), and the
     price guide that Cardmarket renews every night
   - the official card list as github.com/buhbbl/punk-records keeps it: loaded once when want lists or
     the quick search are used, then only new packs
   Kept in the browser's database, prices are renewed once a day in the background. */
const CAT = (() => {
  const { HOUR, DAY, big, load, save, getText } = CM;
  const FILES = 'https://downloads.s3.cardmarket.com/productCatalog/', PACKS = ['https://raw.githubusercontent.com/buhbbl/punk-records/main/english/', 'https://cdn.jsdelivr.net/gh/buhbbl/punk-records@main/english/'];
  const CODE = /\(([A-Z]{1,4}\d{0,2}-\d{2,3}[A-Z]?)\)/;
  const ASIA = /non-english|asia region|\(japanese\)/i;
  // sets whose sealed products do not tell the name or the region: [name, Asian?]
  const SPECIAL = { 5230: ['Promos', 0], 5511: ['Promos (Asia)', 1], 5624: ['Romance Dawn (Pre-Errata)', 0], 6498: ['Mini Promo Cards', 0], 6677: ['More promos', 0], 6684: ['More promos', 0], 5303: ['Unnumbered Promos', 0], 5510: ['Unnumbered Promos (Asia)', 1], 5262: ['Tournament Promos', 0], 5598: ['Tournament Promos (Asia)', 1], 5267: ['Premium Bandai Products', 0], 5244: ['One Piece Products', 0],
    5312: ['Judge Promos', 0], 5302: ['Revision Pack', 0], 5804: ['The Best (Asia)', 1], 6625: ['Premium Card Collection Best Selection (Asia)', 1], 6678: ['Winner Cards', 0], 6685: ['Winner Cards (Asia)', 1], 6976: ['The Dominance of God: Release Event Pack', 0] };
  const KINDS = { L: 'Leader', C: 'Character', E: 'Event', S: 'Stage', D: 'DON!!' };
  const COLOURS = { R: ['Red', '#d8434a'], G: ['Green', '#2f9c63'], U: ['Blue', '#3b82cf'], P: ['Purple', '#8d5bb8'], B: ['Black', '#59606c'], Y: ['Yellow', '#e3bd36'] };
  const ATTRS = { s: 'Strike', l: 'Slash', p: 'Special', w: 'Wisdom', r: 'Ranged' };
  const KEYWORDS = ['Blocker', 'Rush', 'Double Attack', 'Banish', 'Unblockable', 'On Play', 'When Attacking', 'On K.O.', 'Activate: Main', 'Trigger', 'Counter', 'Your Turn', "Opponent's Turn", 'End of Your Turn', 'On Block'];
  const RARE = { C: 'Common', UC: 'Uncommon', R: 'Rare', SR: 'Super Rare', SEC: 'Secret Rare', L: 'Leader', P: 'Promo', SP: 'Special', TR: 'Treasure Rare' };

  let detailed = false, cards = [], byMeta = new Map(), byCode = new Map(), products = new Map(), sets = new Map(), at = 0;

  /* ---------- the files ---------- */
  const cents = x => (x === null || x === undefined ? 0 : Math.round(x * 100)); // 0 = no price
  async function download() {
    const [prod, sealed, price] = await Promise.all(['productList/products_singles_18.json', 'productList/products_nonsingles_18.json', 'priceGuide/price_guide_18.json'].map(f => getText(FILES + f).then(JSON.parse)));
    const guide = new Map(price.priceGuides.map(g => [g.idProduct, g])), list = prod.products.slice().sort((a, b) => a.idProduct - b.idProduct), n = list.length;
    const raw = { at: Date.now(), id: new Uint32Array(n), set: new Uint16Array(n), meta: new Uint32Array(n), low: new Uint32Array(n), trend: new Uint32Array(n), week: new Uint32Array(n), names: {}, sets: {} };
    list.forEach((p, i) => {
      const g = guide.get(p.idProduct) || {};
      raw.id[i] = p.idProduct; raw.set[i] = p.idExpansion; raw.meta[i] = p.idMetacard; raw.low[i] = cents(g.low); raw.trend[i] = cents(g.trend); raw.week[i] = cents(g.avg7);
      raw.names[p.idMetacard] = p.name.replace(/""/g, '"').replace(/^[A-Z0-9-]+ \| \w+ \| [A-Z]+ /, '').replace(/\s+/g, ' ');
      const s = raw.sets[p.idExpansion] = raw.sets[p.idExpansion] || { first: p.dateAdded.slice(0, 10), sealed: [], kinds: '' };
      if (p.dateAdded < s.first) s.first = p.dateAdded.slice(0, 10);
    });
    for (const p of sealed.products) { const s = raw.sets[p.idExpansion]; if (s && s.sealed.length < 60) { s.sealed.push(p.name); const k = /Booster/.test(p.categoryName) ? 'b' : /Decks/.test(p.categoryName) ? 'd' : 'x'; s.kinds += k; } }
    return raw;
  }
  /* Card details in one compact text: line 1 the packs in it, line 2 the types, then per card
     code|name|kind|colours|cost|power|counter|attributes|type numbers|rarity|block|keywords */
  function printed(text) {
    if (!text) return [];
    const lines = text.split('\n'), types = lines[1].split('|'), out = [];
    for (let i = 2; i < lines.length; i++) {
      if (!lines[i]) continue;
      const [code, name, kind, colours, cost, power, counter, attrs, t, rarity, block, kw] = lines[i].split('|');
      out.push([code, { name, kind, colours, cost: cost === '' ? null : +cost, power: power === '' ? null : +power, counter: +counter || 0, attrs, types: t ? t.split(',').map(x => types[x]) : [], rarity, block: +block || 0, kw }]);
    }
    return out;
  }

  /* ---------- in memory ---------- */
  const tidy = n => n.replace(/\s*\((?:Non-English|Asia Region Lega?l?(?: Version)?|Japanese|12x Booster Box)\)/ig, '').replace(/""/g, '"').replace(/\s+(?:Booster Box Case|Booster Box|Booster Case|Bonus Pack Booster|Bonus Pack|Booster)$/i, '').trim();
  // the name most of a set's boosters (or decks) carry
  function usual(s) {
    const n = new Map(), kind = /b/.test(s.kinds) ? 'b' : /d/.test(s.kinds) ? 'd' : 'x';
    s.sealed.forEach((x, i) => { if (s.kinds[i] === kind) { const t = tidy(x); n.set(t, (n.get(t) || 0) + 1); } });
    return ([...n].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0] || [])[0];
  }
  function build(raw, later) {
    at = raw.at; cards = []; byMeta = new Map(); byCode = new Map(); products = new Map(); sets = new Map();
    const info = new Map(printed(later)); detailed = info.size > 0; const learned = load('cm:sets', {});
    for (const [id, s] of Object.entries(raw.sets)) {
      const sp = SPECIAL[id], asian = s.sealed.filter(x => ASIA.test(x)).length, name = learned[id] || (sp ? sp[0] : usual(s) || 'Other');
      const event = /release event|pre-?release pack|anniversary tournament|event pack|judge|revision/i.test(name);
      sets.set(+id, { id: +id, name: name.replace(ASIA, '').replace(/\s*\(\s*\)/, '').replace(/\s*\((?:asia|legal)[^)]*\)/i, '').trim() || name, asia: learned[id] ? ASIA.test(learned[id]) : sp ? !!sp[1] : asian * 2 > s.sealed.length, first: s.first, kind: event ? 'event' : sp && !/Best|Romance/.test(sp[0]) ? 'promo' : /b/.test(s.kinds) ? 'booster' : /d/.test(s.kinds) ? 'deck' : 'promo', count: new Map(), n: 0 });
    }
    for (let i = 0; i < raw.id.length; i++) {
      const p = { id: raw.id[i], set: raw.set[i], meta: raw.meta[i], low: raw.low[i] / 100, trend: raw.trend[i] / 100, week: raw.week[i] / 100, v: 1, of: 1 };
      products.set(p.id, p);
      let c = byMeta.get(p.meta);
      if (!c) {
        const full = raw.names[p.meta] || '', m = full.match(CODE), code = m ? m[1] : '';
        c = Object.assign({ meta: p.meta, code, full, products: [] }, info.get(code) || { kind: /^don!!/i.test(full) ? 'D' : '', colours: '', cost: null, power: null, counter: 0, attrs: '', types: [], rarity: '', block: 0, kw: '' });
        c.name = full.replace(CODE, '').trim() || c.name || full;
        byMeta.set(p.meta, c); cards.push(c);
      }
      c.products.push(p);
      const s = sets.get(p.set), pre = c.code.split('-')[0]; if (s) { s.n++; if (pre) s.count.set(pre, (s.count.get(pre) || 0) + 1); }
    }
    for (const s of sets.values()) { const top = [...s.count].sort((a, b) => b[1] - a[1]); const st = top.find(x => /^ST\d/.test(x[0]) && x[1] > 2);
      s.main = s.kind === 'deck' ? (st ? st[0] : '') : top.length && top[0][1] >= s.n * 0.4 ? top[0][0] : ''; if (s.kind === 'booster' && /^ST\d/.test(s.main)) s.kind = 'deck';
      s.code = /^The Best$/.test(s.name) ? 'PRB01' : /^The Best Vol/.test(s.name) ? 'PRB02' : s.kind === 'promo' ? 'Promo' : s.main || (s.kind === 'deck' ? 'Deck' : 'Set'); delete s.count; }
    // a set that is only called "OP17" takes the name of its Asian twin
    for (const s of sets.values()) if (/^(OP|EB)\d+$/.test(s.name)) { const twin = [...sets.values()].find(x => x !== s && x.main === s.main && x.kind === 'booster' && !/^(OP|EB)\d+$/.test(x.name)); if (twin) s.name = twin.name; }
    for (const c of cards) {
      naming(c); c.products.sort((a, b) => a.rank - b.rank || a.id - b.id);
      const flat = c.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      c.hay = ` ${flat} ${flat.replace(/ /g, '')} ${c.code.toLowerCase()} ${c.code.toLowerCase().replace('-', '')} ${c.types.join(' ').toLowerCase()} ${KINDS[c.kind] ? KINDS[c.kind].toLowerCase() : ''}`; c.flat = flat;
      c.first = c.products.reduce((d, p) => { const s = sets.get(p.set); return s && s.first < d ? s.first : d; }, '9999');
      // 26 codes are on Cardmarket twice (English and Asian apart, or a typing mistake): the code means the English one
      if (c.code) { const o = byCode.get(c.code); if (!o || better(c, o, info.get(c.code))) byCode.set(c.code, c); }
    }
  }
  const letters = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  function better(a, b, known) {
    const rate = c => { const west = c.products.filter(p => !isAsia(p)); return [west.length ? 0 : 1, known && letters(known.name) === letters(c.name) ? 0 : 1, -west.length, price(cheapest(c, west)) || 1e6]; }, x = rate(a), y = rate(b), i = x.findIndex((v, k) => v !== y[k]);
    return i >= 0 && x[i] < y[i];
  }
  /* What every version of a card is. Cardmarket only numbers them (V.1, V.2... within a set): the plain card first, then in
     the order of the product numbers (its own edit page: 700821 = V.1, 700493 = V.2, 700823 = V.3 of Portgas.D.Ace). The plain
     card is the one that costs least in its set. In later boosters an old card is a special print (SP). */
  const GREY = '#8b95a5', ARTS = ['#d9a53a', '#d0609a', '#9273e6', '#3fb0a8', '#c9574b'];
  function plainOf(l) { // the first one that costs about as little as the cheapest
    const low = Math.min(...l.map(p => price(p) || Infinity));
    return isFinite(low) ? l.find(p => price(p) && price(p) <= Math.max(low * 1.6, low + 0.12)) : l[0];
  }
  function naming(c) {
    const by = new Map(); c.products.forEach(p => { if (!by.has(p.set)) by.set(p.set, []); by.get(p.set).push(p); });
    by.forEach((l, id) => { const s = sets.get(id) || {}, first = ['booster', 'deck'].includes(s.kind) ? plainOf(l) : l[0]; [first, ...l.filter(p => p !== first)].forEach((p, i) => { p.v = i + 1; p.of = l.length; }); });
    const pre = c.code.split('-')[0], name = (p, kind, colour, plain, rank) => { p.kind = kind; p.colour = colour; p.plain = plain; p.rank = rank; };
    for (const asia of [false, true]) {
      const here = [...by].map(([id, l]) => [sets.get(id) || {}, l]).filter(([s]) => !!s.asia === asia); if (!here.length) continue;
      const main = here.filter(([s]) => ['booster', 'deck'].includes(s.kind)).sort((a, b) => (a[0].main === pre ? 0 : 1) - (b[0].main === pre ? 0 : 1) || (a[0].first < b[0].first ? -1 : 1)), own = main[0] || here[0], base = plainOf(own[1]), cost = price(base), R = asia ? 1000 : 0;
      for (const [s, l] of here) {
        const plain = plainOf(l), rest = l.filter(p => p !== plain), nr = (word, list, p) => (list.length > 1 ? `${word} ${list.indexOf(p) + 1}` : word);
        if (c.kind === 'D') l.forEach(p => name(p, p.v > 1 ? `DON!! ${p.v}` : 'DON!!', p.v > 1 ? ARTS[(p.v - 2) % 5] : GREY, p.v === 1, R + p.v));
        else if (s.kind === 'event') l.forEach(p => name(p, nr('Event stamp', l, p), '#4f9bd6', false, R + 400 + p.v));
        else if (s.kind === 'promo') l.forEach(p => name(p, nr('Promo', l, p), '#d9783a', false, R + 300 + p.v));
        else if (s === own[0]) { name(base, 'Base', GREY, true, R); rest.forEach((p, i) => name(p, nr('Alt art', rest, p), ARTS[i % 5], false, R + 1 + i)); }
        else {
          const dear = cost && price(plain) > Math.max(6 * cost, cost + 6), old = /Pre-Errata/i.test(s.name), later = /^(OP|EB)/.test(s.main) && s.main !== pre;
          if (later && (dear || !price(plain))) l.forEach(p => name(p, nr('SP', l, p), '#d0609a', false, R + 200 + p.v));
          else if (dear) l.forEach((p, i) => name(p, nr('Alt art', l, p), ARTS[i % 5], false, R + 200 + p.v));
          else { name(plain, old ? 'Pre-errata' : 'Reprint', old ? '#7d8f6a' : '#5fa65a', true, R + (s.kind === 'deck' ? 110 : 100)); rest.forEach((p, i) => name(p, nr(old ? 'Pre-errata alt' : 'Alt art', rest, p), ARTS[i % 5], false, R + 200 + p.v)); }
        }
      }
    }
  }

  let P = null, kept = null; // kept: the files as they came
  function ready() {
    return (P = P || (async () => {
      let raw = await big.get('catalog').catch(() => null);
      if (!raw || !raw.id) { raw = await download(); big.set('catalog', raw).catch(() => {}); }
      kept = raw; build(raw, await big.get('details').catch(() => null));
      if (Date.now() - raw.at > 20 * HOUR && Date.now() - load('cm:tried', 0) > 15 * 60e3) {
        save('cm:tried', Date.now());
        download().then(async r => { kept = r; await big.set('catalog', r).catch(() => {}); build(r, await big.get('details').catch(() => null)); renewed.forEach(f => f()); }).catch(e => console.warn('cardmarket script: prices not renewed', e.message));
      }
      return api;
    })().catch(e => { P = null; throw new Error(`Cardmarket's price file did not load (${e.message}). Try again in a minute.`); }));
  }
  const renewed = [];
  async function renew() { const r = kept = await download(); await big.set('catalog', r).catch(() => {}); build(r, await big.get('details').catch(() => null)); P = Promise.resolve(api); renewed.forEach(f => f()); }
  // colour, cost, type... for the want lists and the quick search. All packs the first time, later only new ones
  let D = null;
  async function pack(file) { let last; for (const from of PACKS) try { return JSON.parse(await getText(from + file, 30000)); } catch (e) { last = e; } throw last; }
  function details() {
    return (D = D || (async () => {
      await ready(); const old = await big.get('details').catch(() => null), have = new Set(old ? old.slice(0, old.indexOf('\n')).split(',') : []);
      if (have.size && Date.now() - load('cm:details', 0) < 4 * DAY) return api;
      const list = await pack('packs.json'), ids = (Array.isArray(list) ? list : Object.values(list)).map(p => p.id).filter(id => !have.has(id));
      if (!ids.length) { save('cm:details', Date.now()); return api; }
      const K = { Leader: 'L', Character: 'C', Event: 'E', Stage: 'S', Don: 'D' }, col = Object.fromEntries(Object.entries(COLOURS).map(([k, v]) => [v[0], k])), att = Object.fromEntries(Object.entries(ATTRS).map(([k, v]) => [v, k])), rar = Object.fromEntries(Object.entries(RARE).map(([k, v]) => [v.replace(' ', ''), k]));
      const all = new Map(printed(old)), packs = [], next = ids.slice(), types = []; let why = null; const number = t => { let i = types.indexOf(t); if (i < 0) i = types.push(t) - 1; return i; };
      await Promise.all(Array.from({ length: 6 }, async () => { for (let id; (id = next.shift());) try { packs.push([id, await pack(`data/${id}.json`)]); } catch (e) { why = e; } }));
      if (!packs.length) throw why; // one missing pack does not spoil the others, it is asked for again half an hour later
      save('cm:details', Date.now() - (packs.length < ids.length ? 4 * DAY - HOUR / 2 : 0));
      for (const [, d] of packs.sort((a, b) => (a[0] < b[0] ? -1 : 1))) for (const c of Array.isArray(d) ? d : Object.values(d)) {
        const code = c.id.split('_')[0], text = `${c.effect || ''}${c.trigger ? ' [Trigger]' : ''}`;
        if (all.has(code) && c.id !== code) continue; // the plain print tells it best
        all.set(code, { name: c.name.replace(/\s+/g, ' ').replace(/\|/g, '/'), kind: K[c.category] || '', colours: c.colors.map(x => col[x] || '').join(''), cost: c.cost, power: c.power, counter: c.counter, attrs: c.attributes.map(x => att[x] || '').join(''), types: c.types, rarity: rar[c.rarity] || c.rarity, block: c.block_number, kw: KEYWORDS.map((k, i) => (text.includes(`[${k}]`) ? String.fromCharCode(97 + i) : '')).join('') });
      }
      const lines = [...all].map(([code, c]) => [code, c.name, c.kind, c.colours, c.cost ?? '', c.power ?? '', c.counter || '', c.attrs, c.types.map(number).join(','), c.rarity, c.block || '', c.kw].join('|'));
      const text = [[...have, ...packs.map(p => p[0])].join(','), types.join('|'), ...lines].join('\n');
      await big.set('details', text).catch(() => {}); build(kept, text); renewed.forEach(f => f());
      return api;
    })().catch(e => { D = null; console.warn('cardmarket script: card details did not load', e.message); throw e; }));
  }
  // set names seen on Cardmarket's own pages are better than what the sealed products tell
  function learn(id, name) {
    const l = load('cm:sets', {});
    if (!id || !name || l[id] === name) return;
    l[id] = name; save('cm:sets', l);
    const s = sets.get(+id); if (s) { s.asia = ASIA.test(name) || /-JP\b/.test(name); s.name = name.replace(/\s*\([^)]*(?:Non-English|Asia|Japanese)[^)]*\)/i, ''); }
  }

  /* ---------- questions ---------- */
  const price = p => (p ? p.trend || p.week || p.low : 0); // what it usually goes for; 0 = unknown
  const isAsia = p => !!(sets.get(p.set) || {}).asia;
  const seen = p => !(isAsia(p) && CM.asiaOff());
  const versions = c => c.products.filter(seen);
  const face = c => c.products[0]; // English, own set, plain card, when there is one
  const cheapest = (c, only) => { let best = null; for (const p of only || versions(c)) if (price(p) && (!best || price(p) < price(best))) best = p; return best; };
  // pictures: older ones are .png, newer ones .jpg; a picture that does not load tries the other kind (see onPicture)
  const picture = p => `https://product-images.s3.cardmarket.com/1621/${p.set}/${p.id}/${p.id}.${p.id < 770000 ? 'png' : 'jpg'}`;
  // Cardmarket's own thumbnail of a list may show a Japanese card: the same card in English, when there is one
  const english = url => { const p = products.get(+((String(url).match(/\/(\d+)\.(?:jpg|png)/) || [])[1])), c = p && byMeta.get(p.meta); return c ? picture(isAsia(p) || !seen(p) ? face(byCode.get(c.code) || c) : p) : url; };
  const link = p => `${CM.site()}/Products?idProduct=${p.id}`;
  // the way Cardmarket writes a name in an address: accents and punctuation go, spaces become dashes (checked with 70 real ones)
  const slug = s => s.normalize('NFD').replace(/[^A-Za-z0-9 -]+/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  function label(p) { const s = sets.get(p.set) || { code: '?', name: '?' }; return { set: s.code + (s.asia ? '-JP' : ''), setName: s.name + (s.asia ? ' (Asian)' : ''), kind: p.kind, colour: p.colour, plain: p.plain, v: p.of > 1 ? `V.${p.v}` : '' }; }

  // which version a link to a product page means: /Products/Singles/The-Azure-Seas-Seven/Youll-Frighten-Me-OP14-118-V2
  function fromLink(href, text = '') {
    const [set, name] = (String(href).match(/\/Products\/Singles\/([^/?#]+)\/([^/?#]+)/) || []).slice(1); if (!name || !byCode.size) return null;
    const code = (text.match(CODE) || [])[1] || (name.match(/-([A-Z]{1,4}\d{0,2}-\d{2,3})(?:-V\d+)?$/) || [])[1], v = +((name.match(/-V(\d+)$/) || text.match(/\(V\.(\d+)\)/) || [])[1] || 1), tail = /-(Non-English|Asia-Region[^/]*|Japanese)$/i, asia = tail.test(set), bare = set.replace(tail, '');
    const l = cards.filter(c => c.code === code).flatMap(c => c.products).filter(p => isAsia(p) === asia && p.v === v), same = l.filter(p => { const s = sets.get(p.set); return slug(s.name) === bare || s.main === bare; });
    return same.length === 1 ? same[0] : l.length === 1 ? l[0] : null;
  }
  // the versions a want list row names, "Paramount War Version 2" -> its product; null when one of them is not recognised
  function picked(c, titles) {
    const out = titles.map(t => { const [, name, v] = t.match(/^(.*?)(?:\s+Versi[oó]ne?\s+(\d+))?$/i), asia = ASIA.test(name), bare = letters(name.replace(/\s*\([^)]*\)\s*$/, '')); return c.products.filter(p => { const s = sets.get(p.set); return s && !!s.asia === asia && letters(s.name) === bare && (!v || p.v === +v); }); });
    return out.length && out.every(l => l.length === 1) ? [...new Set(out.map(l => l[0].id))] : null;
  }
  // search: every word has to be somewhere in name, code, type; the best places first
  function search(text, filter, limit = 1e9) {
    const q = text.toLowerCase().replace(/([a-z]{1,4}\d{0,2})-(\d{2,3})/g, '$1$2').split(/[^a-z0-9]+/).filter(Boolean), whole = q.join(' '), out = [];
    for (const c of cards) {
      if (filter && !filter(c)) continue;
      let score = 0;
      for (const w of q) { const i = c.hay.indexOf(w); if (i < 0) { score = -1; break; } score += c.hay.includes(` ${w} `) ? 3 : c.hay.includes(` ${w}`) ? 2 : 0.5; }
      if (score < 0) continue;
      if (whole) { if (c.flat === whole) score += 6; else if (c.flat.endsWith(` ${whole}`)) score += 1; else if (c.flat.startsWith(whole)) score += 0.5; if (c.code.toLowerCase().replace('-', '') === whole.replace(/ /g, '')) score += 20; }
      out.push([score, c]);
    }
    out.sort((a, b) => b[0] - a[0] || (b[1].first > a[1].first ? 1 : b[1].first < a[1].first ? -1 : 0) || (a[1].code < b[1].code ? -1 : 1));
    return out.slice(0, limit).map(x => x[1]);
  }
  // "4xOP14-118", "4 Nami (EB05-055)", "EB05-050 x3", one card per line
  function parse(text) {
    const got = new Map(), odd = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim(), front = line.match(/^(\d{1,2})(?:\s*x\s*|\s+|(?=[A-Z]{1,4}\d{0,2}-\d{2,3}))(?=\S)/i), rest = front ? line.slice(front[0].length) : line;
      if (!line || /^(\/\/|#)/.test(line) || /^((main )?deck|leaders?|characters?|events?|stages?|don!*)\W*\d*\W*$/i.test(line)) continue; // headings
      const m = rest.match(/([A-Za-z]{1,4}\d{0,2}-\d{2,3})/), card = m && byCode.get(m[1].toUpperCase());
      if (!card) { odd.push(line); continue; }
      const back = rest.replace(m[1], ' ').match(/(?:^|\s)x?\s*(\d{1,2})\s*x?\s*$/i);
      got.set(card, (got.get(card) || 0) + +(front ? front[1] : back ? back[1] : 1));
    }
    return { cards: [...got].map(([card, n]) => ({ card, n })), odd };
  }
  const api = { ready, renew, parse, search, learn, price, isAsia, seen, versions, face, cheapest, picture, english, link, slug, label, KINDS, COLOURS, ATTRS, KEYWORDS, RARE, CODE,
    card: x => byCode.get(x) || byMeta.get(+x), byMeta: id => byMeta.get(+id), fromLink, picked, product: id => products.get(+id), set: id => sets.get(+id), onRenew: f => renewed.push(f),
    details, get detailed() { return detailed; }, get cards() { return cards; }, get sets() { return sets; }, get at() { return at; }, get loaded() { return cards.length > 0; } };

  // the other file type for a picture that is not there, then a plain card back
  document.addEventListener('error', e => {
    const i = e.target;
    if (!i || i.tagName !== 'IMG' || !i.classList.contains('cm-pic')) return;
    const m = i.src.match(/^(.*product-images.*\/\d+)\.(png|jpg)$/);
    if (m && !i.dataset.other) { i.dataset.other = '1'; i.src = `${m[1]}.${m[2] === 'png' ? 'jpg' : 'png'}`; } else i.classList.add('cm-nopic');
  }, true);
  return api;
})();
/* Post prices: Cardmarket's own public table (help center, Shipping Costs). One small request per seller country and
   destination, kept for a week in the browser's database. Used by the offer lists and by the optimizer. */
const POST = (() => {
  const { big, getText, DAY } = CM;
  const API = 'https://help.cardmarket.com/api/', WEEK = 7 * DAY;
  // Cardmarket's country numbers
  const COUNTRIES = { 1: 'Austria', 2: 'Belgium', 3: 'Bulgaria', 4: 'Switzerland', 5: 'Cyprus', 6: 'Czech Republic', 7: 'Germany', 8: 'Denmark', 9: 'Estonia', 10: 'Spain', 11: 'Finland', 12: 'France', 13: 'United Kingdom', 14: 'Greece', 15: 'Hungary', 16: 'Ireland', 17: 'Italy', 18: 'Liechtenstein',
    19: 'Lithuania', 20: 'Luxembourg', 21: 'Latvia', 22: 'Malta', 23: 'Netherlands', 24: 'Norway', 25: 'Poland', 26: 'Portugal', 27: 'Romania', 28: 'Sweden', 29: 'Singapore', 30: 'Slovenia', 31: 'Slovakia', 35: 'Croatia', 36: 'Japan', 37: 'Iceland' };
  const SHORT = { 1: 'AT', 2: 'BE', 3: 'BG', 4: 'CH', 5: 'CY', 6: 'CZ', 7: 'DE', 8: 'DK', 9: 'EE', 10: 'ES', 11: 'FI', 12: 'FR', 13: 'UK', 14: 'GR', 15: 'HU', 16: 'IE', 17: 'IT', 18: 'LI', 19: 'LT', 20: 'LU', 21: 'LV', 22: 'MT', 23: 'NL', 24: 'NO', 25: 'PL', 26: 'PT', 27: 'RO', 28: 'SE', 29: 'SG', 30: 'SLO', 31: 'SK', 35: 'HR', 36: 'JP', 37: 'IS' };
  // people near a border often have a second address on the other side, so these are offered first
  const NEAR = { 1: [7, 30, 17, 6, 31, 15, 4], 2: [23, 7, 12, 20], 3: [27, 14], 4: [7, 12, 17, 1], 6: [7, 1, 25, 31], 7: [1, 23, 25, 12, 2], 8: [7, 28], 9: [21, 11], 10: [26, 12], 11: [28, 9], 12: [2, 7, 10, 17], 13: [16], 14: [3], 15: [1, 31, 27, 35], 16: [13], 17: [1, 30, 12, 4], 18: [4, 1], 19: [21, 25], 20: [7, 2, 12], 21: [9, 19], 23: [2, 7], 24: [28], 25: [7, 6, 31], 26: [10], 27: [15, 3], 28: [8, 24, 11], 30: [1, 17, 35, 15], 31: [6, 1, 25, 15], 35: [30, 15] };
  const idOf = name => +Object.keys(COUNTRIES).find(k => COUNTRIES[k] === name) || 0;

  const books = new Map(); // destination -> { seller country: { ts, m: methods } }
  const book = to => { if (!books.has(to)) books.set(to, big.get(`post:${to}`).then(b => b || {}, () => ({}))); return books.get(to); };
  const later = new Map();
  const keep = (to, b) => { clearTimeout(later.get(to)); later.set(to, setTimeout(() => big.set(`post:${to}`, b).catch(() => {}), 800)); };

  let running = 0; const queue = [];
  const pump = () => { while (running < 5 && queue.length) { running++; queue.shift()().finally(() => { running--; pump(); }); } };
  const small = list => (Array.isArray(list) ? list : []).filter(m => !m.isVirtual).map(m => ({ name: m.name, isTracked: !!m.isTracked, isLetter: !!m.isLetter, maxWeight: m.maxWeight, maxValue: CMO.money(m.maxValue), price: CMO.money(m.price) }));
  const fetchOne = (from, to) => new Promise((res, rej) => { queue.push(() => getText(`${API}shippingCosts?locale=en&fromCountry=${from}&toCountry=${to}`, 20000).then(t => res(small(JSON.parse(t)))).catch(rej)); pump(); });

  const known = new Map();
  // the shipping steps from one country to another: { all, tracked } (see CMO.makeTiers)
  function tiers(from, to) {
    const key = `${from}>${to}`;
    if (!known.has(key)) {
      known.set(key, book(to).then(async b => {
        const old = b[from], fresh = () => fetchOne(from, to).then(m => { b[from] = { ts: Date.now(), m }; keep(to, b); return m; });
        if (old && Date.now() - old.ts > WEEK) fresh().catch(() => {}); // an old table is used at once and renewed behind the scenes
        return CMO.makeTiers(old ? old.m : await fresh());
      }));
      known.get(key).catch(() => known.delete(key));
    }
    return known.get(key);
  }
  // from everywhere to one country, for the optimizer: { country name: tiers }
  async function table(to) {
    const out = {}; let bad = 0;
    await Promise.all(Object.keys(COUNTRIES).map(async from => { try { const t = await tiers(+from, to); if (t.all.length) out[COUNTRIES[from]] = t; } catch (e) { bad++; } }));
    if (bad > 5) throw new Error('Cardmarket\'s shipping prices did not load. Try again in a minute.');
    return out;
  }
  /* Where the price jumps: [[up to so many cards, price, tracked?], ...] for cards worth this much together. Letters go by
     weight: 20 g hold 4 cards, 50 g 17, 100 g 40, and not every country has every step (France: 4, then straight to 40). */
  function steps(list, value = 0) {
    const caps = [...new Set(list.map(t => t.maxCards))].sort((a, b) => a - b), out = [];
    for (let n = 1; out.length < 5;) {
      const m = CMO.shipFor(list, n, value); if (!m) break;
      let to = m.maxCards;
      for (const c of caps) if (c > to) { const x = CMO.shipFor(list, c, value); if (x && x.price <= m.price + 0.004) to = c; else break; }
      out.push([to, m.price, m.tracked]); n = to + 1;
    }
    return out;
  }
  // "Up to 4 cards 1,55 €, up to 17 cards 2,60 €, up to 40 cards 4,45 €. Over 25 € of cards only tracked post, from 8,15 €."
  function explain(t, trackedOnly) {
    const list = trackedOnly ? t.tracked : t.all, s = steps(list).filter(x => x[0] <= 400 || x === steps(list)[0]).slice(0, 4), over = CMO.shipFor(t.tracked, 1, 25.01);
    return `${s.map(([n, p], i) => `${i ? 'up to' : 'Up to'} ${CM.plural(Math.min(n, 400), 'card')} ${CM.eur(p)}`).join(', ')}.${!trackedOnly && over && s.length && !s[0][2] ? ` Over 25 € of cards only tracked post, from ${CM.eur(over.price)}.` : ''}`;
  }
  return { COUNTRIES, SHORT, NEAR, idOf, tiers, table, small, steps, explain };
})();
/* Optimizer v2 collector: reads Cardmarket pages the way a visitor does. Plain page loads for card lists and
   shops; for deeper lists, new wants lists and the cart, the page itself in a hidden frame with its own buttons
   pressed. No private endpoints and no session tokens. */
const CMC = (() => {
  const GAME = 'OnePiece';
  const EN = `${location.origin}/en/${GAME}`; // pages are read in English, whatever language the site is shown in
  const HERE = `${location.origin}/${location.pathname.split('/')[1] || 'en'}/${GAME}`; // links for the user
  const CONDS = { MT: 1, NM: 2, EX: 3, GD: 4, LP: 5, PL: 6, PO: 7 };
  const LANGS = { English: 1, French: 2, German: 3, Spanish: 4, Italian: 5, 'S-Chinese': 6, Japanese: 7, Portuguese: 8, Russian: 9, Korean: 10, 'T-Chinese': 11 };
  // languages that are switched off in the special settings are never bought and never shown (French, Japanese, Chinese)
  const off = id => CM.hidden(id), shownLangs = () => Object.values(LANGS).filter(l => !off(l));
  // seller countries outside the EU customs area (import VAT and fees for an EU buyer)
  const NON_EU = new Set(['United Kingdom', 'Switzerland', 'Norway', 'Iceland', 'Liechtenstein', 'Japan', 'Singapore', 'Canada']);
  const path = href => new URL(href, location.origin).pathname.split('/').slice(3).join('/'); // without /en/OnePiece/
  const fail = (code, msg) => Object.assign(new Error(msg), { code });
  const KEPT = 'Everything found so far is kept.';
  const MSG = {
    login: `Cardmarket logged you out. ${KEPT} Log in again in another tab and come back here.`,
    check: `Cardmarket wants a human check. ${KEPT} Open it, tick the box and come back here.`,
    slow: `Cardmarket asks to slow down. ${KEPT} Wait a few minutes.`,
    load: `A Cardmarket page did not load. ${KEPT} Wait a minute.`,
    stopped: 'Stopped.',
  };

  /* ---------- time ----------
     Chrome slows page timers to one tick a minute once a tab has been in the background for 5 minutes, which made
     older versions crawl. Timers in a worker keep their pace. */
  const sleep = (() => {
    let worker = null, seq = 0, tried = false; const waiting = new Map();
    const start = () => { tried = true; try { // only when something waits for the first time
      const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window, src = 'onmessage=e=>setTimeout(()=>postMessage(e.data[0]),e.data[1])';
      worker = new W.Worker(W.URL.createObjectURL(new W.Blob([src], { type: 'text/javascript' })));
      worker.onmessage = e => { const f = waiting.get(e.data); waiting.delete(e.data); if (f) f(); };
      worker.onerror = () => { worker = null; waiting.forEach(f => f()); waiting.clear(); };
    } catch (e) { worker = null; } };
    return ms => new Promise(res => { if (!tried) start(); if (!worker) { setTimeout(res, ms); return; } const id = ++seq; waiting.set(id, res); worker.postMessage([id, ms]); });
  })();

  /* ---------- pace ----------
     One page per 1.8 to 3.2 s; only the first 5 come a little quicker, like opening a few tabs. That stays under 30 pages
     a minute. Much faster reading gets an account logged out, and hours of steady reading bring up Cloudflare's "Verify
     you are human". That check is never clicked or worked around here: the page links to it and waits. */
  const PACE = { burst: 5, refill: 15000, quick: [1300, 700], calm: [1800, 1400], restEvery: 80, rest: 45000, answer: 15000 };
  // so at most 200 pages an hour (a search needs about 60 to 70, two decks up to 130); filling the cart may use 60 more
  const HOUR = 3600e3, HOURLY = 200, CART_EXTRA = 60;
  let opened = []; // when pages were opened in the last hour; the page saves it between visits
  const recent = () => { const cut = Date.now() - HOUR; opened = opened.filter(t => t > cut); return opened.length; };
  const freeAgain = () => new Date((opened[Math.max(0, opened.length - HOURLY + 30)] || Date.now()) + HOUR).toTimeString().slice(0, 5);
  let forCart = false;
  let last = 0, tokens = PACE.burst, seen = Date.now(), run = 0, halted = false, say = () => {};
  const halt = () => { if (halted) throw fail('stopped', MSG.stopped); };
  async function nap(ms) { const end = Date.now() + ms; while (Date.now() < end) { halt(); await sleep(Math.min(250, Math.max(1, end - Date.now()))); } halt(); }
  const refill = () => { const now = Date.now(); tokens = Math.min(PACE.burst, tokens + (now - seen) / PACE.refill); seen = now; };
  async function pace() {
    halt();
    if (recent() >= HOURLY + (forCart ? CART_EXTRA : 0)) throw fail('full', `About ${HOURLY} Cardmarket pages were opened in the last hour, more would not be safe for your account. ${KEPT} Wait until ${freeAgain()}.`);
    if (run && run % PACE.restEvery === 0) { say({ rest: true }); await nap(PACE.rest); say({ rest: false }); }
    refill();
    const [gap, jitter] = tokens >= 1 ? PACE.quick : PACE.calm;
    tokens = Math.max(0, tokens - 1);
    const wait = last + gap + Math.random() * jitter - Date.now();
    if (wait > 0) await nap(wait);
    last = Date.now(); run++; opened.push(last);
  }
  const begin = (f, cart) => { run = 0; halted = false; forCart = !!cart; say = f || (() => {}); };
  const stop = () => { halted = true; };
  // about how long a number of pages takes from now on, in seconds
  function seconds(pages) { refill(); const quick = Math.min(pages, Math.floor(tokens)); return Math.round(quick * 1.6 + (pages - quick) * 2.6); }

  /* ---------- pages ---------- */
  const loggedOut = d => !!d.querySelector('input[type="password"]') && !d.querySelector('header a[href*="ShoppingCart"]');
  const challenged = html => /challenge-platform|Just a moment\.\.\./.test(html.slice(0, 5000));
  async function getDoc(url) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await pace();
      const r = await fetch(url, { credentials: 'include' });
      if (r.status === 429 || r.status === 503) { say({ slow: true }); await nap(60000 * (attempt + 1)); say({ slow: false }); continue; }
      const html = await r.text();
      if (r.status === 403 || challenged(html)) throw fail('check', MSG.check);
      if (!r.ok) throw fail('http', `${MSG.load} (Cardmarket answered ${r.status}.)`);
      const d = new DOMParser().parseFromString(html, 'text/html');
      if (loggedOut(d)) throw fail('login', MSG.login); // it got lost while this page was open
      return d;
    }
    throw fail('slow', MSG.slow);
  }
  // the page itself in a hidden frame, for its own buttons
  async function openFrame(url) {
    await pace();
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
    f.style.cssText = 'position:fixed;left:-4000px;top:0;width:1280px;height:900px;border:0;visibility:hidden';
    let loaded = false; f.addEventListener('load', () => { loaded = true; }, { once: true });
    f.src = url;
    document.body.append(f);
    try {
      for (let i = 0; i < 300 && !loaded; i++) { await sleep(100); halt(); }
      const d = loaded && f.contentDocument;
      if (!d) throw fail('http', MSG.load);
      if (challenged(d.documentElement.innerHTML)) throw fail('check', MSG.check);
      if (loggedOut(d)) throw fail('login', MSG.login);
      return f;
    } catch (e) { f.remove(); throw e; }
  }
  // waits until the frame's page passes the test (it may load a new page meanwhile)
  async function waitFor(f, test, ms, canStop) {
    for (let t = 0; t < ms; t += 150) {
      await sleep(150); if (canStop) halt();
      const d = f.contentDocument, x = d && d.readyState === 'complete' && test(d);
      if (x) return x;
    }
    return null;
  }
  // the messages on a page; the parts of a list in a message ("not added: A B C") are kept apart
  function alerts(d) {
    return [...d.querySelectorAll('.alert,.systemMessage')].map(a => {
      const w = d.createTreeWalker(a, NodeFilter.SHOW_TEXT), out = [];
      for (let n; (n = w.nextNode());) { const t = n.data.replace(/\s+/g, ' ').trim(); if (t) out.push(t); }
      return out.length > 1 && /:$/.test(out[0]) ? `${out[0]} ${out.slice(1).join(', ')}` : out.join(' ');
    }).filter(Boolean);
  }

  /* ---------- reading offers ---------- */
  const tip = e => (e.getAttribute('data-bs-original-title') || e.getAttribute('data-bs-title') || e.getAttribute('title') || e.getAttribute('aria-label') || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const tipsOf = el => [...el.querySelectorAll('[title],[data-bs-original-title],[data-bs-title],[aria-label]')].map(tip).filter(Boolean);
  function priceOf(r) {
    for (const e of [...r.querySelectorAll('.price-container .color-primary'), ...r.querySelectorAll('.color-primary'), ...r.querySelectorAll('.price-container')]) {
      const m = e.textContent.match(/\d[\d.]*,\d{2}/);
      if (m) return CMO.money(m[0]);
    }
    return NaN;
  }
  function basics(r, tips) {
    const exp = r.querySelector('a[href*="/Expansions/"]');
    return Object.assign(CMO.noteOf(noteText(r)), {
      id: (r.id || '').replace(/\D/g, ''), price: priceOf(r), qty: parseInt(r.querySelector('.item-count')?.textContent, 10) || 0,
      cond: (r.querySelector('.article-condition') || r.querySelector('.badge'))?.textContent.trim() || '', lang: tips.find(t => LANGS[t]) || '',
      exp: exp ? exp.textContent.trim() || exp.getAttribute('href').split('/').pop().replace(/-/g, ' ') : '', pid: CM.productOf(r),
    });
  }
  // what the seller wrote next to it (the same text is there twice, the second time for phones)
  const noteText = r => { const e = r.querySelector('.product-comments'), s = e && (e.querySelector('.fst-italic') || e); return s ? s.textContent : ''; };
  const good = x => !x.no && x.id && x.price >= 0 && x.qty > 0 && !(LANGS[x.lang] && off(LANGS[x.lang]));
  let dest = ''; // the buyer's country, from "Avg. delivery time from Spain to Germany"
  function listRows(d) {
    const rows = [...d.querySelectorAll('.article-row')].map(r => {
      const tips = tipsOf(r), loc = tips.find(t => /^Item location:/i.test(t)), est = tips.map(t => t.match(/delivery time from (.+?) to (.+?)\s*:/i)).find(Boolean);
      if (est) dest = est[2].trim();
      const sales = tips.map(t => t.match(/^(\d+) Sales/)).find(Boolean);
      return Object.assign(basics(r, tips), {
        seller: r.querySelector('a[href*="/Users/"]')?.textContent.trim(),
        country: loc ? loc.replace(/^Item location:\s*/i, '').trim() : est ? est[1].trim() : '',
        sales: sales ? sales[1] : r.querySelector('.sell-count')?.textContent.trim() || '',
        pro: tips.some(t => /^(Professional|Powerseller)/i.test(t)),
        cannotBuy: tips.some(t => /cannot buy/i.test(t)),
        trackedOnly: tips.some(t => /Untracked shipping is not eligible/i.test(t)),
        customs: tips.some(t => /outside your customs territory/i.test(t)),
      });
    }).filter(x => x.seller);
    // how far the list was read counts every row, French ones too
    return { rows: rows.filter(good), read: rows.length, last: rows.length ? rows[rows.length - 1].price : 0, more: !!d.getElementById('loadMoreButton') };
  }
  // a card's list for one group of seller countries: its languages (never French) and its condition
  function listUrl(card, countryIds) {
    const langs = (card.langs || []).filter(l => !off(l)), q = [`language=${(langs.length ? langs : shownLangs()).join(',')}`];
    if (card.minCond > 1) q.push(`minCondition=${card.minCond}`);
    return `${EN}/${path(card.url)}?${q.join('&')}&sellerCountry=${countryIds.join(',')}`;
  }
  /* Offers of one card, cheapest first, 50 at a time. The first 50 are one plain page load. Going deeper loads the
     page in a hidden frame and presses its own "Show more results"; the frame stays open for the next step. */
  let deep = null; // { url, frame }
  const dropFrame = () => { if (deep) { deep.frame.remove(); deep = null; } };
  async function list(card, countryIds, from) {
    const url = listUrl(card, countryIds);
    if (!from) return Object.assign(listRows(await getDoc(url)), { cost: 1 });
    let cost = 0;
    if (!deep || deep.url !== url) { dropFrame(); deep = { url, frame: await openFrame(url) }; cost++; }
    const d = deep.frame.contentDocument, count = () => d.querySelectorAll('.article-row').length;
    const button = () => { const b = d.getElementById('loadMoreButton'); return b && !b.disabled && b.offsetParent !== null ? b : null; };
    while (count() <= from && count() < 300 && button()) {
      const before = count();
      await pace(); cost++;
      button().click();
      for (let i = 0; i < 100 && count() <= before; i++) { await sleep(100); halt(); }
      if (count() <= before) { const note = alerts(d).join(' '); dropFrame(); throw /log ?in/i.test(note) ? fail('login', MSG.login) : fail('slow', MSG.slow); }
    }
    const x = listRows(d);
    return Object.assign(x, { cost, more: !!button() && x.read < 300 });
  }

  /* Everything a seller has from one wants list: their shop with Cardmarket's own wants filter, cheapest first,
     20 offers per page. */
  const shopUrl = (seller, listId, page = 1, base = EN) => `${base}/Users/${encodeURIComponent(seller)}/Offers/Singles?sortBy=price_asc&idWantslist=${listId}${page > 1 ? `&site=${page}` : ''}`;
  function shopRows(d, cards) { // cards: the ones of the wants list, null = whatever the page shows
    if (!cards) return [...d.querySelectorAll('.article-row')].map(offerOf).filter(x => x && good(x));
    const byPath = new Map(cards.filter(c => c.mode === 'product').map(c => [path(c.url), c])), byCode = new Map(cards.filter(c => c.mode === 'any').map(c => [c.code, c]));
    return [...d.querySelectorAll('.article-row')].map(r => {
      const a = r.querySelector('a[href*="/Products/"]'), card = a && (byPath.get(path(a.getAttribute('href'))) || byCode.get(codeOf(a.textContent)));
      return card ? Object.assign(basics(r, tipsOf(r)), { key: card.key }) : null;
    }).filter(x => x && good(x));
  }
  // an offer in a shop as it stands on the page, with its card
  const offerOf = r => { const a = r.querySelector('a[href*="/Products/"]'); return a ? Object.assign(basics(r, tipsOf(r)), { name: a.textContent.trim().replace(/\s+/g, ' '), code: codeOf(a.textContent), path: path(a.getAttribute('href')) }) : null; };
  async function shopPage(seller, listId, page) {
    const d = await getDoc(shopUrl(seller, listId, page));
    return { rows: [...d.querySelectorAll('.article-row')].map(offerOf).filter(x => x && good(x)), more: pagesOf(d) > page };
  }
  const pagesOf = d => +((d.body.textContent.match(/Page\s+\d+\s+of\s+(\d+)/) || [])[1] || 1);
  async function shop(seller, listId, page, cards) {
    const d = await getDoc(shopUrl(seller, listId, page));
    return { rows: shopRows(d, cards), more: pagesOf(d) > page, cost: 1 };
  }

  /* ---------- wants lists ---------- */
  const codeOf = name => (String(name).match(/\(([A-Z]{1,4}\d{0,2}-\d{2,3}[A-Z]?)\)/) || [])[1] || '';
  // the tiles of the Wants page: number, name, picture, "14 Wants (45 Cards)"
  function wantsTiles(d) {
    const out = new Map();
    d.querySelectorAll('main a[href*="/Wants/"]').forEach(a => {
      const id = (a.getAttribute('href').match(/\/Wants\/(\d+)\/?$/) || [])[1];
      if (!id || a.closest('.cm-root')) return; // the optimizer's own links are not Cardmarket's tiles
      const box = a.closest('.card, .card-body') || a.closest('tr') || a, img = box.querySelector('img');
      const old = out.get(id), name = (box.querySelector('.card-title, h3')?.textContent || a.textContent).trim();
      // "My Deck 2" and "10 Wants (37 Cards)" stand right next to each other: take the name off first
      const n = (box.querySelector('.card-subtitle') || box).textContent.replace(name, ' ').match(/(\d+)\s+Wants?\s*\((\d+)\s+Cards?\)/i);
      if (old && (old.name || !name)) return;
      out.set(id, { id, name, art: img ? img.getAttribute('data-echo') || img.getAttribute('src') || '' : '', wants: n ? +n[1] : 0, copies: n ? +n[2] : 0 });
    });
    return [...out.values()].map(l => Object.assign(l, { name: l.name || `List ${l.id}` }));
  }
  async function lists(fromThisPage) {
    const here = fromThisPage ? wantsTiles(document) : [];
    return here.length ? here : wantsTiles(await getDoc(`${EN}/Wants`));
  }
  // several chosen versions: the row names them, the catalog knows their numbers (once it is loaded)
  function resolve(rows) {
    if (CAT.loaded) for (const r of rows) if (r.products === null && r.sets.length) { const c = CAT.card(r.code) || CAT.byMeta((CAT.product(r.pic) || {}).meta); r.products = c ? CAT.picked(c, r.sets) : null; }
    return rows;
  }
  // every row of a list page as it is on Cardmarket
  function wantsRows(d) {
    return resolve([...d.querySelectorAll('main table tbody tr')].map(tr => {
      const a = tr.querySelector('td.name a, a[href*="/Products/"], a[href*="/Cards/"]'), amount = tr.querySelector('td.amount');
      if (!a || !amount) return null;
      const p = path(a.getAttribute('href')), name = a.textContent.trim().replace(/\s+/g, ' '), langBox = tr.querySelector('td.languages'), set = tr.querySelector('td.expansion');
      const art = [...tr.querySelectorAll('td.preview *')].flatMap(e => [...e.attributes].map(x => (x.value.match(/(?:https?:)?\/\/[^"'\s>]+\.(?:jpg|png|webp)/i) || [])[0])).find(Boolean) || '', pic = +(art.match(/\/(\d+)\.(?:jpg|png)/) || [])[1] || 0;
      const one = !/^Cards\//.test(p), any = !one && (!set || /^(Any|Alle|Todas?|Tous|Tutte|Qualsiasi|Cualquiera|N.importe)?$/i.test(set.textContent.trim()) && !set.querySelector('a'));
      return {
        want: tr.querySelector('input[name="checkWantsRow[]"]')?.dataset.idWant || '', path: p, name, code: codeOf(name), n: parseInt(amount.textContent, 10) || 1,
        langs: [...new Set((langBox ? tipsOf(langBox) : []).map(t => LANGS[t]).filter(Boolean))], cond: CONDS[(tr.querySelector('td.condition .badge') || tr.querySelector('td.condition'))?.textContent.replace(/[^A-Z]/g, '').slice(0, 2)] || 7,
        // chosen versions: [] = any, null = some, but the page does not say which
        products: any ? [] : one && pic ? [pic] : null, sets: any || !set ? [] : [...(set.querySelector('.expansion-symbol') ? set.querySelectorAll('.expansion-symbol') : set.querySelectorAll('a,span[title],span[data-bs-original-title]'))].map(e => tip(e) || e.textContent.trim()).filter(Boolean),
        price: CMO.money((tr.querySelector('td.buyPrice') || { textContent: '' }).textContent) || 0, art: art.startsWith('//') ? 'https:' + art : art, pic,
      };
    }).filter(Boolean));
  }
  // the same for the optimizer: rows of the same card with the same wishes together
  function wantsCards(d, listId) {
    const out = new Map(), rows = wantsRows(d);
    for (const w of rows) {
      const key = keyOf(listId, w);
      if (out.has(key)) { out.get(key).need += w.n; continue; }
      out.set(key, { key, list: String(listId), name: w.name, code: w.code, url: `${HERE}/${w.path}`, art: w.art, mode: /^Cards\//.test(w.path) ? 'any' : 'product', need: w.n, langs: w.langs, minCond: w.cond, products: w.products && w.products.length ? w.products : [] });
    }
    return Object.assign([...out.values()], { rows });
  }
  const keyOf = (listId, w) => [listId, w.path, w.langs.join('.'), Object.keys(CONDS).find(k => CONDS[k] === w.cond), ...(w.sets.length > 1 ? [w.sets.join('+')] : [])].join('|');
  async function wantsList(id) { return wantsCards(await getDoc(`${EN}/Wants/${id}`), id); }

  /* ---------- changing want lists ----------
     Always through Cardmarket's own forms, pressed in a hidden frame: New List, Add Deck List, the edit page of a card,
     and on the list itself "Modify selected" and "Delete Selected" for many cards at once. */
  const wantsUrl = id => `${EN}/Wants/${id}`;
  const plainName = name => name.replace(/[^A-Za-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
  async function newList(name) {
    const clean = plainName(name) || 'New list', f = await openFrame(`${EN}/Wants`);
    try {
      const d = f.contentDocument, box = d.querySelector('input[name="wlName"]');
      if (!box) throw fail('form', 'Cardmarket\'s New List form was not there. Create the list on Cardmarket by hand, then reload this page.');
      box.value = clean;
      await pace();
      box.form.querySelector('[type="submit"]').click();
      const id = await waitFor(f, x => x !== d && (f.contentWindow.location.pathname.match(/\/Wants\/(\d+)/) || [])[1], 20000);
      if (!id) throw fail('form', `Cardmarket did not create the list. ${alerts(f.contentDocument).join(' ')}`);
      return { id, name: clean };
    } finally { f.remove(); }
  }
  // lines: ["4 Stussy OP07-085", ...]; a set name in brackets at the end picks the version of that set. Returns what was not recognised
  async function addLines(id, lines) {
    const f = await openFrame(`${wantsUrl(id)}/AddDeckList`);
    try {
      const ta = f.contentDocument.querySelector('textarea[name="addDecklist"]');
      if (!ta) throw fail('form', 'Cardmarket\'s Add Deck List form was not there, so no card was added.');
      ta.value = lines.join('\n');
      await pace();
      ta.form.querySelector('[type="submit"]').click();
      const said = await waitFor(f, x => { const a = alerts(x).filter(t => /added/i.test(t)); return a.length ? a : null; }, 25000);
      if (!said) throw fail('form', 'Cardmarket did not confirm the new cards. Look at the list on Cardmarket.');
      return said.filter(t => /not added/i.test(t)).join(' ').replace(/^.*not added:?\s*/i, '');
    } finally { f.remove(); }
  }

  // "Miss Doublefinger(Zala) (OP01-080) (V.2)" -> "Miss Doublefinger(Zala)", the way Add Deck List wants it
  const bareName = n => n.replace(/\s*\([A-Z]{1,4}\d{0,2}-\d{2,3}[A-Z]?\)/, '').replace(/\s*\(V\.\d+\)\s*$/, '').trim();
  const boxOf = (d, want) => d.querySelector(`input[name="checkWantsRow[]"][data-id-want="${want}"]`);
  // ticks the rows, fills the form with fill(form), presses its button and waits for the list to come back
  async function press(f, formId, wants, fill) {
    const d = f.contentDocument, form = d.getElementById(formId), button = form && [...form.elements].find(x => x.type === 'submit');
    if (!button) throw fail('form', 'Cardmarket\'s list page looks different than usual, so nothing was changed.');
    d.querySelectorAll('input[name="checkWantsRow[]"]').forEach(b => { if (b.checked !== wants.includes(b.dataset.idWant)) b.click(); });
    const ticked = wants.filter(w => boxOf(d, w)?.checked).length;
    if (ticked !== wants.length) throw fail('form', `Only ${ticked} of ${wants.length} cards were found on the list. It may have been changed in another tab: reload this page.`);
    if (fill) fill(form);
    await pace();
    button.disabled = false; button.classList.remove('disabled');
    button.click();
    const x = await waitFor(f, y => y !== d && y.getElementById('ModifyForm') ? y : y !== d && /\/Wants\/\d+/.test(f.contentWindow.location.pathname) && y.querySelector('main h1') ? y : null, 25000);
    if (!x) throw fail('form', `Cardmarket did not confirm the change. ${f.contentDocument ? alerts(f.contentDocument).join(' ') : ''}`.trim());
    if (loggedOut(x)) throw fail('login', MSG.login);
    return x;
  }
  const choose = (sel, values) => { if (!sel) return; [...sel.options].forEach(o => { o.selected = values.map(String).includes(o.value); }); sel.dispatchEvent(new Event('change', { bubbles: true })); };
  const asPrice = x => (x ? x.toFixed(2) : '0.00');
  /* What to change on many wants at once: { n, langs, cond, price, copy }, only what is given. The form opens with the
     language, condition and marks that were used last anywhere on Cardmarket, and an empty field changes nothing (both seen
     live). So every field is emptied first, otherwise an old "Near Mint" would ride along. */
  const bulk = c => form => {
    const e = form.elements, langs = form.querySelector('select[name="idLanguages[]"]');
    for (const n of ['minCondition', 'isSigned', 'isAltered', 'mailAlert', 'move', 'copy']) {
      const o = e[n] && [...e[n].options].find(x => !x.textContent.trim());
      if (e[n] && !o) throw fail('form', 'Cardmarket\'s form looks different than usual, so nothing was changed.');
      if (o) choose(e[n], [o.value]);
    }
    choose(langs, []); e.amount.value = ''; e.wishPrice.value = '';
    if (c.n) e.amount.value = String(c.n);
    if (c.langs) choose(langs, c.langs.length ? c.langs : [0]);
    if (c.cond) choose(e.minCondition, [c.cond]);
    if (c.price !== undefined) e.wishPrice.value = asPrice(c.price);
    if (c.copy) choose(e.copy, [c.copy]);
  };
  // the edit page of one card (or the Add Cards page): the only place where exact versions can be chosen
  async function editPage(url, w) {
    const f = await openFrame(url);
    try {
      const d = f.contentDocument, form = [...d.querySelectorAll('main form')].find(x => x.querySelector('[name="amount"]') && x.querySelector('select[name="minCondition"]'));
      if (!form) throw fail('form', `Cardmarket's edit page for ${w.name} was not there.`);
      form.querySelector('[name="amount"]').value = String(w.n);
      if (w.products) {
        const s = form.querySelector('select[name="idProduct[]"]'), there = s ? w.products.filter(p => [...s.options].some(o => +o.value === p)) : [];
        if (w.products.length && !there.length) throw fail('form', `Cardmarket does not offer the chosen version of ${w.name} for want lists.`);
        choose(s, there);
      }
      choose(form.querySelector('select[name="idLanguage[]"]'), w.langs);
      choose(form.querySelector('select[name="minCondition"]'), [w.cond]);
      const price = form.querySelector('[name="wishPrice"]'); if (price) price.value = w.price ? asPrice(w.price) : '';
      await pace();
      const old = new Set(d.querySelectorAll('.alert')), news = () => [...d.querySelectorAll('.alert')].filter(a => !old.has(a) && a.textContent.trim());
      form.querySelector('[type="submit"]').click();
      const x = await waitFor(f, y => (y !== d || news().length ? y : null), 25000);
      if (!x) throw fail('form', `Cardmarket did not confirm the change of ${bareName(w.name)}.`);
      if (loggedOut(x)) throw fail('login', MSG.login);
      if (x === d && !news().some(a => /success/.test(a.className))) throw fail('form', `Cardmarket did not take ${bareName(w.name)}: ${news().map(a => a.textContent.trim().replace(/\s+/g, ' ')).join(' ')}`);
    } finally { f.remove(); }
  }

  const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));
  const rowKey = w => [w.want, w.n, w.langs.slice().sort().join('.'), w.cond, w.price, (w.sets || []).join('+')].join('|');
  /* What has to happen to get from before to after. Items: { want, name, code, meta, n, langs, cond, price, products };
     without want = new, missing or n = 0 = to be removed. */
  function planChanges(before, after) {
    const plan = { remove: [], groups: new Map(), edit: [], add: [] }, left = new Map(after.filter(x => x.want && x.n > 0).map(x => [x.want, x]));
    for (const b of before) {
      const x = left.get(b.want);
      if (!x) { plan.remove.push(b); continue; }
      if (x.products && !(b.products && same(x.products, b.products))) { plan.edit.push(x); continue; }
      const c = {};
      if (x.n !== b.n) c.n = x.n;
      if (!same(x.langs, b.langs)) c.langs = x.langs;
      if (x.cond !== b.cond) c.cond = x.cond;
      if ((x.price || 0) !== (b.price || 0)) c.price = x.price || 0;
      if (!Object.keys(c).length) continue;
      const k = JSON.stringify(c); if (!plan.groups.has(k)) plan.groups.set(k, { c, wants: [] });
      plan.groups.get(k).wants.push(b.want);
    }
    plan.add = after.filter(x => !x.want && x.n > 0);
    // pages: the list, two per press, the deck list form and the list again for new cards
    const lists = plan.add.filter(listable), single = plan.edit.length + plan.add.filter(x => !listable(x) || (x.products && x.products.length)).length;
    plan.pages = !plan.remove.length && !plan.groups.size && !plan.add.length && !plan.edit.length ? 0 : 1 + (plan.remove.length ? 1 : 0) + plan.groups.size + (lists.length ? 3 + new Set(lists.map(x => [x.langs, x.cond, x.price])).size : 0) + 2 * single + (single ? 1 : 0);
    return plan;
  }
  const letters = t => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const sameCard = (x, r) => (x.code || r.code ? x.code === r.code : letters(bareName(x.name)) === letters(bareName(r.name)));
  const differs = (x, r) => { const c = {}; if (x.n !== r.n) c.n = x.n; if (!same(x.langs, r.langs)) c.langs = x.langs; if (x.cond !== r.cond) c.cond = x.cond; if ((x.price || 0) !== (r.price || 0)) c.price = x.price || 0; return Object.keys(c).length ? c : null; };
  const group = (m, c, want) => { const k = JSON.stringify(c); if (!m.has(k)) m.set(k, { c, wants: [] }); m.get(k).wants.push(want); };
  // Add Deck List takes names with a code; it stumbles over brackets in a name ("Miss Doublefinger(Zala)", seen live)
  const listable = x => !!x.code && !/[()]/.test(bareName(x.name));
  // before = null: whatever is on Cardmarket now, and after is a function that turns those rows into the wished ones
  async function applyChanges(id, before, after, say = () => {}) {
    const notes = [], words = n => (n === 1 ? '1 card' : `${n} cards`), title = x => bareName(x.name);
    const count = p => (p.remove.length ? 1 : 0) + p.groups.size + (p.add.some(listable) ? 2 : 0) + p.add.filter(x => !listable(x)).length + p.edit.length + p.add.filter(x => listable(x) && x.products && x.products.length).length;
    let plan = before && planChanges(before, after), steps = plan ? count(plan) : 1, step = 0, rows = null;
    const next = text => say({ text, i: ++step, n: Math.max(steps, step) });
    if (!steps) return { rows: before, notes };
    const press1 = async (f, groups, text) => { for (const g of groups.values()) { next(text(g)); await press(f, 'ModifyForm', g.wants, bulk(g.c)); } rows = wantsRows(f.contentDocument); };
    let f = await openFrame(wantsUrl(id));
    try {
      const now = wantsRows(f.contentDocument);
      if (!before) { before = now; after = after(now); plan = planChanges(before, after); steps = count(plan); }
      if (now.map(rowKey).sort().join() !== before.map(rowKey).sort().join()) throw fail('changed', 'This list was changed on Cardmarket in the meantime, so nothing was saved.');
      if (plan.remove.length) { next(`Removing ${words(plan.remove.length)}`); await press(f, 'DeleteForm', plan.remove.map(x => x.want)); }
      await press1(f, plan.groups, g => `Changing ${words(g.wants.length)}${g.c.n ? ` to ${g.c.n} ${g.c.n === 1 ? 'copy' : 'copies'}` : ''}`);
    } finally { f.remove(); }
    // new cards: many at once by name, the others one by one on Cardmarket's Add Cards page
    const known = new Set(rows.map(r => r.want)), addUrl = x => `${wantsUrl(id)}/AddCards?idMetacard=${x.meta}`;
    const claim = () => plan.add.forEach(x => { const r = !x.want && rows.find(y => !known.has(y.want) && sameCard(x, y)); if (r) { known.add(r.want); x.want = r.want; } });
    let reread = false;
    if (plan.add.length) {
      const byName = plan.add.filter(listable), single = plan.add.filter(x => !byName.includes(x));
      if (byName.length) { next(`Adding ${words(byName.length)}`); await addLines(id, byName.map(x => `${x.n} ${title(x)} ${x.code}`)); }
      for (const x of single) { next(`Adding ${title(x)}`); await editPage(addUrl(x), x); reread = true; }
      if (byName.length) {
        f = await openFrame(wantsUrl(id));
        try {
          rows = wantsRows(f.contentDocument); claim();
          const groups = new Map();
          for (const x of byName) {
            if (!x.want) continue;
            if (x.products && x.products.length) { plan.edit.push(x); continue; }
            const c = differs(x, rows.find(r => r.want === x.want)); if (c) group(groups, c, x.want);
          }
          await press1(f, groups, () => 'Setting language and condition of the new cards');
        } finally { f.remove(); }
        // a name Cardmarket did not know: the same card by its number
        for (const x of byName.filter(y => !y.want)) { next(`Adding ${title(x)}`); if (x.meta) { await editPage(addUrl(x), x); reread = true; } }
      }
    }
    for (const x of plan.edit) { next(`Choosing the version of ${title(x)}`); await editPage(`${wantsUrl(id)}/${x.want}`, x); reread = true; }
    // does the list look as asked for? What does not is set once more, then told
    const wished = after.filter(x => x.n > 0), look = () => { claim(); return wished.map(x => [x, rows.find(r => r.want === x.want)]); };
    if (reread) rows = wantsRows(await getDoc(wantsUrl(id)));
    const again = new Map(); for (const [x, r] of look()) { const c = r && differs(x, r); if (c) group(again, c, r.want); }
    if (again.size) { steps += again.size; f = await openFrame(wantsUrl(id)); try { await press1(f, again, () => 'Correcting what did not stick'); } finally { f.remove(); } }
    const off = look().map(([x, r]) => {
      if (!r) return `${title(x)} is missing`;
      const c = differs(x, r) || {}, what = [c.n && 'amount', c.langs && 'language', c.cond && 'condition', x.products && r.products && !same(x.products, r.products) && 'version'].filter(Boolean);
      return what.length ? `${title(x)} (${what.join(' and ')})` : '';
    }).filter(Boolean);
    if (off.length) notes.push(`Not saved as wished: ${off.join(', ')}. Look at the list on Cardmarket.`);
    if (rows.length > wished.length) notes.push('The list has more cards than shown here.');
    return { rows, notes };
  }
  async function copyList(from, to) {
    const f = await openFrame(wantsUrl(from));
    try { const w = wantsRows(f.contentDocument).map(r => r.want); if (w.length) await press(f, 'ModifyForm', w, bulk({ copy: to })); } finally { f.remove(); }
  }
  // the box behind "Wants Options"
  async function options(f, action) {
    const a = f.contentDocument.querySelector('a[data-modal*="Wants_OptionsModal"]');
    if (!a) throw fail('form', 'Cardmarket\'s Wants Options were not there.');
    await pace(); a.click();
    const form = await waitFor(f, d => { const x = d.querySelector(`#modal form[action*="${action}"]`); return x && x.querySelector('button,[type="submit"]') ? x : null; }, 15000);
    if (!form) throw fail('form', 'Cardmarket\'s Wants Options did not open.');
    return form;
  }
  async function renameList(id, name) {
    const clean = plainName(name), f = await openFrame(wantsUrl(id));
    try {
      const d = f.contentDocument, form = await options(f, 'EditWantsListName'), box = form.querySelector('input[type="text"]');
      box.value = clean; await pace(); form.querySelector('button,[type="submit"]').click();
      const ok = await waitFor(f, x => (x !== d && x.querySelector('main h1') ? x.querySelector('main h1').textContent.trim() : null), 20000);
      if (ok !== clean) throw fail('form', 'Cardmarket did not take the new name.');
      return clean;
    } finally { f.remove(); }
  }
  // only empty lists can be deleted, so the cards go first
  async function deleteList(id, name) {
    const f = await openFrame(wantsUrl(id));
    try {
      if (f.contentDocument.querySelector('main h1')?.textContent.trim() !== name) throw fail('form', `The list "${name}" was not where it should be, so nothing was deleted.`);
      const w = wantsRows(f.contentDocument).map(r => r.want);
      if (w.length) await press(f, 'DeleteForm', w);
      if (wantsRows(f.contentDocument).length) throw fail('form', 'The list still has cards, so it was not deleted.');
      const form = await options(f, 'DeleteWantsList'), b = form.querySelector('button,[type="submit"]');
      if (b.disabled) throw fail('form', 'Cardmarket does not let this list be deleted. It is empty now.');
      await pace(); b.click();
      if (!await waitFor(f, () => /\/Wants\/?$/.test(f.contentWindow.location.pathname), 20000)) throw fail('form', 'Cardmarket did not confirm that the list is gone.');
    } finally { f.remove(); }
  }

  /* ---------- the Cardmarket cart ---------- */
  function cartTotal(d) { const a = d && d.querySelector('header a[href*="ShoppingCart"]'), m = a && a.textContent.match(/\d[\d.]*,\d{2}/); return m ? CMO.money(m[0]) : null; }
  // the little number on the cart: copies in it. An empty cart shows none; null = there is money in it, but no number
  function cartCount(d) {
    const box = d && (d.getElementById('sc_menuhub') || d.querySelector('header a[href*="ShoppingCart"]'));
    if (!box) return null;
    for (let n, w = d.createTreeWalker(box, NodeFilter.SHOW_TEXT); (n = w.nextNode());) if (/^\s*\d+\s*$/.test(n.data)) return +n.data;
    return cartTotal(d) ? null : 0;
  }
  /* The cart page as a list: copies, seller, price, the text, and every long number in the row (one of them is the
     offer's). The copies must add up to the number on the cart, otherwise the page is not believed (null). */
  function cartRows(d) {
    const main = d.querySelector('main') || d.body, table = main.querySelectorAll('tbody tr'), els = table.length ? table : main.querySelectorAll('[data-article-id]');
    const words = e => { const w = d.createTreeWalker(e, NodeFilter.SHOW_TEXT), out = []; for (let n; (n = w.nextNode());) out.push(n.data); return out.join(' ').replace(/\s+/g, ' ').trim(); };
    const rows = [...els].map(r => {
      const text = words(r), box = r.querySelector('select'), n = parseInt(r.getAttribute('data-amount'), 10) || +(text.match(/(?:^|\s)(\d{1,3})\s?[x×](?=\s|$)/) || [])[1] || (box && parseInt(box.value, 10)) || 0;
      if (!n) return null;
      const ids = new Set(), price = (text.match(/(\d[\d.]*,\d{2})\s*€/) || [])[1];
      [r, ...r.querySelectorAll('*')].forEach(e => { for (const a of e.attributes) for (const [m] of a.value.matchAll(/(?<!\d)\d{8,12}(?!\d)/g)) ids.add(m); });
      let seller = null;
      for (let b = r.parentElement; b && b !== main && !seller; b = b.parentElement) seller = b.querySelector('a[href*="/Users/"]');
      return { n, ids, text, seller: seller ? seller.textContent.trim() : '', price: price ? CMO.money(price) : NaN };
    }).filter(Boolean);
    const copies = l => l.reduce((a, r) => a + r.n, 0), count = cartCount(d);
    if (count === null) return rows.length ? rows : null;
    if (copies(rows) === count) return rows;
    // the page may hold everything twice, the second time hidden for phones: every other one of equal rows
    const seen = new Map(), once = rows.filter(r => { const k = [r.seller, r.text, r.n, ...r.ids].join('|'), n = seen.get(k) || 0; seen.set(k, n + 1); return n % 2 === 0; });
    return copies(once) === count ? once : null;
  }
  // everything in the cart: [{ n, seller, price, code }], null = the page could not be read
  async function cartList() { const rows = cartRows(await getDoc(`${EN}/ShoppingCart`)); return rows && rows.map(r => ({ n: r.n, seller: r.seller, price: r.price, code: codeOf(r.text) })); }
  // the cart was filled in a hidden frame, so the total in this page's own header is updated by hand
  function showTotal(x) {
    const link = document.querySelector('header a[href*="ShoppingCart"]'), w = link && document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
    for (let n; w && (n = w.nextNode());) if (/\d,\d{2}/.test(n.data)) { n.data = n.data.replace(/\d[\d.]*,\d{2}/, x.toFixed(2).replace('.', ',')); return; }
  }
  // how many copies of some offers are in the cart: [{ id, want, seller, price, code, name }] -> Map id -> copies
  async function inCart(offers) {
    const d = await getDoc(`${EN}/ShoppingCart`), rows = cartRows(d), out = new Map();
    if (!rows) throw fail('form', 'Cardmarket\'s cart page looks different than usual, so it could not be checked. Compare your cart with the packages below before you add more.');
    const byNumber = offers.some(o => rows.some(r => r.ids.has(String(o.id)))), copies = l => l.reduce((a, r) => a + r.n, 0), left = new Map();
    for (const o of offers) {
      let n;
      if (byNumber) n = copies(rows.filter(r => r.ids.has(String(o.id))));
      else { // no offer numbers on the page: the seller, the card and the price say it too; equal offers share the copies
        const same = rows.filter(r => r.seller === o.seller && r.text.includes(o.code ? `(${o.code})` : o.name)), exact = same.filter(r => Math.abs(r.price - o.price) < 0.005), hits = exact.length ? exact : same;
        const k = hits.map(r => rows.indexOf(r)).join(), rest = left.has(k) ? left.get(k) : copies(hits);
        n = Math.min(rest, o.want); left.set(k, rest - n);
      }
      if (n) out.set(String(o.id), n);
    }
    out.total = cartTotal(d);
    return out;
  }
  /* Puts one package in the cart the way a click does: the seller's shop with the wants filter, the lines ticked, and
     the page's own cart button. Every offer is checked first; a sold, short or dearer one is reported, not added.
     Whenever something does not add up (a card missing in the shop, no answer, fewer cards than asked for) the cart page
     decides, so nothing is ever added twice or called sold while it lies in the cart.
     lines: [{ id, qty, price, have, code, name }] of one seller and one wants list; have = copies of it that are in the cart already.
     holds: copies the whole cart should have at least; with fewer it stops, because the caller's marks are old.
     Returns a Map: id -> { kind, has, ... }; has = copies of the offer in the cart, where that is known.
     kind: added, part (some copies went in), gone, fewer, price, failed (not in the cart), unsure (cart not readable). */
  async function addPackage(seller, listId, lines, cards, holds = 0) {
    const all = new Map(lines.map(l => [String(l.id), l])), left = new Map(all), out = new Map(), doubt = new Map();
    try {
      // cheapest first, 20 a page: big shops are read on only while their prices are still below the cards looked for
      for (let page = 1, pages = 1, top = 0; page <= pages && left.size && (page <= 4 || top <= Math.max(...[...left.values()].map(l => l.price)) + 0.004); page++) {
        const f = await openFrame(shopUrl(seller, listId, page));
        try {
          const d = f.contentDocument, ready = [], had = cartCount(d);
          if (had !== null && had < holds) throw fail('cart', 'Your Cardmarket cart holds fewer cards than were added from here, so the marks below were corrected. Press the button again to add what is missing.');
          pages = Math.min(15, pagesOf(d));
          for (const x of shopRows(d, cards)) {
            const l = left.get(x.id);
            top = Math.max(top, x.price);
            if (!l) continue;
            left.delete(x.id);
            if (x.qty < l.qty) doubt.set(x.id, { kind: 'fewer', qty: x.qty, price: x.price });
            else if (x.price > l.price + 0.004) out.set(x.id, { kind: 'price', qty: x.qty, price: x.price });
            else ready.push([x, l]);
          }
          if (!ready.length) continue;
          const button = d.querySelector('#BuyAllForm button[type="submit"]');
          if (!button) { ready.forEach(([x]) => out.set(x.id, { kind: 'failed', msg: 'This shop page has no cart button.' })); continue; }
          for (const [x, l] of ready) {
            const amount = d.querySelector(`select[name="amount[${x.id}]"]`), box = d.querySelector(`input[type="checkbox"][name="idArticle[${x.id}]"]`);
            if (amount) { amount.value = String(l.qty); amount.dispatchEvent(new Event('change', { bubbles: true })); }
            if (box && !box.checked) box.click();
          }
          const before = cartTotal(d) || 0, want = ready.reduce((a, [, l]) => a + l.qty, 0);
          await pace();
          button.disabled = false; button.classList.remove('disabled');
          button.click();
          // from here on the page finishes even if Stop is pressed: a half-known cart helps nobody
          const after = await waitFor(f, x => { const t = cartTotal(x); return t !== null && t > before + 0.004 ? t : null; }, PACE.answer);
          const now = cartCount(f.contentDocument), msg = after === null && f.contentDocument ? alerts(f.contentDocument).join(' ').slice(0, 200) : '';
          // the number of copies in the cart must have grown by what was asked for; without that number the cart page is read
          if (after !== null && had !== null && now !== null && now - had >= want) {
            ready.forEach(([x, l]) => out.set(x.id, { kind: 'added', has: (l.have || 0) + l.qty, cart: after }));
            holds += want;
          } else ready.forEach(([x]) => doubt.set(x.id, { kind: after === null ? 'failed' : 'gone', cart: after, msg, asked: true }));
        } finally { f.remove(); }
      }
      left.forEach((l, id) => doubt.set(id, { kind: 'gone' }));
    } catch (e) {
      doubt.forEach((x, id) => { if (x.asked) out.set(id, { kind: 'unsure' }); });
      throw Object.assign(e, { done: out }); // what is known so far must not get lost
    }
    if (doubt.size) {
      const stopped = halted;
      halted = false;
      const have = await inCart([...doubt.keys()].map(id => { const l = all.get(id); return Object.assign({ seller, want: (l.have || 0) + l.qty }, l); })).catch(() => null);
      halted = halted || stopped;
      doubt.forEach((x, id) => {
        const l = all.get(id), mine = l.have || 0;
        if (!have) { out.set(id, x.asked ? { kind: 'unsure' } : x); return; }
        const has = Math.min(have.get(id) || 0, mine + l.qty); // more than that was put there by someone else, not from here
        out.set(id, Object.assign({}, x, { has, kind: has >= mine + l.qty ? 'added' : has > mine ? 'part' : x.kind }));
      });
    }
    return out;
  }

  return { EN, HERE, CONDS, LANGS, NON_EU, off, keyOf, sameCard, resolve, wantsRows, newList, addLines, planChanges, applyChanges, copyList, renameList, deleteList, plainName, begin, stop, seconds, sleep, page: getDoc, pagesOf, list, dropFrame, noteText, shop, shopPage, offerOf, cartList, showTotal, shopUrl, lists, wantsList, addPackage, inCart, cartTotal, cartCount, codeOf,
    left: () => Math.max(0, HOURLY - recent()), freeAgain, history: { get: () => (recent(), opened), set: a => { opened = Array.isArray(a) ? a.slice() : []; } },
    get dest() { return dest; }, get pages() { return run; },
    _test: { PACE, cartCount, cartRows, listRows, shopRows, wantsTiles, wantsCards, listUrl, set(o) { Object.assign(PACE, o); tokens = PACE.burst; } } };
})();
/* Optimizer v2 search: finds the cheapest cart while opening few Cardmarket pages.

   v2 read every offer of every card (200 to 700 pages) and solved once at the end. Almost all of that was
   wasted: pricey cards are always bought near the top of their list, and cheap commons are bought from whoever
   already sends a package. So this search works the other way round:
   1. one page per card: the 50 cheapest offers from countries where one letter carries many cards, but without Spain,
      whose many offers would hide the small countries (a seller in Croatia or Luxembourg with half the deck is worth more
      than ten cents less per card). For pricey cards also the countries with cheap post for a few cards. Enough for a
      first cart;
   2. open the shops in that cart with the wants list filter: one page shows every deck card they have;
   3. solve again, then spend each next page where it can save the most: another shop, or one card in just those
      countries that could still win with it. The solver's marginal prices say what one more copy is worth right now.
   The best cart so far is always ready, so it can be stopped at any time.
   On fully read markets (40 decks) the cart is about 1.5 % over the proven best one after 30 pages, 1 % after 40 and
   0.2 % after 60. Before the countries were asked apart it took 45 to 50 pages for the first 1.5 %.

   Pure logic, no page access: src/collect.js does the reading, test/search_sim.js replays real markets. */
const CMS = (() => {
  const PER_LIST = 50; // offers Cardmarket shows per step
  const setOf = card => (card.code || '').split('-')[0];

  /* Sellers' countries in two groups. bundle: a cheap letter for 10 cards or more to where the buyer lives.
     quick: cheap for up to 4 cards only. Each list Cardmarket shows is one group,
     so the many German offers do not crowd out the rest. */
  function countryGroups(tiers, names) {
    const g = { bundle: [], quick: [] };
    for (const n of names) {
      const t = CMO.shipFor(tiers[n].all, 10, 10);
      g[t && t.price <= 4.5 ? 'bundle' : 'quick'].push(n);
    }
    return g;
  }

  // chance that a seller who has one deck card also has another one (measured on real markets)
  function chance(seller, same) {
    if (seller.pro) return CMO.salesNum(seller.sales) >= 1500 ? (same ? 0.58 : 0.4) : (same ? 0.4 : 0.22);
    return same ? 0.24 : 0.11;
  }
  // what they would ask for it, seen from the price where the card's list was cut
  const guess = cut => Math.max(cut * (cut < 0.5 ? 2.2 : 1.25), cut + 0.05);

  const relax = lp => lp.replace(/\nGeneral\n[\s\S]*?(?=\nBinary|\nEnd)/, '').replace(/\nBinary\n[\s\S]*?(?=\nEnd)/, '');

  /* cards: [{ key, name, code, need, list }]  list = the wants list the card is on
     tiers: { country: { all, tracked } }      names: seller countries to consider
     store: { offers, sellers, lists, shops } Maps, reused between searches
     io: { list(card, countries, at) -> { rows, more }, shop(seller, list, page) -> { rows, more } }
     solver: { solve(lp, options) }            rules: options for CMO.prepare
     on(event): called with { type: 'step' | 'cart', ... } */
  function create(o) {
    const { cards, tiers, io, solver, store } = o;
    const rules = Object.assign({ excludeCustoms: true, excludeSellers: [], minSales: 0 }, o.rules);
    const on = o.on || (() => {});
    const needs = cards.map(c => c.need);
    const at = new Map(cards.map((c, i) => [c.key, i]));
    const groups = countryGroups(tiers, o.names);
    const banned = new Set(rules.excludeSellers), tracked = new Set(rules.tracked || []); // tracked: the buyer's own marks
    const S = { best: null, model: null, trail: [], pages: 0, lastGain: 0, stopped: false, solves: 0, reason: '' };

    // a list is only the same list with the same card, filters and countries (other rules or another address change them)
    const hash = names => names.join().split('').reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7).toString(36);
    const listKey = (c, names) => `${c.key}|${c.filter || ''}|${hash(names.slice().sort())}`;
    // by card and country: every offer that was not seen yet costs at least this much (Infinity = all of them were seen)
    const cuts = new Map(), cutKey = (c, name) => `${c.key}|${c.filter || ''}|${name}`, low = new Map(); // low: the cheapest offer of a card, for countries nobody asked yet
    const learn = (c, L) => (L.names || []).forEach(n => cuts.set(cutKey(c, n), Math.max(cuts.get(cutKey(c, n)) || 0, L.cut)));
    const cutFor = (c, country) => { const x = cuts.get(cutKey(c, country)); return x !== undefined ? x : low.get(c.key) || 0.02; };
    const lowest = () => { for (const x of store.offers.values()) if (at.has(x.key) && !(low.get(x.key) <= x.price)) low.set(x.key, x.price); };
    const shopKey = (seller, list) => `${seller}|${list}`;
    const ok = x => !x.cannotBuy && !(x.customs && rules.excludeCustoms) && tiers[x.country] && !banned.has(x.seller) && CMO.salesNum(x.sales) >= rules.minSales;
    const allowed = x => at.has(x.key) && ok(x) && !x.no && !(x.lot > needs[at.get(x.key)]) && (!o.accept || o.accept(x, cards[at.get(x.key)]));
    const live = () => { const out = []; for (const x of store.offers.values()) if (allowed(x)) out.push(x); return out; };
    const tiersOf = x => (x.trackedOnly ? tiers[x.country].tracked : tiers[x.country].all);

    /* ---------- reading ---------- */
    function keepRow(row) {
      const old = store.offers.get(row.id);
      row.at = Date.now();
      if (tracked.has(row.seller)) row.trackedOnly = true;
      const mine = (rules.keep && rules.keep.get(row.id)) || 0; // copies in the buyer's cart are taken off what the site shows
      if (row.qty < mine) row.qty = mine;
      store.offers.set(row.id, old ? Object.assign(old, row) : row);
      const s = store.sellers.get(row.seller) || { name: row.seller };
      ['country', 'sales', 'pro'].forEach(k => { if (row[k] !== undefined && row[k] !== '') s[k] = row[k]; });
      ['trackedOnly', 'cannotBuy', 'customs'].forEach(k => { if (row[k]) s[k] = true; });
      store.sellers.set(row.seller, s);
    }
    async function readList(card, names, first) {
      const key = listKey(card, names), L = store.lists.get(key) || { read: 0, cut: 0, done: false, names };
      on({ type: 'step', what: 'list', card, names, deeper: !first });
      const res = await io.list(card, names, L.read);
      S.pages += res.cost || 1;
      res.rows.forEach(r => keepRow(Object.assign(r, { key: card.key })));
      // read, last: how far the page itself goes (rows left out, like French ones, still count)
      const read = res.read !== undefined ? res.read : L.read + res.rows.length;
      L.done = !res.more || read <= L.read; L.read = read; L.at = Date.now();
      L.cut = L.done ? Infinity : res.last !== undefined ? res.last : res.rows[res.rows.length - 1].price;
      store.lists.set(key, L); learn(card, L);
    }
    async function readShop(name, list) {
      const key = shopKey(name, list), H = store.shops.get(key) || { page: 0, cut: 0, done: false, ids: [] };
      const s = store.sellers.get(name) || { name };
      on({ type: 'step', what: 'shop', seller: s });
      const res = await io.shop(name, list, H.page + 1);
      S.pages += res.cost || 1;
      H.page++; H.at = Date.now(); H.done = !res.more;
      if (res.rows.length) H.cut = res.rows[res.rows.length - 1].price;
      if (H.done) H.cut = Infinity;
      for (const r of res.rows) {
        H.ids.push(r.id);
        keepRow(Object.assign({}, r, { seller: name, country: s.country, sales: s.sales, pro: s.pro, trackedOnly: !!s.trackedOnly, cannotBuy: !!s.cannotBuy, customs: !!s.customs }));
      }
      // the whole shop is known now: an offer seen in a list but not here has been sold or is in someone's cart
      // (offers in the buyer's own cart are hidden too, those stay)
      if (H.done) { const have = new Set(H.ids); for (const [id, x] of store.offers) if (x.seller === name && at.has(x.key) && cards[at.get(x.key)].list === list && !have.has(id) && !(rules.keep && rules.keep.has(id))) store.offers.delete(id); }
      store.shops.set(key, H);
    }

    /* ---------- solving ---------- */
    /* Up to about 20 different cards every cart is exact (0.2 s). With more the proof takes 5 to 15 s, so in between only
       sellers that can pay off at marginal prices compete, to half a percent (1 to 2 s with 50 cards); the last cart of
       a search is worked out in full again ({ exact: true }). */
    S.heavy = cards.length > 20;
    async function solve(opt = {}) {
      const model = CMO.prepare({ cards, offers: live(), tiers, opts: Object.assign({ capExtra: 0 }, rules) }), quick = S.heavy && !opt.exact;
      if (quick) model.lam = await marginals(model);
      const t0 = Date.now(), worth = S.best && isFinite(S.best.total) ? S.best.total : 100;
      const r = await CMO.solveMILP(solver, quick ? likely(model, model.lam) : model, needs, Object.assign({ timeLimit: 10 }, quick ? { gap: worth * 0.005 } : {}, opt));
      if (!quick && Date.now() - t0 > 1500) S.heavy = true;
      S.solves++;
      return { model, r, quick };
    }
    // the model with only the sellers that come close to earning their postage (and those already in the cart)
    function likely(model, lam) {
      const inCart = new Set(S.best ? S.best.shipments.map(p => p.seller) : []);
      return Object.assign({}, model, { sellers: model.sellers.filter(s => {
        if (s.kept || inCart.has(s.name)) return true;
        const units = [];
        for (const x of s.offers) { const g = lam[x.c] - x.price; if (g > 0) for (let q = 0; q < Math.min(x.qty, needs[x.c]); q++) units.push([g, x.price]); }
        return pack(units, s.tiersFull) > -1;
      }) });
    }
    // marginal price of each card: what one more copy costs in the best mix, shipping share included
    async function marginals(model) {
      const sol = await solver.solve(relax(CMO.buildLP(model, needs, {}).lp), { output_flag: false });
      const lam = needs.map(() => 0);
      for (const r of Object.values(sol.Rows || {})) { const m = /^d(\d+)$/.exec(r.Name); if (m) lam[+m[1]] = Math.abs(r.Dual); }
      return lam;
    }
    const missing = r => (isFinite(r.total) ? r.missing.reduce((a, m) => a + m.missing, 0) : Infinity);
    // can this cart still be bought as it is?
    const stands = r => r.shipments.every(p => p.items.every(it => it.lines.every(l => { const x = store.offers.get(l.ref.id); return x && allowed(x) && x.qty >= l.qty && x.price <= l.price + 0.004 && !!x.trackedOnly === !!p.trackedOnly; })));
    function report(model, r) {
      const b = S.best;
      // a cart that can still be bought is never given up for a worse one
      if (b && (missing(b) < missing(r) || (missing(b) === missing(r) && b.total < r.total - 0.004)) && stands(b)) r = b;
      const better = !b || missing(r) < missing(b) || (missing(r) === missing(b) && r.total < b.total - 0.004);
      if (better) S.lastGain = S.pages;
      S.best = r; S.model = model;
      S.trail.push({ pages: S.pages, total: r.total, missing: missing(r) });
      on({ type: 'cart', cart: r, model, better, pages: S.pages });
    }

    /* ---------- where to look next ---------- */
    // the best a package can save at marginal prices: units = [[gain per copy, price]]
    function pack(units, list) {
      units.sort((a, b) => b[0] - a[0]);
      let best = -99;
      for (const t of list) {
        let n = 0, v = 0, g = 0;
        for (const [gain, p] of units) { if (n >= t.maxCards) break; if (v + p > t.maxValue) continue; n++; v += p; g += gain; }
        best = Math.max(best, g - t.price - (t.bias || 0));
      }
      return best;
    }
    function candidates(lam) {
      const out = [], by = new Map();
      for (const x of store.offers.values()) if (allowed(x)) { if (!by.has(x.seller)) by.set(x.seller, []); by.get(x.seller).push(x); }
      for (const [name, offers] of by) {
        const have = new Set(offers.map(x => x.key)), sets = new Set(offers.map(x => setOf(cards[at.get(x.key)]))), seller = offers[0];
        const seen = [];
        for (const x of offers) { const i = at.get(x.key), g = lam[i] - x.price; if (g > 0) for (let q = 0; q < Math.min(x.qty, needs[i]); q++) seen.push([g, x.price]); }
        for (const list of new Set(cards.map(c => c.list))) {
          const H = store.shops.get(shopKey(name, list));
          if (H && H.done) continue;
          const units = seen.slice();
          cards.forEach((c, i) => {
            if (c.list !== list || have.has(c.key)) return;
            const cut = Math.max(cutFor(c, seller.country), H ? H.cut : 0);
            if (cut === Infinity) return;
            const p = guess(cut), g = (lam[i] - p) * chance(seller, sets.has(setOf(c)));
            if (g > 0) for (let q = 0; q < Math.min(needs[i], 3); q++) units.push([g, p]);
          });
          out.push({ kind: 'shop', name, list, score: pack(units, tiersOf(seller)) });
        }
      }
      // unseen sellers: a country can still win when one there with every card at the cut prices would help. Each of these
      // pages asks for one card, in the countries where it could save most, together a tenth of all offers at most, so the
      // 50 answers reach far up in price
      const could = o.names.map(country => {
        const cut = cards.map(c => cutFor(c, country)), units = [];
        cut.forEach((p, i) => { const g = lam[i] - p; if (p !== Infinity && g > 0) for (let q = 0; q < needs[i]; q++) units.push([g, p]); });
        return { country, cut, worth: pack(units, tiers[country].all) };
      }).filter(x => x.worth > 0);
      cards.forEach((card, i) => {
        const l = could.map(x => ({ n: x.country, g: Math.min((lam[i] - x.cut[i]) * needs[i], x.worth) })).filter(x => x.g > 0.004).sort((a, b) => b.g - a.g); if (!l.length) return;
        const names = CMO.together(l.map(x => x.n), 0.1), L = store.lists.get(listKey(card, names));
        if (!L || !L.done) out.push({ kind: 'list', card, names, score: l[0].g * 0.8 - 0.3 });
      });
      return out.sort((a, b) => b.score - a.score);
    }

    /* ---------- the search ---------- */
    const cheap = card => {
      const p = [...store.offers.values()].filter(x => x.key === card.key && allowed(x)).map(x => x.price).sort((a, b) => a - b);
      return p.length >= 10 && p[9] < 0.3;
    };
    const over = limit => S.stopped || S.pages >= limit;

    /* limit: pages to open at most. patience: pages without a better cart before it settles. */
    async function run({ limit = 60, patience = 22 } = {}) {
      const small = groups.bundle.filter(n => CMO.share(n) <= 0.1), first = small.length ? small : groups.bundle.length ? groups.bundle : groups.quick, second = first === groups.quick ? [] : groups.quick;
      S.reason = '';
      for (const c of cards) for (const L of store.lists.values()) if (L.names && store.lists.get(listKey(c, L.names)) === L) learn(c, L); // read by an earlier search
      for (const c of cards) { if (over(limit)) break; if (!store.lists.has(listKey(c, first))) await readList(c, first, true); }
      lowest();
      if (!over(limit) && second.length) {
        const pricey = cards.filter(c => !cheap(c) && !store.lists.has(listKey(c, second)));
        if (pricey.length) { const f = await solve(); report(f.model, f.r); }
        for (const c of pricey) { if (over(limit)) break; await readList(c, second, true); }
        lowest();
      }
      for (;;) {
        const { model, r } = await solve();
        report(model, r);
        if (S.stopped) { S.reason = 'stopped'; break; }
        if (S.pages >= limit) { S.reason = 'limit'; break; }
        // shops already in the cart first, the most promising ones: their package is paid for, so anything else they have
        // rides along free
        lowest();
        const next = candidates(model.lam || await marginals(model)), paid = new Set(S.best.shipments.map(p => p.seller)), open = next.filter(c => c.kind === 'shop' && paid.has(c.name) && !store.shops.has(shopKey(c.name, c.list)));
        if (open.length) { for (const c of open.slice(0, S.heavy ? 2 : 3)) { if (over(limit)) break; await readShop(c.name, c.list); } continue; }
        if (!next.length || next[0].score < -1.6 || (S.pages - S.lastGain >= patience && next[0].score < 0.4)) { S.reason = 'settled'; break; }
        for (const c of next.slice(0, 2)) { if (over(limit)) break; if (c.kind === 'shop') await readShop(c.name, c.list); else await readList(c.card, c.names); }
      }
      if (S.heavy) { on({ type: 'step', what: 'last' }); const f = await solve({ exact: true }); report(f.model, f.r); }
      return S;
    }
    return { run, solve, likely, state: S, groups, stop() { S.stopped = true; }, candidates, marginals };
  }
  const newStore = () => ({ offers: new Map(), sellers: new Map(), lists: new Map(), shops: new Map() });
  return { create, newStore, countryGroups, PER_LIST };
})();
CM.css(":root{--cm-text:#e8e6e0;--cm-dim:#9aa2af;--cm-line:#303744;--cm-panel:#191d25;--cm-panel2:#232935;--cm-panel3:#2e3645;--cm-acc:#8fb5ff;--cm-accbg:#24406f;--cm-cream:#f0e8d6;--cm-ink:#20232a;--cm-red:#e0635b;--cm-good:#5fbf80;--cm-gold:#e0ab45;--cm-pa:#7fb0ff;--cm-pb:#ff9f86;--cm-pc:#8fd694;--cm-pd:#d9a2f0;--cm-num:Bahnschrift,\"DIN Alternate\",\"Roboto Condensed\",\"Segoe UI\",sans-serif}\n[data-bs-theme=light]{--cm-text:#22262e;--cm-dim:#5c6470;--cm-line:#d3d8e0;--cm-panel:#f7f8fa;--cm-panel2:#eceff4;--cm-panel3:#dfe4ec;--cm-acc:#1f57c3;--cm-accbg:#cfe0ff;--cm-red:#b3372f;--cm-good:#1f7a43;--cm-gold:#94600a;--cm-pa:#1f5fc4;--cm-pb:#b84a2c;--cm-pc:#1f7a43;--cm-pd:#8437a8}\n.cm-gone.cm-gone.cm-gone,.cms-ship,.cms-bar,.cnf-note{display:none!important}\n#cm-old{position:fixed;right:20px;bottom:20px;z-index:1090;display:flex;gap:16px;align-items:center;max-width:470px;padding:14px 18px;border-radius:5px;background:var(--cm-cream);color:var(--cm-ink);box-shadow:0 12px 34px #0009;font-size:14px;line-height:1.4}\n#cm-old p{margin:0}#cm-old b{color:inherit}#cm-old button{padding:6px 16px;border:0;border-radius:3px;background:var(--cm-ink);color:var(--cm-cream);cursor:pointer}\nmain.cm-taken.cm-taken>*:not(.cm-root){display:none!important}\nhtml.cm-own .parallax-mirror,html.cm-own .parallax-container{display:none!important}\n.cm-flag{width:18px;height:12px;border-radius:1.5px;box-shadow:0 0 0 1px #0005;vertical-align:-1px;flex:none}\n.cm-pic{background:var(--cm-panel3);color:transparent;font-size:0}\n.cm-nopic{background:repeating-linear-gradient(135deg,var(--cm-panel2) 0 6px,var(--cm-panel3) 6px 12px)}\n.cm-link{background:none;border:0;padding:0;color:var(--cm-acc);text-decoration:underline;text-underline-offset:2px;cursor:pointer;font:inherit}\n.cm-switch{display:inline-flex;align-items:center;gap:8px;background:none;border:0;padding:3px 0;color:var(--cm-dim);font:inherit;font-size:13px;cursor:pointer;min-width:92px}\n.cm-switch i{position:relative;width:34px;height:18px;border-radius:9px;background:var(--cm-panel3);box-shadow:inset 0 0 0 1px var(--cm-line);flex:none;transition:background .15s}\n.cm-switch i:after{content:\"\";position:absolute;left:3px;top:3px;width:12px;height:12px;border-radius:50%;background:var(--cm-dim);transition:transform .15s}\n.cm-switch[aria-checked=true]{color:var(--cm-text)}\n.cm-switch[aria-checked=true] i{background:var(--cm-good)}\n.cm-switch[aria-checked=true] i:after{transform:translateX(16px);background:#fff}\n#cm-quick{display:inline-block;position:relative;vertical-align:middle;text-align:left;text-transform:none}\n#cm-quick .cm-qbtn{display:inline-flex;align-items:center;gap:5px;height:32px;padding:0 10px;border:1px solid #ffffff26;border-radius:4px;background:#ffffff0d;color:inherit;font-size:12px;cursor:pointer}\n#cm-lock{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 11px;border:1px solid #ffffff26;border-radius:4px;background:#ffffff0d;color:inherit;font-size:12px;text-transform:none;white-space:nowrap;vertical-align:middle;cursor:pointer}#cm-lock:hover{background:#ffffff1f}#cm-lock b{font-weight:500}#cm-lock:focus-visible{outline:2px solid var(--cm-acc);outline-offset:2px}\n#cm-quick .cm-qbtn:hover,#cm-quick .cm-qbtn[aria-expanded=true]{background:#ffffff1f}\n#cm-quick .cm-qbtn b{font-weight:500;margin-left:2px}\n#cm-quick .cm-qbtn.none .cut{display:none}\n#cm-quick .cm-flag.off{opacity:.62}\n.cm-qmenu{position:absolute;right:0;top:calc(100% + 8px);width:310px;max-height:calc(100vh - 90px);overflow:auto;padding:16px 18px;background:var(--cm-panel);color:var(--cm-text);border:1px solid var(--cm-line);border-radius:6px;box-shadow:0 12px 34px #0008;z-index:1080;font-size:14px;line-height:1.4}\n.cm-qmenu[hidden]{display:none}\n.cm-qmenu h3{margin:0;font-size:16px;color:inherit}\n.cm-qmenu p{margin:4px 0 10px;color:var(--cm-dim);font-size:12.5px}\n.cm-qmenu ul{list-style:none;margin:0 0 8px;padding:0}\n.cm-qmenu li{display:flex;align-items:center;gap:10px;padding:5px 0;border-top:1px solid var(--cm-line)}\n.cm-qmenu li b{flex:1;font-weight:500}\n.cm-qmenu .cm-all{display:block;margin-top:12px;padding-top:12px;border-top:1px solid var(--cm-line);color:var(--cm-acc)}\n#cm-bar{display:flex;flex-wrap:wrap;gap:8px 24px;justify-content:space-between;padding:0 0 8px;color:var(--cm-dim);font-size:13px}\n.cm-load,.cm-wish{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}\n.cm-load button{height:28px;padding:0 12px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2);color:var(--cm-text);font-size:13px;font-weight:600;cursor:pointer}.cm-load button:hover:not(:disabled){border-color:var(--cm-dim)}.cm-load button:disabled{opacity:.5;cursor:default}\n.cm-spin{display:inline-block;flex:none;width:11px;height:11px;margin-right:7px;border:2px solid var(--cm-line);border-top-color:var(--cm-gold);border-radius:50%;vertical-align:-1px;animation:cm-turn .8s linear infinite}@keyframes cm-turn{to{transform:rotate(1turn)}}\n#cm-bar select,#cm-bar summary{height:28px;padding:0 26px 0 9px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2);color:var(--cm-text);font-size:13px;line-height:26px}\n#cm-bar select{padding-right:6px}\n#cm-bar .cm-by{margin-left:14px}\n.cm-drop{position:relative;display:inline-block}\n.cm-drop summary{list-style:none;cursor:pointer;position:relative}\n.cm-drop summary::-webkit-details-marker{display:none}\n.cm-drop summary:after{content:\"\";position:absolute;right:10px;top:9px;width:6px;height:6px;border:solid currentColor;border-width:0 1.500px 1.500px 0;transform:rotate(45deg)}\n.cm-drop>div{position:absolute;right:0;top:32px;z-index:40;width:220px;padding:8px 12px 12px;background:var(--cm-panel);border:1px solid var(--cm-line);border-radius:5px;box-shadow:0 10px 28px #0007;color:var(--cm-text)}\n.cm-drop label{display:flex;align-items:center;gap:8px;margin:0;padding:5px 0;cursor:pointer}\n.cm-drop input{width:16px;height:16px;margin:0;accent-color:#3f78d6}\n.cm-drop>div select{width:100%;margin-top:6px;padding:0 6px!important}\n.cm-sort{display:inline-flex}\n.cm-sort button{height:28px;padding:0 10px;border:1px solid var(--cm-line);margin-left:-1px;background:var(--cm-panel2);color:var(--cm-text);font-size:12.5px;cursor:pointer}\n.cm-sort button:first-child{border-radius:3px 0 0 3px;margin-left:0}.cm-sort button:last-child{border-radius:0 3px 3px 0}\n.cm-sort button i{font-style:normal;font-weight:700}\n.cm-sort button[aria-pressed=true]{background:var(--cm-text);border-color:var(--cm-text);color:var(--cm-ink);font-weight:600}\n[data-bs-theme=light] .cm-sort button[aria-pressed=true]{color:#fff}\n.cm-ta{--cm-t:var(--cm-pa)}.cm-tb{--cm-t:var(--cm-pb)}.cm-tc{--cm-t:var(--cm-pc)}.cm-td{--cm-t:var(--cm-pd)}\n.cm-sort button[class^=cm-t]:not([aria-pressed=true]) i{color:var(--cm-t)}\n.cm-sort button[class^=cm-t][aria-pressed=true]{background:var(--cm-t);border-color:var(--cm-t);color:#14161b}\n.cm-post{display:flex;flex-direction:column;align-items:flex-end;line-height:1.3;font-size:12px;color:var(--cm-dim);font-variant-numeric:tabular-nums}\n.cm-line{display:flex;align-items:baseline;gap:4px;white-space:nowrap;cursor:default}\n.cm-line i{font-style:normal;font-size:10px;font-weight:700;letter-spacing:.02em}\n.cm-line small{font-size:10.5px;opacity:.75}\n.cm-line small.full{color:var(--cm-gold);opacity:1}\n.cm-line[class*=cm-t]{color:var(--cm-t,var(--cm-dim))}\n.cm-line.no span{text-decoration:line-through;opacity:.6}\n.cm-says .product-comments .fst-italic{color:var(--cm-gold)!important;opacity:1}\n.cm-few .col-offer .item-count,.cm-few .mobile-offer-container .item-count{color:var(--cm-gold)!important;font-weight:700}\n.article-row.cm-nopost>*{opacity:.42}\n.article-row.cm-nopost:hover>*{opacity:.85}\n.cm-ver{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 7px 0 3px;margin-right:6px;border-radius:3px;background:color-mix(in srgb,var(--cm-v) 24%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--cm-v) 70%,transparent);color:var(--cm-text);font-size:12px;line-height:1;white-space:nowrap;vertical-align:middle}\n.cm-ver b{font-weight:600}.cm-ver small{font-size:10.5px;opacity:.75}\n.cm-ver img{width:14px;height:20px;object-fit:cover;border-radius:1px}\n.cm-ver.flat{padding-left:7px;height:19px;margin:0 0 0 6px}\n.card-body>.cm-ver.flat{align-self:center;height:22px;margin:8px 0 0}\n.article-row.cm-has>.col-icon{box-shadow:inset 3px 0 0 var(--cm-v)!important}\n.article-row.cm-gold.cm-gold>*{background-color:color-mix(in srgb,var(--cm-gold) 20%,var(--cm-panel))!important;box-shadow:none!important;transition:background-color .25s}\n.article-row.cm-gold.cm-gold>.col-icon,.article-row.cm-gold.cm-gold:not(:has(>.col-icon))>.col-sellerProductInfo{box-shadow:inset 5px 0 0 var(--cm-gold)!important}\n.article-row.cm-flash.cm-flash>*{background-color:color-mix(in srgb,var(--cm-gold) 48%,var(--cm-panel))!important}\n.cm-gold .col-offer{position:relative}\n.cm-take{position:absolute;top:50%;right:calc(100% + 38px);transform:translateY(-50%);padding:3px 11px;border-radius:3px;background:var(--cm-gold);color:#17181c;font-size:13px;font-weight:700;line-height:1.35;white-space:nowrap}\n.cm-gold select[name^=\"amount[\"]{border-color:var(--cm-gold)!important}\n[data-bs-theme=light] .cm-take,[data-bs-theme=light] #cm-best .cm-bbgo:not(.wait){color:#fff}\n#cm-best{margin:0 0 10px;padding:12px 16px;border:1px solid color-mix(in srgb,var(--cm-gold) 55%,transparent);border-left:5px solid var(--cm-gold);border-radius:4px;background:color-mix(in srgb,var(--cm-gold) 8%,var(--cm-panel));color:var(--cm-text);font-size:14px;line-height:1.4}\n#cm-best p{margin:0}#cm-best>div:first-child{display:flex;flex-wrap:wrap;gap:10px 24px;align-items:center;justify-content:space-between}\n#cm-best strong{margin:0 6px;font-family:var(--cm-num);font-size:27px;font-weight:600;line-height:1;color:var(--cm-gold)}#cm-best span{color:var(--cm-dim)}\n#cm-best button{font:inherit;color:inherit;cursor:pointer}\n#cm-best .cm-bbgo{display:flex;flex-direction:column;align-items:flex-start;padding:6px 16px;border:0;border-radius:4px;background:var(--cm-gold);color:#17181c;line-height:1.25;text-align:left;text-decoration:none}\n#cm-best .cm-bbgo small{font-size:12px;opacity:.8}#cm-best .cm-bbgo:hover{filter:brightness(1.08)}#cm-best .cm-bbgo.wait{background:var(--cm-panel3);color:var(--cm-text);filter:none}\n.cm-bbs{display:flex;flex-wrap:wrap;gap:7px;margin-top:10px}\n#cm-best .cm-bbs button[data-row]{padding:4px 11px;border:1px solid color-mix(in srgb,var(--cm-gold) 55%,transparent);border-radius:3px;background:transparent}#cm-best .cm-bbs button[data-row]:hover{background:color-mix(in srgb,var(--cm-gold) 18%,transparent)}\n.cm-bbs i{margin-left:5px;font-family:var(--cm-num);font-style:normal;font-weight:600}.cm-bbs em{font-style:normal;font-size:12px;color:var(--cm-dim)}\n.cm-bbf{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin-top:10px;font-size:13px}.cm-bbf:empty{display:none}\n#cm-best .cm-bbp{padding:3px 10px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2)}#cm-best .cm-bbp[aria-pressed=true]{border-color:var(--cm-gold);box-shadow:inset 0 0 0 1px var(--cm-gold)}#cm-best .cm-bbp small{color:var(--cm-dim)}#cm-best .cm-bbp[class*=cm-t] b{color:var(--cm-t)}\n.cm-bba{display:flex;flex-wrap:wrap;gap:8px;align-items:stretch}\n#cm-best .cm-bbq{display:flex;flex-direction:column;justify-content:center;align-items:flex-start;padding:6px 15px;border:1px solid var(--cm-gold);border-radius:4px;background:transparent;color:var(--cm-text);line-height:1.25;text-align:left;text-decoration:none}#cm-best .cm-bbq small{display:block;font-size:12px;color:var(--cm-dim)}\n#cm-best button.cm-bbq:hover:not(:disabled),#cm-best a.cm-bbq:hover{background:color-mix(in srgb,var(--cm-gold) 18%,transparent)}#cm-best .cm-bbq:disabled{opacity:.55;cursor:default}\n#cm-best div.cm-bbq{flex-direction:row;align-items:center;justify-content:flex-start;gap:10px;border-color:var(--cm-line)}#cm-best .cm-bbq .cm-spin{width:15px;height:15px;margin:0}\n#cm-best .cm-bbq.sure{border-color:transparent;padding-left:4px}.cm-bbq.sure>i{font-style:normal;font-size:20px;line-height:1;color:var(--cm-good)}\n#cm-best .cm-bbq.wait button{align-self:center;padding:3px 12px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2)}#cm-best .cm-bbq.wait button:hover{border-color:var(--cm-dim)}\n.cm-bbs .cm-switch{margin-left:auto}\n#cm-best .cm-bbl{margin-top:9px;color:var(--cm-gold)}#cm-best .cm-bbx{margin-top:9px;padding:7px 11px;border-left:4px solid var(--cm-red);background:var(--cm-panel2)}\n#cm-strip{flex:0 0 100%;width:100%;margin:18px 0 4px;color:var(--cm-text)}\n#cm-strip>p{margin:0 0 8px;font-size:14px}#cm-strip>p span{color:var(--cm-dim)}\n.cm-tiles{display:flex;gap:10px;overflow-x:auto;padding-bottom:8px;scrollbar-width:thin}\n.cm-tile{display:flex;gap:10px;flex:0 0 212px;padding:8px;border:1px solid var(--cm-line);border-left:4px solid var(--cm-v);border-radius:4px;background:var(--cm-panel);font-size:13px;line-height:1.35}\n.cm-tile.here{background:var(--cm-panel3)}.cm-tile.only{outline:2px solid var(--cm-v)}\n.cm-tile img{width:74px;height:103px;object-fit:cover;border-radius:4px}\n.cm-tile>div{display:flex;flex-direction:column;align-items:flex-start;min-width:0}\n.cm-tile small,.cm-tile span{color:var(--cm-dim);font-size:12px}\n.cm-tile strong{font-family:var(--cm-num);font-size:19px;font-weight:600;margin-top:2px}\n.cm-tile em,.cm-vt em{font-style:normal;font-size:11.5px;font-weight:600;color:var(--cm-good)}\n.cm-tile button{margin-top:auto;padding:2px 8px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2);color:var(--cm-text);font-size:12px;cursor:pointer}\n#cm-note,#cm-note2{padding:9px 12px;color:var(--cm-dim);font-size:13px;text-align:center}\n#cm-note.big{flex:0 0 100%;padding:44px 16px;font-size:15px;color:var(--cm-text)}\n#cm-note button{display:inline-flex;flex-direction:column;margin-left:12px;padding:5px 14px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2);color:var(--cm-text);line-height:1.25;cursor:pointer;vertical-align:middle}\n#cm-note button small{color:var(--cm-dim);font-size:11px}\n#cm-steps{margin:0 0 14px;padding:11px 15px;border:1px solid var(--cm-line);border-radius:4px;background:var(--cm-panel);color:var(--cm-text);font-size:13.5px}\n#cm-steps h3{margin:0 0 3px;font-size:15px;color:inherit}#cm-steps p{margin:0}#cm-steps b{color:var(--cm-t)}\n.cm-room{margin:7px 0 0;font-size:12.5px;line-height:1.4;color:var(--cm-dim)}\n#cm-cart{margin:0 0 18px;padding:13px 17px;border:1px solid var(--cm-red);border-left-width:6px;border-radius:4px;background:color-mix(in srgb,var(--cm-red) 13%,transparent);color:var(--cm-text)}\n.cm-warn{display:inline-block;padding:1px 7px;border-radius:3px;background:var(--cm-red);color:#fff;font-size:11.5px;font-weight:700;white-space:nowrap}\n#cm-peek{position:fixed;z-index:2147483000;width:300px;pointer-events:none;border-radius:12px;overflow:hidden;background:var(--cm-panel);box-shadow:0 16px 44px #000a}\n#cm-peek[hidden]{display:none}\n#cm-peek img{display:block;width:300px;height:419px;object-fit:cover}\n#cm-peek p{display:flex;gap:7px;align-items:baseline;margin:0;padding:6px 12px;border-top:3px solid var(--cm-v);color:var(--cm-text);font-size:13px}\n#cm-peek span{margin-left:auto;font-family:var(--cm-num)}\n.cm-finding #AutoCompleteResult,.cm-finding header .autocomplete-results{display:none!important}\n#cm-find{position:fixed;z-index:1075;max-height:calc(100vh - 120px);overflow:auto;border:1px solid var(--cm-line);border-radius:6px;background:var(--cm-panel);color:var(--cm-text);box-shadow:0 18px 50px #000a;font-size:13.5px}\n#cm-find[hidden]{display:none}\n.cm-fr{display:grid;grid-template-columns:minmax(230px,31%) 1fr;gap:12px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--cm-line)}\n.cm-fr:hover,.cm-fr:focus-within{background:var(--cm-panel2)}\n.cm-fn{display:flex;gap:11px;align-items:center;min-width:0;color:var(--cm-text)!important;text-decoration:none!important}\n.cm-fn img{width:43px;height:60px;object-fit:cover;border-radius:3px;flex:none}\n.cm-fn span{min-width:0}.cm-fn i{font-style:normal;color:var(--cm-dim);white-space:nowrap}.cm-fn small{display:block;color:var(--cm-dim)}\n.cm-fv{display:flex;flex-wrap:wrap;gap:5px}\n.cm-fv a{display:grid;grid-template-columns:auto auto;column-gap:7px;align-items:baseline;padding:3px 9px 4px;border:1px solid var(--cm-line);border-left:3px solid var(--cm-v);border-radius:3px;background:var(--cm-panel);color:var(--cm-text)!important;text-decoration:none!important;line-height:1.25}\n.cm-fv a:hover{border-color:var(--cm-v)}\n.cm-fv a b{font-weight:500;color:color-mix(in srgb,var(--cm-v) 65%,var(--cm-text))}.cm-fv a small{color:var(--cm-dim);font-size:11px;text-align:right}\n.cm-fv a strong{grid-column:1/-1;font-family:var(--cm-num);font-size:15.5px;font-weight:600}\n.cm-fv a.near strong{color:var(--cm-good)}\n.cm-fv a.more{border-left-width:1px;align-content:center;color:var(--cm-dim)!important}\n.cm-ff{margin:0;padding:9px 14px;color:var(--cm-dim);font-size:12.5px}\n.cm-wait{padding:26px 14px;text-align:center}\n.cm-root{color:var(--cm-text)}\n#cm-settings,#cm-lists,#cm-editor{--w:1320px;width:min(var(--w),calc(100vw - 48px));margin-left:calc(50% - min(var(--w)/2,50vw - 24px));padding:20px 0 70px;font-size:14px;line-height:1.45;box-sizing:border-box}\n#cm-editor{--w:1560px;padding-top:12px}\nhtml.cm-wide #cm-editor{--w:2280px}html.cm-wide #cm-lists{--w:1840px}\n.cm-ui *,#cm-settings *{box-sizing:border-box}\n.cm-ui h1,.cm-ui h2,.cm-ui h3,.cm-ui p,#cm-settings h1,#cm-settings h2,#cm-settings p{margin:0;color:inherit;text-transform:none}\n.cm-ui b,.cm-ui strong,.cm-ui small,.cm-ui span,#cm-settings b,#cm-settings span{color:inherit}\n.cm-ui a{color:var(--cm-acc);text-decoration:none}.cm-ui a:hover{text-decoration:underline}\n.cm-ui button,.cm-ui input,.cm-ui select,.cm-ui textarea,#cm-settings button,#cm-settings select{font:inherit;color:inherit}\n.cm-ui button:not(:disabled),#cm-settings button:not(:disabled){cursor:pointer}\n.cm-ui button:disabled{opacity:.45}\n.cm-ui :focus-visible,#cm-settings :focus-visible,#cm-quick :focus-visible,#cm-bar :focus-visible,#cm-best :focus-visible,#cm-shop :focus-visible{outline:2px solid var(--cm-acc);outline-offset:2px}\n.cm-ui [hidden],#cm-settings [hidden]{display:none!important}\n.cm-dim{color:var(--cm-dim)!important}.cm-n{font-family:var(--cm-num);font-variant-numeric:tabular-nums;font-weight:600}\n.cm-i{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.700;stroke-linecap:round;stroke-linejoin:round;flex:none}\n.cm-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.cm-row.end{justify-content:flex-end;margin-top:18px}\n.cm-top{display:flex;justify-content:space-between;align-items:flex-end;gap:20px;flex-wrap:wrap;margin-bottom:20px}\n.cm-top h1{font-family:var(--cm-num);font-size:34px;font-weight:600;line-height:1.05}.cm-top p{color:var(--cm-dim);margin-top:4px}\n.cm-btn{display:inline-flex;flex-direction:column;justify-content:center;align-items:flex-start;min-height:36px;padding:6px 14px;border:1px solid var(--cm-line);border-radius:4px;background:var(--cm-panel2);line-height:1.25;text-align:left}\n.cm-btn:has(svg){flex-direction:row;align-items:center;gap:6px}\n.cm-btn b{font-weight:600}.cm-btn small{font-size:12px;opacity:.8}\n.cm-btn:hover:not(:disabled){border-color:var(--cm-dim);text-decoration:none!important}\n.cm-ui .cm-btn.cream{background:var(--cm-cream);border-color:var(--cm-cream);color:var(--cm-ink)}\n.cm-ui .cm-btn.cream:hover:not(:disabled){background:#fff}\n.cm-ui .cm-btn.blue{background:var(--cm-accbg);border-color:var(--cm-accbg);color:var(--cm-text)}\n.cm-ui .cm-btn.red{background:var(--cm-red);border-color:var(--cm-red);color:#fff}\n.cm-btn.small{min-height:30px;padding:4px 12px;font-size:13px}\n.cm-del{background:none;border:0;padding:4px 8px;color:var(--cm-red)!important}.cm-del:hover:not(:disabled){text-decoration:underline}\n.cm-round{display:inline-grid;place-items:center;width:30px;height:30px;padding:0;border:0;border-radius:50%;background:#10141cdd;color:#fff!important}\n.cm-round:hover:not(:disabled){background:#2c5fb0}\n.cm-msg{display:flex;gap:12px;align-items:baseline;margin:12px 0;padding:10px 15px;border-left:4px solid var(--cm-acc);background:var(--cm-panel2)}\n.cm-msg.bad{border-color:var(--cm-red)}.cm-msg .cm-link{margin-left:auto}\n.cm-work{margin:12px 0;padding:12px 15px;border-left:4px solid var(--cm-cream);background:var(--cm-panel2)}\n.cm-work span{color:var(--cm-dim);font-size:12.5px}\n.cm-prog{height:6px;margin:8px 0;border-radius:3px;background:var(--cm-panel3);overflow:hidden}.cm-prog i{display:block;height:100%;background:var(--cm-cream);transition:width .4s}\n.cm-foot{margin-top:22px!important;color:var(--cm-dim)!important;font-size:13px}\n#cm-back{margin:14px 0 0}\n.cm-decks{display:grid;grid-template-columns:repeat(auto-fill,minmax(370px,1fr));gap:14px}\n.cm-deck{position:relative;display:flex;border:1px solid var(--cm-line);border-radius:8px;background:var(--cm-panel);overflow:hidden;min-height:176px}\n.cm-deck:hover{border-color:var(--cm-dim)}\n.cm-art{flex:0 0 126px;background:var(--cm-panel3)}.cm-art img{display:block;width:126px;height:100%;min-height:176px;object-fit:cover;object-position:50% 0}\n.cm-deck>div{flex:1;display:flex;flex-direction:column;gap:1px;padding:13px 16px;min-width:0}\n.cm-deck h2{font-size:18px;font-weight:600;padding-right:34px;overflow-wrap:anywhere}.cm-ui .cm-deck h2 a{color:var(--cm-text)}\n.cm-deck .cm-row{margin-top:auto;padding-top:10px}\n.cm-deck>.cm-round{position:absolute;right:10px;top:10px;background:var(--cm-panel3);color:var(--cm-text)!important}\n.cm-dots{display:flex;gap:5px;height:12px}.cm-dots i,.cm-chip i{width:11px;height:11px;border-radius:50%;display:inline-block}\n.cm-edit{display:grid;grid-template-columns:minmax(420px,33%) minmax(0,1fr);gap:16px;align-items:start}\n.cm-find{position:sticky;top:104px;display:flex;flex-direction:column;height:calc(100vh - 124px);border:1px solid var(--cm-line);border-radius:8px;background:var(--cm-panel);overflow:hidden}\n.cm-q{display:flex;align-items:center;gap:9px;margin:14px 14px 10px;padding:0 13px;border:1px solid var(--cm-line);border-radius:20px;background:var(--cm-panel2)}\n.cm-q:focus-within{border-color:var(--cm-acc)}\n.cm-q input{flex:1;height:38px;border:0;background:none;outline:0!important;box-shadow:none!important;min-width:0}\n#cm-pills{display:flex;flex-wrap:wrap;gap:6px;padding:0 14px}\n.cm-pill{height:30px;padding:0 13px;border:1px solid var(--cm-line);border-radius:15px;background:transparent;font-size:13px}\n.cm-pill:hover:not(:disabled){border-color:var(--cm-dim)}\n.cm-pill.on{background:var(--cm-accbg);border-color:var(--cm-accbg)}.cm-pill[aria-expanded=true]{border-color:var(--cm-acc)}\n.cm-pill b{font-weight:700;margin-left:2px}\n#cm-choices{display:flex;flex-wrap:wrap;gap:6px;align-items:center;max-height:210px;overflow:auto;margin:10px 14px 0;padding:11px;border-radius:6px;background:var(--cm-panel2)}\n#cm-choices>span{width:100%;color:var(--cm-dim);font-size:12.5px}\n.cm-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--cm-line);border-radius:4px;background:var(--cm-panel);font-size:13px}\n.cm-chip small{opacity:.6}.cm-chip:hover{border-color:var(--cm-dim)}\n.cm-ui .cm-chip.on{background:var(--cm-acc);border-color:var(--cm-acc);color:#10141c}\n.cm-meta{display:flex;justify-content:space-between;align-items:center;margin:11px 14px 8px;color:var(--cm-dim);font-size:13px}\n.cm-meta label{margin:0;color:inherit}\n.cm-ui select{height:30px;padding:0 8px;border:1px solid var(--cm-line);border-radius:4px;background:var(--cm-panel2)}\n#cm-found{flex:1;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:10px;align-content:start;padding:4px 14px 14px;border-top:1px solid var(--cm-line);scrollbar-width:thin}\n#cm-found>.cm-wait{grid-column:1/-1}\n.cm-hit{position:relative}\n.cm-hit>button:first-child{display:block;width:100%;padding:0;border:0;background:none;border-radius:6px;overflow:hidden;position:relative}\n.cm-hit img{display:block;width:100%;aspect-ratio:251/351;object-fit:cover;border-radius:6px}\n.cm-hit>button:first-child i{position:absolute;inset:0;display:grid;place-items:center;font:600 46px/1 var(--cm-num);color:#fff;background:#0a0e1599;opacity:0;transition:opacity .1s}\n.cm-hit>button:first-child:hover i,.cm-hit>button:first-child:focus-visible i{opacity:1}\n.cm-hit.in img{outline:3px solid var(--cm-acc);outline-offset:-3px}\n.cm-tag{position:absolute;left:5px;bottom:5px;padding:1px 6px;border-radius:3px;background:#10141ce6;color:#fff!important;font:600 13px/1.5 var(--cm-num);pointer-events:none}\n.cm-x{position:absolute;right:5px;bottom:5px;min-width:32px;padding:3px 7px;border-radius:5px;background:#2c5fb0;color:#fff!important;font:600 14px/1.2 var(--cm-num);text-align:center;pointer-events:none}\n.cm-hit .cm-round{position:absolute;left:5px;top:5px;opacity:0}.cm-hit:hover .cm-round,.cm-hit .cm-round:focus-visible{opacity:1}\n#cm-list{border:1px solid var(--cm-line);border-radius:8px;background:var(--cm-panel);min-height:calc(100vh - 124px)}\n#cm-list.busy #cm-mine{opacity:.55;pointer-events:none}\n#cm-head{padding:13px 18px 14px;border-bottom:1px solid var(--cm-line)}\n.cm-bar1{display:flex;align-items:center;gap:14px;flex-wrap:wrap}\n.cm-pick{margin:0}.cm-bar1 select{height:38px;max-width:340px;font-size:18px;font-weight:600;padding:0 10px}\n.cm-worth{margin-left:auto!important;font-size:15px}.cm-worth b{font-size:26px}.cm-worth small{color:var(--cm-dim);font-size:12.5px}\n.cm-bar2{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:13px}.cm-gap{flex:1}\n#cm-stats{display:flex;flex-wrap:wrap;gap:12px 40px;padding:13px 18px;border-bottom:1px solid var(--cm-line);font-size:13px}\n#cm-stats h3{font-size:13px;font-weight:600;margin-bottom:5px}#cm-stats h3 span{color:var(--cm-dim);font-weight:400;margin-left:8px}#cm-stats p b{display:inline-block;min-width:24px;text-align:right;margin-right:4px}\n.cm-curve>div{display:flex;gap:7px;align-items:flex-end;height:78px}.cm-curve span{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;min-width:19px;height:100%;margin:0!important}\n.cm-curve i{width:17px;background:#5b93d8;border-radius:2px 2px 0 0}.cm-curve em{font-style:normal;color:var(--cm-dim);font-size:11.5px}.cm-curve small{font-family:var(--cm-num);font-size:12px}\n#cm-mine{display:grid;grid-template-columns:repeat(auto-fill,minmax(138px,1fr));gap:34px 20px;padding:36px 24px 30px 18px}\n.cm-card{position:relative;font-size:13px;line-height:1.35}\n.cm-card>h3{position:absolute;left:0;top:-24px;font-size:13px;font-weight:600;white-space:nowrap}.cm-card>h3 span{color:var(--cm-dim);font-weight:400}\n.cm-stack{position:relative;border-radius:8px;margin-bottom:12px}\n.cm-stack img{position:relative;z-index:1;display:block;width:100%;aspect-ratio:251/351;object-fit:cover;border-radius:7px}\n.cm-stack:before,.cm-stack:after{content:\"\";position:absolute;inset:0;border-radius:7px;border:1px solid var(--cm-dim);background:var(--cm-panel2);opacity:.75}\n.cm-stack:before{transform:translate(calc(3px*min(1,var(--n) - 1)),calc(3px*min(1,var(--n) - 1)));z-index:0}\n.cm-stack:after{transform:translate(calc(6px*min(1,max(0,var(--n) - 2))),calc(6px*min(1,max(0,var(--n) - 2))));z-index:-1}\n.cm-card{isolation:isolate}\n.cm-stack .cm-x{right:-5px;bottom:-5px;z-index:2;font-size:15px}\n.cm-hov{position:absolute;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;gap:10px;opacity:0;transition:opacity .1s;pointer-events:none}\n.cm-stack:hover .cm-hov,.cm-stack:focus-within .cm-hov{opacity:1;pointer-events:auto}\n.cm-hov button{width:42px;height:42px;border:0;border-radius:50%;background:#10141ce8;color:#fff!important;font:600 25px/1 var(--cm-num)}.cm-hov button:hover{background:#2c5fb0}\n.cm-stack .cm-round{position:absolute;left:6px;top:6px;z-index:3;opacity:0}.cm-stack:hover .cm-round,.cm-stack .cm-round:focus-visible{opacity:1}\n.cm-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cm-card>p{min-height:19px}.cm-cond{padding:0 5px;border:1px solid var(--cm-line);border-radius:3px}\n.cm-chg{position:absolute;right:-4px;top:-9px;z-index:4;padding:1px 8px;border-radius:3px;background:var(--cm-cream);color:var(--cm-ink);font-style:normal;font-size:11.5px;font-weight:700}\n.cm-near{margin-top:3px;padding:1px 8px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2);font-size:11.5px;color:var(--cm-good)!important}\n.cm-card.gone .cm-stack img{opacity:.28;filter:grayscale(1)}.cm-card.gone{--n:1}.cm-card.gone p{color:var(--cm-dim)}.cm-card.gone .cm-near{color:var(--cm-text)!important}\n.cm-none{grid-column:1/-1;display:flex;flex-direction:column;align-items:center;gap:5px;padding:90px 20px;color:var(--cm-dim)}.cm-none b{color:var(--cm-text)}\n.cm-dialog{width:min(560px,calc(100vw - 32px));max-height:calc(100vh - 48px);margin:auto;padding:22px 24px;border:1px solid var(--cm-line);border-radius:8px;background:var(--cm-panel);color:var(--cm-text);font-size:14px;line-height:1.45;overflow:auto}\n.cm-dialog.wide{width:min(1060px,calc(100vw - 32px))}.cm-dialog::backdrop{background:#000a}\n.cm-dialog h2{font-size:21px;font-weight:600}.cm-dialog h2 span{color:var(--cm-dim);font-weight:400}.cm-dialog h3{font-size:15px;margin-bottom:6px}\n.cm-f{display:flex;flex-direction:column;gap:5px;margin:15px 0 5px;font-weight:600}\n.cm-dialog input[type=text],.cm-dialog textarea{width:100%;padding:8px 11px;border:1px solid var(--cm-line);border-radius:4px;background:var(--cm-panel2);font-weight:400}.cm-dialog textarea{font-family:Consolas,monospace;font-size:13px;resize:vertical}\n.cm-vhead{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:14px}\n.cm-any{display:flex;gap:11px;align-items:flex-start;margin:0 0 14px;cursor:pointer}.cm-any input{width:18px;height:18px;margin-top:2px;accent-color:#3f78d6}.cm-any small{display:block;color:var(--cm-dim)}\n.cm-vers{display:grid;grid-template-columns:repeat(auto-fill,minmax(136px,1fr));gap:12px}\n.cm-vt{display:flex;flex-direction:column;align-items:flex-start;padding:7px;border:1px solid var(--cm-line);border-top:4px solid var(--cm-v);border-radius:5px;background:var(--cm-panel2);text-align:left}\n.cm-vt:hover{border-color:var(--cm-v)}.cm-vt.on{outline:3px solid var(--cm-acc)}\n.cm-vt img{width:100%;aspect-ratio:251/351;object-fit:cover;border-radius:4px;margin-bottom:6px}.cm-vt small{color:var(--cm-dim)}.cm-vt strong{font-size:18px}\n.cm-opts{display:flex;flex-wrap:wrap;gap:16px 36px;margin-top:18px;padding-top:16px;border-top:1px solid var(--cm-line)}.cm-opts b{display:block;margin-bottom:6px}\n.cm-half{display:grid;grid-template-columns:1fr 1fr;gap:24px}.cm-half p{margin:7px 0 10px}\n.cm-two{display:grid;grid-template-columns:230px minmax(0,1fr);gap:40px;align-items:start}\n.cm-two nav{display:flex;flex-direction:column;position:sticky;top:110px}\n.cm-two nav button{padding:8px 13px;border:0;border-left:3px solid transparent;background:none;text-align:left}\n.cm-two nav button:hover{background:var(--cm-panel2)}.cm-two nav button[aria-current=true]{border-color:var(--cm-acc);background:var(--cm-panel2);font-weight:600}\n.cm-two section{max-width:860px}.cm-two h2{font-size:22px;font-weight:600;padding-bottom:10px;border-bottom:1px solid var(--cm-line)}\n.cm-lead{padding:12px 0;color:var(--cm-dim)!important}\n.cm-set{display:flex;justify-content:space-between;align-items:center;gap:30px;padding:15px 0;border-bottom:1px solid var(--cm-line)}\n.cm-set>div{max-width:620px}.cm-set b{font-weight:600}.cm-set label{margin:0}.cm-set p{color:var(--cm-dim);font-size:13px;margin-top:2px}.cm-set select{height:34px;padding:0 9px;border:1px solid var(--cm-line);border-radius:4px;background:var(--cm-panel2);min-width:190px}\n.cm-langs{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:0 34px;padding-bottom:8px;border-bottom:1px solid var(--cm-line)}\n.cm-langs>div{display:flex;align-items:center;gap:10px;padding:7px 0}.cm-langs b{flex:1;font-weight:500}.cm-fix{white-space:nowrap}\n@media(max-width:1100px){.cm-edit{grid-template-columns:1fr}.cm-find{position:static;height:70vh}.cm-fr{grid-template-columns:1fr}}\n@media(max-width:760px){.cm-two,.cm-half{grid-template-columns:1fr;gap:16px}.cm-two nav{position:static;flex-direction:row;overflow-x:auto}.cm-two nav button{white-space:nowrap}.cm-set{flex-wrap:wrap;gap:8px}#cm-quick .cm-qbtn b,#cm-lock b{display:none}.cm-decks{grid-template-columns:1fr}#cm-mine{grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:30px 14px}#cm-bar{justify-content:flex-start}}\n@media(max-width:1199px){.cm-take{right:calc(100% + 30px);padding:2px 9px;font-size:12px}}\n@media(max-width:991px){.cm-take{top:0;right:0;z-index:3;transform:none;padding:0 8px;border-radius:0 0 0 4px;font-size:11px}}\n@media(max-width:575px){#cm-nav-lists,#cm-nav-settings{display:none!important}}\n@media(hover:none){.cm-hov,.cm-stack .cm-round,.cm-hit .cm-round{opacity:1;pointer-events:auto}}\n@media(prefers-reduced-motion:reduce){.cm-spin{animation-duration:3s}.cm-ui *,.cm-switch *{transition:none!important}}\n#cm-shop{margin:14px 0 20px;padding:16px 18px 12px;border:1px solid var(--cm-line);border-left:5px solid var(--cm-cream);border-radius:4px;background:var(--cm-panel);color:var(--cm-text);font-size:14px;line-height:1.4}\n.cm-shtop{position:sticky;top:var(--cm-top,0);z-index:6;display:flex;flex-wrap:wrap;gap:12px 24px;align-items:center;justify-content:space-between;margin:-16px -18px 0;padding:14px 18px 10px;background:var(--cm-panel)}.cm-shtop>div>p b{color:var(--cm-text);font-weight:600}\n.cm-shtop h2{font-family:var(--cm-num);font-size:23px;font-weight:600;line-height:1.15}.cm-shtop>div>p{color:var(--cm-dim);margin-top:3px}\n.cm-shsum1{display:flex;flex-direction:column;align-items:flex-end;margin-right:8px!important}.cm-shsum1 strong{font-family:var(--cm-num);font-size:25px;font-weight:600;line-height:1.1}.cm-shsum1 small{font-size:12px;color:var(--cm-dim)}.cm-shsum1 .low{color:var(--cm-good)}.cm-shsum1 .high{color:var(--cm-red)}\n.cm-shpick{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:4px}.cm-shch{display:flex;align-items:center;gap:6px;margin-left:auto;color:var(--cm-dim)!important;font-size:13px}.cm-shch button{color:var(--cm-text)}.cm-shpick:empty{display:none}\n.cm-shpick button{padding:4px 11px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2);font-size:13px}.cm-shpick button[aria-pressed=true]{border-color:var(--cm-cream);box-shadow:inset 0 0 0 1px var(--cm-cream)}\n.cm-shrows:not(:empty){margin-top:12px;border-top:1px solid var(--cm-line)}\n.cm-shrow{display:grid;grid-template-columns:20px 46px minmax(170px,1.2fr) 74px minmax(150px,1.3fr) 104px 170px 74px;gap:4px 14px;align-items:center;padding:7px 4px 7px 11px;cursor:pointer;border-bottom:1px solid var(--cm-line);border-left:3px solid var(--cm-v)}\n.cm-shrow:hover{background:var(--cm-panel2)}.cm-shrow input{width:19px;height:19px;margin:0;accent-color:var(--cm-cream);cursor:pointer}.cm-shrow.none>:not(input):not(.cm-shn){opacity:.45}.cm-shrow.none select{opacity:.6}\n.cm-shhead{padding:12px 4px 7px 11px;border-bottom:1px solid var(--cm-line);color:var(--cm-dim)!important;font-size:13px}\n.cm-shpic{display:block;width:46px;height:64px;border-radius:3px;background:var(--cm-panel3);overflow:hidden}.cm-shpic img{display:block;width:100%;height:100%;object-fit:cover}\n.cm-shname b{display:block;font-weight:600;overflow-wrap:anywhere}.cm-shname small,.cm-shn small,.cm-shprice small{font-size:12px;color:var(--cm-dim)}.cm-shname small span{margin-left:6px;color:var(--cm-v)}\n.cm-shkind{display:flex;align-items:center;gap:9px}.cm-shlist{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:13px;color:var(--cm-dim)}.cm-shfor b{color:var(--cm-text);font-weight:700}.cm-shfor i{font-style:normal;color:var(--cm-good)}\n.cm-shprice{text-align:right}.cm-shprice small{display:block}.cm-shprice b{display:block;font-family:var(--cm-num);font-size:16px;font-weight:600}.cm-shprice .low{color:var(--cm-good)}.cm-shprice .high{color:var(--cm-red)}\n.cm-shn{display:flex;flex-wrap:wrap;align-items:center;gap:3px 8px}.cm-shn select{width:58px;height:30px;padding:0 6px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2)}.cm-shn em{font-style:normal;font-size:12.5px}.cm-shn em.ok{color:var(--cm-good)}.cm-shn em.bad{color:var(--cm-red)}\n.cm-shsum{text-align:right;font-family:var(--cm-num);font-weight:600}\n.cm-shfoot{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:6px 18px;margin-top:10px;font-size:13px}.cm-shfoot .cm-drop summary{height:28px;padding:0 26px 0 9px;border:1px solid var(--cm-line);border-radius:3px;background:var(--cm-panel2);line-height:26px}\n.cm-wanted{margin-left:8px;padding:1px 7px;border-radius:3px;background:var(--cm-cream);color:var(--cm-ink);font-size:12px;font-weight:600;white-space:nowrap}\n.cm-wanted.soft{background:transparent;color:var(--cm-dim);box-shadow:inset 0 0 0 1px var(--cm-line)}\n@media(max-width:1199px){.cm-shrow{grid-template-columns:20px 46px minmax(150px,1.2fr) 70px minmax(120px,1.2fr) 100px 140px 64px;gap:4px 12px}}\n@media(max-width:991px){.cm-shtop{position:static}.cm-shrow{grid-template-columns:20px 46px 1fr}.cm-shrow>:nth-child(n+4){grid-column:3;text-align:left}}\n.cm-shsays{display:block;color:var(--cm-gold)!important}.cm-ui .cm-shless{color:var(--cm-gold)!important}");
const CMO_CSS = "#cmo-root{--text:#e9e6df;--dim:#9ba1ab;--line:#30353f;--panel:#1d2027;--panel2:#272b34;--paper:#f0e8d6;--paper2:#e2d7bf;--ink:#20232a;--inkdim:#665f50;--red:#c2443b;--blue:#2f5f9e;--go:#2f8a4c;--gohi:#37a05a;--amber:#dfa043;--link:#8fb5ff;\n--num:Bahnschrift,\"DIN Alternate\",\"Roboto Condensed\",\"Segoe UI\",sans-serif;\nwidth:min(1560px,calc(100vw - 48px));margin-left:calc(50% - min(780px,50vw - 24px));box-sizing:border-box;color:var(--text);padding:14px 0 70px;font-size:14px;line-height:1.45}\n[data-bs-theme=light] #cmo-root{--text:#23262d;--dim:#5b616c;--line:#d5d9e0;--panel:#f6f7f9;--panel2:#e9ecf1;--link:#1f57c3;--amber:#9a5c06}\n#cmo-root *{box-sizing:border-box}\n#cmo-root h1,#cmo-root h2,#cmo-root h3,#cmo-root p{margin:0;color:inherit;text-transform:none}\n#cmo-root b,#cmo-root strong,#cmo-root small,#cmo-root span,#cmo-root legend,#cmo-root summary{color:inherit}\n#cmo-root a{color:var(--link);text-decoration:none}\n#cmo-root a:hover{text-decoration:underline}\n#cmo-root button,#cmo-root input,#cmo-root select,#cmo-root textarea{font:inherit;color:inherit}\n#cmo-root button{cursor:pointer}\n#cmo-root button:disabled{cursor:default;opacity:.5}\n#cmo-root .o-face:disabled,#cmo-root .o-pick:disabled{opacity:1}\n#cmo-root .o-face:disabled:hover i{opacity:0}\n#cmo-root .o-list .o-plus:disabled{opacity:0}\n#cmo-root :focus-visible{outline:2px solid var(--link);outline-offset:2px}\n#cmo-root [hidden]{display:none!important}\n#cmo-root .o-dim{color:var(--dim)}\n#cmo-root .o-n{font-family:var(--num);font-variant-numeric:tabular-nums}\n#cmo-root .o-btn{display:inline-flex;flex-direction:column;align-items:flex-start;gap:1px;border:1px solid var(--line);background:var(--panel2);padding:8px 16px;border-radius:3px;line-height:1.25;text-align:left}\n#cmo-root .o-btn b{font-weight:600}\n#cmo-root .o-btn small{font-size:12px;opacity:.75}\n#cmo-root .o-btn:hover:not(:disabled){border-color:var(--dim)}\n#cmo-root .o-btn.ink{background:var(--ink);border-color:var(--ink);color:var(--paper)}\n#cmo-root .o-btn.ink:hover:not(:disabled){background:#343944}\n#cmo-root .o-btn.go{background:var(--go);border-color:var(--go);color:#fff}\n#cmo-root .o-btn.go:hover:not(:disabled){background:var(--gohi);border-color:var(--gohi)}\n#cmo-root .o-btn.big{padding:12px 22px}\n#cmo-root .o-btn.big b{font-size:17px}\n#cmo-root .o-btn.line{background:transparent;border-color:currentColor}\n#cmo-root .o-btn.small{padding:5px 12px;font-size:13px}\n#cmo-root .o-link{background:none;border:0;padding:0;color:var(--link);text-decoration:underline;text-underline-offset:2px}\n#cmo-root .o-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}\n#cmo-root .o-top{display:flex;justify-content:space-between;align-items:flex-end;gap:24px;flex-wrap:wrap;padding-top:16px;border-top:6px solid;border-image:repeating-linear-gradient(115deg,var(--red) 0 16px,transparent 16px 26px,var(--blue) 26px 42px,transparent 42px 52px) 6}\n#cmo-root .o-top h1{font-family:var(--num);font-size:34px;font-weight:600;letter-spacing:.01em;line-height:1.05}\n#cmo-root .o-top p{color:var(--dim);margin-top:3px}\n#cmo-root .o-rulesbtn{background:none;border:0;padding:4px 0;text-align:right;color:var(--dim);max-width:760px}\n#cmo-root .o-rulesbtn b{color:var(--link);font-weight:600;text-decoration:underline;text-underline-offset:2px;margin-left:8px;white-space:nowrap}\n#cmo-root .o-apply{margin:0 0 14px;padding:12px 14px;border:1px solid var(--line);border-left:4px solid var(--go);background:var(--panel)}\n#cmo-root .o-apply ul{margin:7px 0 11px;padding:0 0 0 18px;max-height:180px;overflow:auto}\n#cmo-root .o-apply li{padding:1px 0}\n#cmo-root .o-idle{opacity:.6;cursor:help}\n#cmo-root .o-rules{margin-top:14px;border:1px solid var(--line);background:var(--panel);padding:18px 20px;display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:18px 28px}\n#cmo-root label{font-weight:400;margin:0;color:inherit}\n#cmo-root .o-field{display:flex;flex-direction:column;gap:5px;align-items:flex-start}\n#cmo-root .o-field>span,#cmo-root .o-field>label:first-child{font-weight:600}\n#cmo-root .o-field small{color:var(--dim)}\n#cmo-root select,#cmo-root input[type=number],#cmo-root input[type=text],#cmo-root textarea{background:var(--panel2);border:1px solid var(--line);border-radius:3px;padding:6px 9px;max-width:100%}\n#cmo-root input[type=number]{width:84px;-moz-appearance:textfield}\n#cmo-root input[type=number]::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}\n#cmo-root input[type=checkbox],#cmo-root input[type=radio]{accent-color:var(--blue);width:16px;height:16px;margin:0 6px 0 0;vertical-align:-2px}\n#cmo-root .o-chips{display:flex;gap:6px;flex-wrap:wrap}\n#cmo-root .o-chip{border:1px solid var(--line);background:var(--panel2);border-radius:3px;padding:2px 8px;font-size:13px}\n#cmo-root .o-chip:hover{border-color:var(--red)}\n#cmo-root .o-wide{grid-column:1/-1}\n#cmo-root .o-ask{font-size:17px;font-weight:600;margin:24px 0 10px}\n#cmo-root .o-lists{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:12px}\n#cmo-root .o-list{position:relative;display:flex}\n#cmo-root .o-pick{flex:1;display:flex;flex-direction:column;border:2px solid transparent;background:var(--panel);padding:0;text-align:left;overflow:hidden;border-radius:4px;min-width:0}\n#cmo-root .o-pick img{width:100%;height:92px;object-fit:cover;object-position:50% 24%;display:block;background:var(--panel2);filter:saturate(.8) brightness(.8);transition:filter .15s}\n#cmo-root .o-pick span{padding:8px 11px 10px;display:block;min-width:0}\n#cmo-root .o-pick b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}\n#cmo-root .o-pick small{color:var(--dim)}\n#cmo-root .o-pick:hover img,#cmo-root .o-list.on img{filter:none}\n#cmo-root .o-pick:hover:not(:disabled){border-color:var(--line)}\n#cmo-root .o-list.on .o-pick{border-color:var(--paper)}\n[data-bs-theme=light] #cmo-root .o-list.on .o-pick{border-color:var(--ink)}\n#cmo-root .o-plus{position:absolute;right:8px;top:8px;border:0;border-radius:3px;background:var(--paper);color:var(--ink);font-size:12px;font-weight:600;padding:3px 8px;opacity:0;transition:opacity .15s}\n#cmo-root .o-list:hover .o-plus,#cmo-root .o-plus:focus-visible,#cmo-root .o-list.on .o-plus{opacity:1}\n#cmo-root .o-new{border:2px dashed var(--line);background:none;align-items:center;justify-content:center;text-align:center;min-height:150px;padding:12px}\n#cmo-root .o-new span{padding:0}\n#cmo-root .o-paste{margin-top:12px;border:1px solid var(--line);background:var(--panel);padding:18px 20px;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:22px}\n#cmo-root .o-paste textarea{width:100%;min-height:220px;font-family:ui-monospace,Consolas,monospace;font-size:13px;resize:vertical}\n#cmo-root .o-paste input[type=text]{width:min(320px,100%)}\n#cmo-root .o-paste .o-col{display:flex;flex-direction:column;gap:12px;align-items:flex-start}\n#cmo-root .o-read{max-height:200px;overflow:auto;width:100%;border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:6px 0;columns:2 200px;font-size:13px}\n#cmo-root .o-read div{break-inside:avoid}\n#cmo-root .o-work{display:grid;grid-template-columns:minmax(0,520px) minmax(0,1fr);gap:30px;margin-top:26px;align-items:start}\n#cmo-root .o-deckhead{display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap;margin-bottom:12px}\n#cmo-root .o-deckhead h2{font-size:19px;font-weight:600}\n#cmo-root .o-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:16px 12px}\n#cmo-root .o-card{min-width:0;display:flex;flex-direction:column;gap:5px}\n#cmo-root .o-face{position:relative;border:0;padding:0;background:var(--panel2);border-radius:5px;aspect-ratio:63/88;width:100%;overflow:hidden;display:block}\n#cmo-root .o-face img{width:100%;height:100%;object-fit:cover;display:block}\n#cmo-root .o-face i{position:absolute;inset:auto 0 0;background:rgba(18,20,25,.86);color:#fff;font-style:normal;font-size:12px;padding:5px;text-align:center;opacity:0;transition:opacity .12s}\n#cmo-root .o-face:hover i,#cmo-root .o-face:focus-visible i{opacity:1}\n#cmo-root .o-card.off .o-face img{filter:grayscale(1);opacity:.25}\n#cmo-root .o-card.off .o-name,#cmo-root .o-card.off .o-pay{opacity:.45}\n#cmo-root .o-card.off .o-face i{opacity:1;background:none;inset:40% 0 auto;font-weight:600}\n#cmo-root a.o-name{color:var(--text)}\n#cmo-root .o-name{font-size:12.5px;line-height:1.25;color:var(--text);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:2.5em}\n#cmo-root .o-step{display:flex;align-items:center;gap:0;border:1px solid var(--line);border-radius:3px;width:100%}\n#cmo-root .o-step button{border:0;background:none;width:30px;height:28px;font-size:17px;line-height:1;color:var(--dim)}\n#cmo-root .o-step button:hover:not(:disabled){color:var(--text);background:var(--panel2)}\n#cmo-root .o-step input{flex:1;min-width:0;width:auto;text-align:center;border:0;background:none;padding:2px 0;font-family:var(--num);font-size:16px}\n#cmo-root .o-pay{font-size:12px;color:var(--dim);min-height:1.45em}\n#cmo-root .o-pay b{font-family:var(--num);font-size:14px;color:var(--text);font-weight:600}\n#cmo-root .o-pay.up b{color:var(--amber)}\n#cmo-root .o-empty{border:2px dashed var(--line);padding:38px 24px;text-align:center;color:var(--dim)}\n#cmo-root .o-paper{color-scheme:light;background:var(--paper);color:var(--ink);padding:22px 26px 20px;position:relative;border-radius:2px;margin-bottom:14px}\n#cmo-root .o-paper:after{content:\"\";position:absolute;left:0;right:0;top:calc(100% - 1px);height:8px;background:linear-gradient(135deg,var(--paper) 5.6px,transparent 6px) 0 0/16px 8px,linear-gradient(225deg,var(--paper) 5.6px,transparent 6px) 0 0/16px 8px}\n#cmo-root .o-paper h2{font-size:24px;font-weight:600;line-height:1.15}\n#cmo-root .o-paper p{max-width:70ch}\n#cmo-root .o-paper .o-dim,#cmo-root .o-paper small{color:var(--inkdim)}\n#cmo-root .o-paper .o-btn small{color:inherit}\n#cmo-root .o-paper .o-link{color:var(--blue)}\n#cmo-root .o-paper .o-btn.line{color:var(--ink)}\n#cmo-root .o-paper .o-btn.line:hover:not(:disabled){background:var(--paper2)}\n#cmo-root .o-slip{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 30px;align-items:start}\n#cmo-root .o-total{font-family:var(--num);font-size:60px;font-weight:600;line-height:.95;letter-spacing:-.01em;font-variant-numeric:tabular-nums}\n#cmo-root .o-total.none{color:var(--paper2)}\n#cmo-root .o-total,#cmo-root .o-packs,#cmo-root .o-fewer{transition:opacity .2s}\n#cmo-root[data-busy=solve] .o-total,#cmo-root[data-busy=solve] .o-packs,#cmo-root[data-busy=solve] .o-fewer{opacity:.4}\n#cmo-root .o-sub{margin-top:8px;font-size:15px}\n#cmo-root .o-say{margin-top:12px;min-height:1.45em}\n#cmo-root .o-bar{height:5px;background:var(--paper2);margin:14px 0 16px;overflow:hidden}\n#cmo-root .o-bar i{display:block;height:100%;background:var(--ink);transition:width .6s}\n#cmo-root .o-chart{display:block;width:300px;max-width:100%}\n#cmo-root .o-chart text{font-family:var(--num);font-size:12px;fill:var(--inkdim)}\n#cmo-root .o-act{margin-top:18px}\n#cmo-root .o-depth{border:0;padding:0;margin:16px 0 0;display:flex;gap:6px 18px;flex-wrap:wrap}\n#cmo-root .o-depth legend{float:left;padding:0;margin:0 4px 0 0;width:auto;font-size:14px;font-weight:400;color:var(--inkdim)}\n#cmo-root .o-note{border-left:4px solid var(--red);background:var(--paper2);padding:9px 13px;margin-top:14px;max-width:none}\n#cmo-root .o-note.ok{border-color:var(--go)}\n#cmo-root .o-note.plain{border-color:var(--inkdim)}\n#cmo-root .o-fewer{display:flex;gap:8px;flex-wrap:wrap;align-items:stretch;margin:22px 0 14px}\n#cmo-root .o-fewer>span{align-self:center;margin-right:6px;color:var(--dim)}\n#cmo-root .o-alt{background:none;border:1px solid var(--line);border-radius:3px;padding:6px 13px;text-align:left;line-height:1.25}\n#cmo-root .o-alt b{display:block;font-family:var(--num);font-size:17px;font-weight:600}\n#cmo-root .o-alt small{color:var(--dim)}\n#cmo-root .o-alt:hover:not(:disabled){border-color:var(--dim)}\n#cmo-root .o-alt[aria-pressed=true]{border-color:var(--paper);box-shadow:inset 0 0 0 1px var(--paper)}\n[data-bs-theme=light] #cmo-root .o-alt[aria-pressed=true]{border-color:var(--ink);box-shadow:inset 0 0 0 1px var(--ink)}\n#cmo-root .o-packs{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:14px}\n#cmo-root .o-pack{background:var(--panel);border:1px solid var(--line);border-radius:3px;padding:15px 16px 13px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px 14px;align-content:start;animation:o-in .3s ease-out}\n@keyframes o-in{from{opacity:0;transform:translateY(8px)}}\n#cmo-root .o-who h3{font-size:17px;font-weight:600;line-height:1.2;overflow-wrap:anywhere}\n#cmo-root .o-who h3 a{color:var(--text)}\n#cmo-root .o-who p{color:var(--dim);font-size:13px;margin-top:2px}\n#cmo-root .o-tag{display:inline-block;border:1px solid var(--amber);color:var(--amber);border-radius:3px;font-size:12px;padding:0 6px;margin-top:5px}\n#cmo-root .o-stamp{--c:#444;position:relative;width:92px;height:66px;color:var(--c);background:var(--paper);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1;\n-webkit-mask:linear-gradient(#000 0 0) 50%/calc(100% - 8px) calc(100% - 8px) no-repeat,radial-gradient(circle,transparent 2.5px,#000 2.8px) -4.6px -4.125px/9.2px 8.25px;mask:linear-gradient(#000 0 0) 50%/calc(100% - 8px) calc(100% - 8px) no-repeat,radial-gradient(circle,transparent 2.5px,#000 2.8px) -4.6px -4.125px/9.2px 8.25px}\n#cmo-root .o-stamp:before{content:\"\";position:absolute;inset:6px;border:1.5px solid var(--c);opacity:.55}\n#cmo-root .o-stamp b{font-family:var(--num);font-size:23px;font-weight:600}\n#cmo-root .o-stamp span{font-size:10px;letter-spacing:.06em;margin-bottom:3px}\n#cmo-root .o-stamp em{font-style:normal;font-size:10px;margin-top:2px}\n#cmo-root .o-items{grid-column:1/-1;display:grid;grid-template-columns:repeat(auto-fill,minmax(66px,1fr));gap:10px}\n#cmo-root .o-item{min-width:0;font-size:11.5px;line-height:1.25;color:var(--dim)}\n#cmo-root .o-item span{position:relative;display:block;aspect-ratio:63/88;border-radius:4px;overflow:hidden;background:var(--panel2);margin-bottom:4px;max-width:88px}\n#cmo-root .o-item img{width:100%;height:100%;object-fit:cover;display:block}\n#cmo-root .o-item span b{position:absolute;left:0;top:0;background:var(--paper);color:var(--ink);font-family:var(--num);font-size:15px;font-weight:600;padding:1px 6px 2px;border-radius:0 0 4px 0;line-height:1.15}\n#cmo-root .o-item span i{position:absolute;left:0;right:0;bottom:0;padding:2px 3px;background:var(--v);color:#14161b;font-style:normal;font-size:10.5px;font-weight:700;line-height:1.2;text-align:center;white-space:nowrap;overflow:hidden}\n#cmo-root .o-item strong{display:block;font-family:var(--num);font-size:14px;font-weight:600;color:var(--text)}\n#cmo-root .o-item strong.up{color:var(--amber)}\n#cmo-root .o-item div{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}\n#cmo-root .o-item.bad span{outline:2px solid var(--red);outline-offset:-2px}\n#cmo-root .o-item.bad em{color:#ef8b80;font-style:normal;font-weight:600}\n#cmo-root .o-foot{grid-column:1/-1;display:flex;justify-content:space-between;align-items:center;gap:10px;border-top:1px solid var(--line);padding-top:11px;margin-top:auto}\n#cmo-root .o-foot>p{font-size:13px;color:var(--dim)}\n#cmo-root .o-foot>p b{font-family:var(--num);font-size:19px;color:var(--text);font-weight:600;margin-right:7px}\n#cmo-root .o-pack.in{border-color:var(--go)}\n#cmo-root .o-pack.now{border-color:var(--paper)}\n#cmo-root .o-in{color:#7fce98;font-weight:600}\n[data-bs-theme=light] #cmo-root .o-in{color:var(--go)}\n#cmo-root .o-mark{position:absolute;inset:0;pointer-events:none}\n#cmo-root .o-mark svg{width:100%;height:100%;display:block;opacity:.6}\n#cmo-root .o-menu{position:relative}\n#cmo-root .o-menu summary{list-style:none;cursor:pointer;border:1px solid var(--line);border-radius:3px;padding:5px 9px;color:var(--dim);font-size:13px}\n#cmo-root .o-menu summary::-webkit-details-marker{display:none}\n#cmo-root .o-menu[open] summary,#cmo-root .o-menu summary:hover{color:var(--text);border-color:var(--dim)}\n#cmo-root .o-menu>div{position:absolute;right:0;bottom:calc(100% + 6px);z-index:30;background:var(--panel2);border:1px solid var(--line);border-radius:3px;min-width:270px;padding:5px;box-shadow:0 8px 22px rgba(0,0,0,.4)}\n#cmo-root .o-menu>div>*{display:block;width:100%;text-align:left;background:none;border:0;padding:8px 10px;border-radius:2px;color:var(--text);line-height:1.3}\n#cmo-root .o-menu>div>*:hover{background:var(--line);text-decoration:none}\n#cmo-root .o-menu small{display:block;color:var(--dim)}\n#cmo-root .o-how{margin-top:34px;border-top:1px solid var(--line);padding-top:14px;color:var(--dim)}\n#cmo-root .o-how summary{cursor:pointer;color:var(--text);font-weight:600}\n#cmo-root .o-how div{columns:2 420px;column-gap:40px;margin-top:12px}\n#cmo-root .o-how p{break-inside:avoid;margin-bottom:12px;max-width:75ch}\n#cmo-root .o-how b{color:var(--text)}\n@media(max-width:1180px){#cmo-root .o-work,#cmo-root .o-paste{grid-template-columns:minmax(0,1fr)}#cmo-root .o-cards{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:112px;overflow-x:auto;padding-bottom:10px}#cmo-root .o-cards>.o-empty{width:calc(100vw - 60px)}}\n@media(max-width:620px){#cmo-root{width:calc(100vw - 24px);margin-left:calc(50% - 50vw + 12px)}#cmo-root .o-packs{grid-template-columns:minmax(0,1fr)}#cmo-root .o-slip{grid-template-columns:1fr}#cmo-root .o-total{font-size:46px}#cmo-root .o-plus{opacity:1}}\n@media(prefers-reduced-motion:reduce){#cmo-root *{animation:none!important;transition:none!important}}\n#cmo-root a.o-help{display:inline-block;margin-top:9px;text-decoration:none;color:#fff}\n@media(min-width:1700px){html.cm-wide #cmo-root{width:min(2200px,calc(100vw - 48px));margin-left:calc(50% - min(1100px,50vw - 24px))}html.cm-wide #cmo-root .o-work{grid-template-columns:minmax(0,36%) minmax(0,1fr)}}";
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
/* Everything about offers on Cardmarket's own pages:
   - card languages that are switched off never show, on any page of any game
   - every offer says which version it really is, with its picture and colour (the "all versions" page mixes them all
     under one picture); on top all versions with their usual price
   - post under the price like on boosters, for 1 to 10 cards and one or more countries, and sorted by the real total
   Post depends only on the seller's country, weight and value, so there is no request per offer. */
const OFFERS = (() => {
  const { $, $$, S, W, esc, eur, num, money, plural, words, LANGS, ALSO, productOf } = CM, hidden = id => !EVERY && CM.hidden(id);

  const PATH = location.pathname.replace(/^\/\w+\/\w+\//, '').replace(/\/$/, '');
  const PRIVATE = /^(Stock|Orders|Account|ShoppingCart|Wants)(\/|$)/.test(PATH); // own stock, orders, cart: nothing is hidden there
  const EVERY = (() => { try { const p = sessionStorage.getItem('cm:every'); if (p) sessionStorage.removeItem('cm:every'); return p === location.pathname; } catch (e) { return false; } })(); // asked for once with the button on an empty list

  /* ---------- languages: a style rule, so nothing flashes up while a page loads ---------- */
  const NAMES = {}; // language -> its names in the site's languages
  Object.entries(LANGS).forEach(([id, l]) => { NAMES[id] = [l[0], ...(ALSO[id] || [])]; });
  const flagIs = ids => ids.flatMap(id => NAMES[id]).flatMap(n => ['title', 'aria-label', 'data-bs-original-title', 'data-bs-title'].map(a => `.icon[${a}="${n}"]`)).join(',');
  let rule = null;
  function languageRule() {
    const off = !CM.member || PRIVATE || EVERY ? [] : S.hide.filter(id => NAMES[id]), sel = off.length ? flagIs(off) : '';
    const text = sel ? `.article-row:has(${sel}){display:none!important}` : '';
    if (!rule) rule = CM.css(text); else rule.textContent = text;
  }
  languageRule(); CM.there(languageRule); // once more when it is known whether somebody is logged in
  CM.on(['hide'], () => { languageRule(); thaw(); refresh(); });
  const langOf = row => { for (const e of $$('.icon', row)) { const t = tip(e); for (const id in NAMES) if (NAMES[id].includes(t)) return +id; } return 0; };

  /* ---------- reading ---------- */
  const tip = e => (e.getAttribute('data-bs-original-title') || e.getAttribute('data-bs-title') || e.getAttribute('title') || e.getAttribute('aria-label') || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  // the page's Seller Location filter gives the country names in the site's language
  const country = new Map(Object.entries(POST.COUNTRIES).map(([id, n]) => [n, +id]));
  function readCountries() { $$('input[name^="sellerCountry["]').forEach(i => { const l = $(`label[for="${CSS.escape(i.id)}"]`), id = (i.name.match(/\[(\d+)\]/) || [])[1]; if (l && id) country.set(l.textContent.trim(), +id); }); }
  const lastCountry = text => { let best = 0, at = -1; for (const [n, id] of country) { const i = text.lastIndexOf(n); if (i > at) { at = i; best = id; } } return best; };
  function readRow(row) {
    const tips = $$('[title],[data-bs-original-title],[aria-label],[data-bs-title]', row).filter(e => !e.closest('.cm-post,.cm-ver')).map(tip).filter(Boolean);
    const loc = tips.find(t => t.length < 60 && country.has(t.slice(t.lastIndexOf(':') + 1).trim())); // "Item location: Spain"
    const est = tips.find(t => /\(.*:\s*(\d+|-)/.test(t) && lastCountry(t)); // "(Avg. delivery time from Spain to Germany : 8 days)"
    const vat = $('.vatWarning', row);
    return Object.assign(CMO.noteOf(CMC.noteText(row)), {
      seller: ($('a[href*="/Users/"]', row) || { textContent: '' }).textContent.trim(), from: loc ? country.get(loc.slice(loc.lastIndexOf(':') + 1).trim()) : 0, to: est ? lastCountry(est) : 0, lang: langOf(row), product: productOf(row),
      sales: parseInt((($('.sell-count', row) ? tip($('.sell-count', row)) || $('.sell-count', row).textContent : '').match(/\d[\d.,]*/) || [])[0]?.replace(/[.,]/g, ''), 10), cond: ['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'].indexOf(($('.article-condition .badge', row) || $('.article-condition', row) || row).textContent.trim()) + 1,
      price: $$('.price-container .color-primary, .mobile-offer-container .color-primary', row).map(e => money(e.textContent)).find(isFinite), qty: parseInt(($('.item-count', row) || {}).textContent, 10) || 1,
      vat: vat ? (parseFloat((tip(vat).match(/(\d+(?:[.,]\d+)?)\s*%/) || [])[1]) || 0) / 100 : 0,
      // the orange triangle: this seller may only ship with tracking (Cardmarket's booster pages ignore that)
      trackedOnly: tips.some(t => /Untracked shipping is not eligible|nur Versand mit Sendungsverfolgung|envoi suivi est obligatoire/i.test(t)),
      customs: tips.some(t => /customs territory|Zollgebiet|territoire douanier|territorio aduanero|territorio doganale/i.test(t)),
      noPost: tips.some(t => /cannot buy|does not ship to your country|nicht kaufen|liefert nicht/i.test(t)),
    });
  }

  const WORST = ['', 'Mint', 'Near Mint', 'Excellent', 'Good', 'Light Played', 'Played', 'Poor'];

  /* ---------- the page ---------- */
  const KIND = /^Cards\/[^/]+$/.test(PATH) ? 'card' : /^Products\/Singles\/[^/]+\/[^/]+$/.test(PATH) ? 'product' : /^Users\/[^/]+\/Offers\/Singles/.test(PATH) ? 'shop' : '';
  let body = null, home = 0, only = 0, seq = 0, watch = null; // home: the country Cardmarket ships to for this account
  const info = new WeakMap();
  const rows = () => (body ? $$(':scope > .article-row', body) : []);
  const visible = r => !hidden(info.get(r)?.lang || 0);
  // "Vanilla": only where the bar with that button is. Languages that are switched off stay away here too, they have their own switch
  const vanilla = () => S.vanilla && S.ship && KIND !== 'shop' && !(deal && deal.busy) && rows().length > 0 && !showsPost(rows()[0]);

  /* ---------- post ---------- */
  const COLOURS = ['a', 'b', 'c', 'd']; // one per country, see offers.css
  const dests = () => { const d = S.dests.filter(id => POST.COUNTRIES[id]); return d.length ? d : [home || 7]; }; // the account's own country, once a page has told it
  const tone = id => COLOURS[Math.max(0, dests().indexOf(id)) % 4];
  function tooltip(el, text) {
    let T = null; try { T = W.bootstrap && W.bootstrap.Tooltip; } catch (e) { /* plain titles */ }
    try { if (T) { const t = T.getInstance(el); if (t) t.dispose(); } } catch (e) { /* the plain title still works */ }
    el.setAttribute('title', text); el.removeAttribute('data-bs-original-title');
    try { if (T) T.getOrCreateInstance(el, { placement: 'bottom', trigger: 'hover' }); } catch (e) { /* same */ }
  }
  const showsPost = row => !!$('.fonticon-shipping-methods:not(.cm-post *):not(.cms-ship *)', row); // boosters: Cardmarket does it itself
  function boxes(row) {
    return $$('.price-container > .flex-column, .mobile-offer-container > .flex-column', row).map(box => {
      let el = $('.cm-post', box);
      if (!el) { el = document.createElement('div'); el.className = 'cm-post'; box.append(el); }
      return el;
    });
  }
  async function decorate(row) {
    if (!info.has(row)) { info.set(row, readRow(row)); if (!row.dataset.cmOrder && !row.dataset.cmFound) row.dataset.cmOrder = String(seq++); if (S.cards > 1) setTimeout(() => amount(row), 60); }
    const r = info.get(row);
    if (r.to && r.to !== home) { home = r.to; CM.save('cm:home', home); }
    if (vanilla()) { bare(row, r); return; }
    mark(row, r);
    if (!S.ship || KIND === 'shop' || !r.from || !isFinite(r.price) || showsPost(row)) { $$('.cm-post', row).forEach(b => b.remove()); return; }
    const want = +row.dataset.cmAmount || gold.get(row) || S.cards, n = sold(r, want), value = r.price * n, many = dests().length > 1;
    r.per = {}; // cost of one card with its share of the post, per country
    const lines = await Promise.all(dests().map(async to => {
      const c = POST.COUNTRIES[to], name = POST.SHORT[to];
      let t; try { t = await POST.tiers(r.from, to); } catch (e) { return [to, name, '?', `Post from ${POST.COUNTRIES[r.from]} to ${c} did not load. Reload the page to try again.`, 'q']; }
      const m = CMO.shipFor(r.trackedOnly ? t.tracked : t.all, n, value);
      if (!m) { r.per[to] = Infinity; return [to, name, '-', `Cardmarket lists no ${r.trackedOnly ? 'tracked ' : ''}post from ${POST.COUNTRIES[r.from]} to ${c} for ${eur(value)}.`, 'no']; }
      const step = POST.steps(r.trackedOnly ? t.tracked : t.all, value).find(x => x[0] >= n), cap = step ? step[0] : m.maxCards, next = CMO.shipFor(r.trackedOnly ? t.tracked : t.all, cap + 1, value);
      const total = value * (1 + r.vat) + m.price, no = r.noPost && to === home, maybe = r.noPost && to !== home;
      r.per[to] = no || r.no ? Infinity : total / Math.min(n, want);
      const why = r.trackedOnly ? ' (this seller only ships with tracking)' : m.tracked && value > 25 ? ' (over 25 € only tracked post is allowed)' : '', vat = r.vat ? ` + ${eur(value * r.vat)} VAT` : '';
      return [to, name, num(m.price), no ? `This seller does not ship to ${c}.` : `Post to ${c} for ${plural(n, 'card')}: ${m.name}, ${m.tracked ? 'tracked' : 'not tracked'}${why}. Together ${eur(total)} (${eur(value)}${vat} + ${eur(m.price)})${n > 1 ? `, ${eur(total / n)} per card` : ''}.${r.no ? ' But the seller says it is not for sale.' : `${r.lot > 1 ? ` This seller only sells ${r.lot} at once.` : ''}${n < want ? ` This seller has only ${n}.` : ''}`}`
        + (next && !no ? ` ${cap === n ? `This letter is full: with ${plural(cap + 1, 'card')} the post is ${eur(next.price)}.` : POST.explain(t, r.trackedOnly)}` : '')
        + (maybe ? ` Not sure yet: Cardmarket only checks your own country (${POST.COUNTRIES[home]}). It may need your ${c} address as the main one.` : '') + (r.customs && !r.vat ? ' From outside the EU: import VAT and a handling fee can come on top.' : ''), no ? 'no' : maybe ? 'maybe' : '', no || cap > 99 ? 0 : cap, cap === n];
    }));
    boxes(row).forEach(b => {
      CM.keyed(b, lines.map(([to, name, text, t, cls, cap, full]) => [to, `<div class="cm-line ${many ? 'cm-t' + tone(to) : ''} ${cls}" data-tip="${esc(t)}">${many ? `<i>${name}</i>` : '<span class="fonticon-shipping-methods" aria-hidden="true"></span>'} <span>${text}${/\d/.test(text) ? ' €' : ''}${cls === 'maybe' ? '?' : ''}</span>${cap ? `<small class="${full ? 'full' : ''}">up to ${cap}</small>` : ''}</div>`]));
      $$('.cm-line', b).forEach(l => { if (l._tip !== l.dataset.tip) { l._tip = l.dataset.tip; tooltip(l, l.dataset.tip); } });
    });
    row.classList.toggle('cm-few', n < want);
    const count = $('.col-offer .item-count', row); if (count) { if (count._was === undefined) count._was = count.getAttribute('title'); count.title = n < want ? `Only ${n}, you want ${want}` : ''; }
  }
  // the row as it came from Cardmarket; what the search found is not part of Cardmarket's list
  function bare(row, r) {
    $$('.cm-post,.cm-ver', row).forEach(e => e.remove()); row.style.removeProperty('--cm-v'); r.why = '';
    row.classList.remove('cm-says', 'cm-nopost', 'cm-few', 'cm-has'); row.classList.toggle('cm-gone', !!row.dataset.cmFound);
    const count = $('.col-offer .item-count', row); if (count && count._was !== undefined) { if (count._was === null) count.removeAttribute('title'); else count.title = count._was; delete count._was; }
  }

  // how many copies one has to take to get `want` of them: some only sell four at once
  const sold = (r, want) => { const k = r.lot > 1 && r.qty >= r.lot ? r.lot : 1; return Math.min(Math.ceil(want / k) * k, Math.floor(r.qty / k) * k); };

  /* ---------- versions ---------- */
  function mark(row, r) {
    row.classList.toggle('cm-says', r.lot > 1 || r.no || r.min > 0); // what the seller wrote matters: see cm.css
    const away = r.noPost && dests().every(d => d === home);
    r.why = away && S.noPost === 'hide' ? 'post' : S.minSales && r.sales < S.minSales ? 'sales' : S.minCond < 7 && r.cond > S.minCond ? 'cond' : ''; // hidden by the special settings
    row.classList.toggle('cm-nopost', r.no || (away && S.noPost === 'dim')); row.classList.toggle('cm-gone', !!r.why || (only && r.product !== only));
    const p = KIND !== 'product' && S.versions && CAT.loaded && CAT.product(r.product), at = $('.product-attributes', row);
    let el = $('.cm-ver', row);
    if (!p || !at) { if (el) el.remove(); row.style.removeProperty('--cm-v'); row.classList.remove('cm-has'); return; }
    const l = CAT.label(p);
    if (!el) { el = document.createElement('span'); el.className = 'cm-ver'; const sym = $('.expansion-symbol', at); if (sym) sym.after(el); else at.prepend(el); }
    el.dataset.peek = p.id; el.style.setProperty('--cm-v', l.colour); row.style.setProperty('--cm-v', l.colour); row.classList.add('cm-has');
    CM.put(el, `<img class="cm-pic" src="${CAT.picture(p)}" alt="" loading="lazy"><b>${esc(l.kind)}</b>${l.v ? `<small>${l.v}</small>` : ''}`);
  }
  // all versions of this card, English first, with what they usually cost
  function strip() {
    const main = $('#mainContent'), old = $('#cm-strip');
    if (!main || !S.strip || !CAT.loaded || !['card', 'product'].includes(KIND)) { if (old) old.remove(); return; }
    const here = KIND === 'product' ? +($('#AddWantsForm [name="idProduct"]') || {}).value || productOf($('#image') || main) : 0;
    const meta = +($('#AddCardToWantslist [name="idMetacard"], #AddWantsForm [name="idMetacard"], input[name="idMetacard"]') || {}).value, c = CAT.byMeta(meta) || (here && CAT.byMeta(CAT.product(here)?.meta)) || CAT.card(((($('h1') || {}).textContent || '').match(CAT.CODE) || [])[1]);
    if (!c) return;
    const list = CAT.versions(c), away = c.products.length - list.length, base = CAT.price(here && !CAT.isAsia(CAT.product(here)) ? CAT.product(here) : CAT.cheapest(c, list.filter(p => !CAT.isAsia(p))) || CAT.cheapest(c)), inList = new Map();
    rows().filter(visible).forEach(r => { const p = info.get(r)?.product; if (p) inList.set(p, (inList.get(p) || 0) + 1); });
    const tiles = list.map(p => {
      const l = CAT.label(p), cost = CAT.price(p), more = cost - base, close = p.id !== here && !p.plain && cost && base && more <= S.near, n = inList.get(p.id) || 0;
      return [p.id, `<div class="cm-tile${p.id === here ? ' here' : ''}${only === p.id ? ' only' : ''}" style="--cm-v:${l.colour}">
        <a href="${esc(CAT.link(p))}" data-peek="${p.id}"><img class="cm-pic" src="${CAT.picture(p)}" alt="${esc(l.kind)}" loading="lazy"></a>
        <div><b>${esc(l.kind)}</b><small title="${esc(l.setName)}">${esc(l.set)}${l.v ? ` ${l.v}` : ''}</small><strong>${cost ? eur(cost) : 'no price'}</strong>${close ? `<em>${more > 0.004 ? `only ${eur(more)} more` : more < -0.004 ? `${eur(-more)} cheaper` : 'same price'}</em>` : ''}
        ${p.id === here ? '<span>this page</span>' : KIND === 'card' && n && !vanilla() ? `<button type="button" data-only="${p.id}" aria-pressed="${only === p.id}">${only === p.id ? 'Show all again' : `Only these ${n}`}</button>` : ''}</div></div>`];
    });
    let el = old;
    if (!el) { el = document.createElement('section'); el.id = 'cm-strip'; const at = $('#filter', main) || $('#table', main); if (!at) return; const prev = at.previousElementSibling; (prev && prev.classList.contains('clearfix') ? prev : at).before(el); el.innerHTML = '<p></p><div class="cm-tiles"></div>'; }
    CM.put(el.firstElementChild, `<b>${plural(list.length, 'version')} of this card</b> <span>with the price they usually go for${KIND === 'card' ? '. The list below mixes them, so every offer shows which one it is' : ''}.${away ? ` ${plural(away, 'Asian version')} left out.` : ''}</span>`);
    CM.keyed(el.lastElementChild, tiles);
  }

  /* ---------- the bar: how many cards, where to, sorted by what ---------- */
  function key(r) {
    const x = info.get(r) || {};
    if (!S.sort || !S.ship || KIND === 'shop') return x.price ?? Infinity;
    return x.per ? x.per[dests().includes(S.sort) ? S.sort : dests()[0]] ?? Infinity : Infinity;
  }
  function sort() {
    const list = rows();
    if (!list.length || KIND === 'shop') return;
    // Cardmarket's own order; what the search found goes where its price belongs
    const line = own().map(r => [+r.dataset.cmOrder, info.get(r)?.price]).sort((a, b) => a[0] - b[0]), place = r => { if (!r.dataset.cmFound) return +r.dataset.cmOrder; const p = info.get(r).price; let i = -1; line.forEach(([o, q]) => { if (q <= p) i = o; }); return i + 0.5; };
    const plain = vanilla() || !S.ship || (!S.sort && S.cards === 1), k = plain ? place : key;
    const top = [...gold.keys()], first = r => { const i = top.indexOf(r); return i < 0 ? 99 : i; };
    const want = list.map(r => [first(r), k(r), place(r), info.get(r)?.price || 0, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]).map(x => x[4]);
    if (want.every((r, i) => r === list[i])) return;
    watch.disconnect();
    const end = list[list.length - 1].nextSibling;
    want.forEach(r => body.insertBefore(r, end));
    watch.observe(body, { childList: true });
  }
  function bar() {
    const table = $('#table');
    let el = $('#cm-bar');
    if (!table || !S.ship || KIND === 'shop' || !rows().length || showsPost(rows()[0])) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'cm-bar'; el.innerHTML = '<div class="cm-load"></div><div class="cm-wish"></div>'; table.prepend(el); }
    // loading more, always at hand and not only at the end of the list
    const raw = S.vanilla, n = (raw ? own() : rows()).length, more = moreButton(), mine = busy && busy.what === 'load';
    CM.put(el.firstElementChild, mine ? `<span role="status"><i class="cm-spin"></i>${esc(busy.text)}</span><button type="button" data-enough>${busy.stop ? 'Stopping…' : 'Stop'}</button>`
      : `<span>${more ? `${n} offers loaded` : own().length < 300 ? `${n === 1 ? 'The only offer is' : `All ${n} offers are`} here` : `${n} offers loaded. Cardmarket's own list ends at 300`}</span>${more ? `<button type="button" data-load="1" ${busy ? 'disabled' : ''} title="The next 50 of Cardmarket's list, the cheapest cards first">+50 offers</button>${own().length < 250 ? `<button type="button" data-load="9" ${busy ? 'disabled' : ''} title="One step after the other up to 300, more does Cardmarket not show">Load all</button>` : ''}` : ''}`);
    el = el.lastElementChild;
    const D = dests(), many = D.length > 1, now = S.sort && D.includes(S.sort) ? S.sort : S.sort ? D[0] : 0, open = !!$('details[open]', el);
    const box = (id, name) => `<label><input type="checkbox" data-dest="${id}" ${D.includes(id) ? 'checked' : ''}>${CM.flag(POST.SHORT[id] === 'SLO' ? 'SI' : POST.SHORT[id])}${name}</label>`;
    const top = [...new Set([home || D[0], ...(POST.NEAR[home] || []), ...D])], back = document.activeElement && el.contains(document.activeElement) && document.activeElement.matches('[data-cards]');
    CM.put(el, `${raw ? '' : `<span>I want</span><select data-cards aria-label="How many copies">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<option value="${n}" ${S.cards === n ? 'selected' : ''}>${plural(n, 'card')}</option>`).join('')}</select><span>in</span><select data-cond aria-label="Worst condition">${WORST.map((n, i) => (i ? `<option value="${i}" ${S.minCond === i ? 'selected' : ''}>${i === 7 ? 'any condition' : i === 1 ? 'Mint' : `${n} or better`}</option>` : '')).reverse().join('')}</select><span>sent to</span>
      <details class="cm-drop" ${open ? 'open' : ''}><summary>${esc(words(D.map(d => POST.COUNTRIES[d])) || 'nowhere')}</summary><div>${top.map(id => box(id, POST.COUNTRIES[id])).join('')}<select data-more aria-label="Another country"><option value="">Another country…</option>${Object.entries(POST.COUNTRIES).filter(([id]) => !top.includes(+id)).sort((a, b) => (a[1] < b[1] ? -1 : 1)).map(([id, n]) => `<option value="${id}">${n}</option>`).join('')}</select></div></details>
      `}<span class="cm-by">Cheapest first by</span><span class="cm-sort" role="group" aria-label="Sort offers">${D.map(id => `<button type="button" data-sort="${id}" aria-pressed="${!raw && now === id}" class="${many ? 'cm-t' + tone(id) : ''}">card + post${many ? ` <i>${POST.SHORT[id]}</i>` : ''}</button>`).join('')}<button type="button" data-sort="0" aria-pressed="${!raw && !now}">card price</button><button type="button" data-vanilla aria-pressed="${raw}" title="The list just like Cardmarket shows it: its own order, no gold, no post and no versions. Only your languages still count.">Vanilla</button></span>`);
    if (back && !raw) $('[data-cards]', el).focus();
  }
  /* ---------- the best buy: as many copies as the bar says for the least money, post included ----------
     Worked out exactly (best.js) from the offers on the page, so sellers, languages, versions and conditions that are hidden
     never count, and it follows every change. Left out are sellers who do not ship there and those outside the EU whose import costs nobody can tell. */
  let gold = new Map(), packs = 0, deal = null; // gold: row -> copies to buy there; packs: number of packages picked by hand
  let busy = null, step = 0, before = null, quiet = false; // busy: offers are being loaded; step: grows with every page the search read; before: what it cost before the search; quiet: the search ended with an error or Stop
  const inCart = new Map(); // offers put in the cart from here
  const goal = () => (dests().includes(S.sort) ? S.sort : dests()[0]);
  const moreButton = () => { const b = $('#loadMoreButton'); return b && !b.disabled && b.offsetParent !== null ? b : null; };
  const own = () => rows().filter(r => !r.dataset.cmFound); // Cardmarket's list as it stands on the page; the others were found by the search
  function thaw() { if (deal && !deal.busy) deal = null; } // something was changed: work it out anew, also after filling the cart
  async function plansTo(to) {
    const by = new Map();
    for (const r of rows()) {
      const x = info.get(r), left = x.qty - (inCart.get(r.id) || 0);
      if (!x.from || !isFinite(x.price) || !visible(r) || r.classList.contains('cm-gone') || x.noPost || x.no || (x.customs && !x.vat) || left < 1) continue;
      const k = `${x.seller}|${x.from}`; if (!by.has(k)) by.set(k, { name: x.seller, from: x.from, offers: [] });
      const s = by.get(k); s.tracked = s.tracked || x.trackedOnly; s.offers.push({ id: r.id, price: x.price, qty: left, vat: x.vat, lot: x.lot });
    }
    await Promise.all([...by.values()].map(async s => { try { const t = await POST.tiers(s.from, to); s.tiers = s.tracked ? t.tracked : t.all; } catch (e) { /* no post known, no offer */ } }));
    const list = [...by.values()].filter(s => s.tiers && s.tiers.length), out = BEST.plans(list, S.cards);
    out.copies = CM.sum(list, s => CM.sum(s.offers, o => o.qty)); out.sellers = list;
    return out;
  }
  const cheapest = d => (d && d.list.length ? d.list[d.list.length - 1].cost : Infinity);
  async function bestBuy() { // -> row -> copies
    if (vanilla()) { deal = null; return new Map(); }
    if (deal && (deal.busy || deal.done)) return gold;
    if (!S.best || !S.ship || !['card', 'product'].includes(KIND) || !rows().length || showsPost(rows()[0])) { deal = null; return new Map(); }
    const at = step, count = rows().length, to = goal(), [list, ...others] = await Promise.all([to, ...dests().filter(d => d !== to)].map(async d => Object.assign(await plansTo(d), { to: d })));
    const now = deal = { to, list, others, n: S.cards, at, count, state: '', plan: list.find(p => p.packages === packs) || list[list.length - 1] };
    judge(now);
    return new Map(!now.plan ? [] : now.plan.parts.flatMap(p => [...p.take].map(([id, n]) => [document.getElementById(id), n])).filter(x => x[0]));
  }

  /* ---------- "Find the cheapest": could an offer that is not on the page beat it? ----------
     The list goes by the price of the card, so a dearer card with cheaper post can hide far down, and Cardmarket ends the
     list at 300. But only from some countries: the card there costs at least what the list has reached, plus their post.
     Those countries are asked for their 50 cheapest offers, a few at once, until none of them could win any more (best.js). */
  let hunter = null, hunted = '';
  const hunt = () => { const k = askUrl([]); if (!hunter || hunted !== k) { hunter = BEST.hunt(c => CMO.share(POST.COUNTRIES[c])); hunted = k; } return hunter; }; // other languages or another condition: nothing is known again
  function askUrl(countries) { // this page with the filter for these countries, and with my languages and condition
    let u = new URL(location.href); u.hash = '';
    if (!u.searchParams.has('language') && !EVERY && CM.game() === 'OnePiece') u = new URL(mine(u.href));
    const cond = Math.min(S.minCond, +u.searchParams.get('minCondition') || 7); if (cond < 7) u.searchParams.set('minCondition', cond);
    u.searchParams.set('sellerCountry', countries.join(','));
    return u.href.replace(/%2C/gi, ',');
  }
  const tables = new Map(), chosen = (new URLSearchParams(location.search).get('sellerCountry') || '').split(',').map(Number).filter(Boolean); // chosen: only these countries, by Cardmarket's own filter
  const lands = to => { // what post costs from everywhere to one country
    if (!tables.has(to)) { const p = POST.table(to).then(t => Object.fromEntries(Object.entries(t).map(([name, x]) => [POST.idOf(name), x.all]))); tables.set(to, p); p.catch(() => tables.delete(to)); }
    return tables.get(to);
  };
  // state: all = every offer is here, best = nothing can beat it, open = some countries still could, limit = they could, but Cardmarket shows no more of their offers
  async function judge(d) {
    const list = own().map(r => [+r.dataset.cmOrder, info.get(r).price]).sort((a, b) => a[0] - b[0]).map(x => x[1]), end = !moreButton() && list.length < 300;
    if (end) d.state = 'all';
    else {
      let post; try { post = await lands(d.to); } catch (e) { d.state = 'post'; }
      if (post) {
        const no = new Set(rows().map(r => info.get(r)).filter(x => x.customs && !x.vat).map(x => x.from)), from = Object.fromEntries(Object.entries(post).filter(([c]) => !no.has(+c) && (!chosen.length || chosen.includes(+c))));
        const x = hunt().next(d.list, d.n, from, BEST.floor(list) || 0, d.list.sellers); d.open = x.open; d.ask = x.ask; d.low = x.low; d.state = !x.open.length ? 'best' : x.ask.length ? 'open' : 'limit';
      }
    }
    if (d === deal) { panel(); byItself(); }
  }
  const until = async (f, ms) => { for (let t = 0; t < ms && !(busy && busy.stop); t += 120) { if (f()) return true; await CMC.sleep(120); } return !!f(); };
  const settled = () => until(() => !S.best || vanilla() || (deal && deal.at === step && deal.count === rows().length && deal.state), 20000); // the best buy is worked out with everything that is here
  const places = l => (l.length < 4 ? words(l.map(c => POST.COUNTRIES[c])) : `${l.slice(0, 2).map(c => POST.COUNTRIES[c]).join(', ')} and ${l.length - 2} more countries`);
  // rows from another page of the same card join the list; Cardmarket's own functions prepare them like the ones of "Show more"
  function take(page, ask) {
    const there = new Set(rows().map(r => r.id)), all = $$('.article-row', page).filter(r => r.id && $('a[href*="/Users/"]', r));
    hunt().got(ask, all.map(r => readRow(r).price), all.length < 50 || !$('#loadMoreButton', page));
    const fresh = all.filter(r => !there.has(r.id)).map(r => { const n = document.importNode(r, true); n.dataset.cmFound = '1'; return n; });
    step++; body.append(...fresh);
    const forms = fresh.flatMap(r => $$('form[data-ajax-action]', r)); let ready = false;
    try { fresh.forEach(r => W.Init.init(r)); if (W.initAmountInputEventListeners) W.initAmountInputEventListeners(); ready = forms.every(f => W.jQuery(f).data('ajax-initialized')); } catch (e) { /* see below */ }
    if (!ready) forms.forEach(f => { const b = $('[type="submit"]', f); if (b) { b.disabled = true; b.title = 'Open the shop of this seller to buy it'; } }); // otherwise a click would leave the page
    refresh();
  }
  async function search() {
    if (busy || !S.best || vanilla()) return;
    const me = busy = { what: 'search', stop: false, text: 'Working it out', pages: 0 }, was = cheapest(deal), n = S.cards, to = goal(); let note = '';
    CMC.begin(); CMC.history.set(CM.load('cmo3:opened', [])); bar(); panel();
    try {
      while (me.pages < 15) {
        await settled(); const d = deal; if (me.stop || !d || d.state !== 'open' || d.busy || d.done) break;
        me.text = `Asking ${places(d.ask)}`; panel();
        const page = await CMC.page(askUrl(d.ask)); me.pages++; take(page, d.ask);
      }
    } catch (e) { if (e.code !== 'stopped') note = e.message.replace(' Everything found so far is kept.', ''); }
    CM.save('cmo3:opened', CMC.history.get());
    quiet = me.stop || !!note; busy = null; if (deal) { deal.said = note; before = { cost: was, n, to, pages: me.pages }; }
    bar(); panel();
  }
  // Special settings, "Find the cheapest by itself": only in a tab somebody looks at, and not when many pages were opened lately
  let soon = 0;
  function byItself() {
    clearTimeout(soon); if (!S.auto || busy || quiet || only || !deal || deal.state !== 'open') return;
    soon = setTimeout(() => { CMC.history.set(CM.load('cmo3:opened', [])); if (!busy && deal && deal.state === 'open' && !deal.busy && !deal.done && document.visibilityState === 'visible' && CMC.left() > 60) search(); }, 600);
  }
  document.addEventListener('visibilitychange', byItself);
  // "+50 offers" and "Load all": Cardmarket's own "Show more results" button, pressed from up here
  async function load(steps) {
    if (busy) return;
    const me = busy = { what: 'load', stop: false, text: '' }; let note = '';
    for (let b; steps-- > 0 && !me.stop && (b = moreButton());) {
      const had = own().length; me.text = `Loading offers ${had + 1} to ${had + 50}…`; bar(); panel(); b.click();
      if (!await until(() => own().length > had, 20000)) { if (!me.stop) note = 'Cardmarket sent no more offers. Try again in a minute.'; break; }
      await settled(); if (steps > 0 && moreButton()) await until(() => false, 1200 + Math.random() * 1000);
    }
    busy = null; if (deal && note) deal.said = note; bar(); panel(); byItself();
  }

  function paint(next) { // -> the rows where something changed
    const changed = rows().filter(r => (gold.get(r) || 0) !== (next.get(r) || 0)); gold = next;
    rows().forEach(r => {
      const n = gold.get(r) || 0; let b = $('.cm-take', r); r.classList.toggle('cm-gold', n > 0);
      if (!n) { if (b) b.remove(); return; }
      if (!b) { b = document.createElement('span'); b.className = 'cm-take'; ($('.col-offer', r) || r).prepend(b); }
      CM.put(b, inCart.has(r.id) ? 'in your cart' : `buy ${n}`);
    });
    return changed;
  }
  // how sure is it? The search, what it is doing, or what came out
  function verdict(d) {
    if (d.done || d.busy) return '';
    if (busy && busy.what === 'search') return `<div class="cm-bbq wait" role="status"><i class="cm-spin"></i><p><b>${esc(busy.text)}</b><small>${busy.pages ? `${plural(busy.pages, 'page')} read` : 'their 50 cheapest offers'}</small></p><button type="button" data-enough>${busy.stop ? 'Stopping…' : 'Stop'}</button></div>`;
    const p = only && CAT.loaded && CAT.product(only); if (p) return `<a class="cm-bbq" href="${esc(mine(CAT.link(p)))}"><b>Check this version alone</b><small>opens its own page</small></a>`;
    const got = before && before.n === d.n && before.to === d.to && before.cost - cheapest(d) > 0.004 ? `${eur(before.cost)} before the search` : '', sure = (small, tip) => `<div class="cm-bbq sure" title="${esc(tip)}"><i>✓</i><p><b>Nothing beats this</b><small>${small}</small></p></div>`;
    if (d.state === 'all') return d.plan ? sure(`all ${plural(d.count, 'offer')} are on this page`, 'Every offer in your languages and condition is loaded, and no way to buy this many costs less, post included.') : '';
    if (d.state === 'best') return d.plan ? sure(got || 'on all of Cardmarket, in your languages', 'Every offer that is not on this page costs too much with its post to beat this. In your languages and condition.') : '';
    if (d.state === 'open') return `<button type="button" class="cm-bbq" data-search ${busy ? 'disabled' : ''} title="Asks these countries for their cheapest offers, a few at once. Usually 1 or 2 more Cardmarket pages, sometimes up to 5."><b>${d.plan ? 'Find the cheapest' : 'Find more copies'}</b><small>${d.plan ? `${plural(d.open.length, 'country', 'countries')} could still beat this` : `${plural(d.open.length, 'country', 'countries')} not asked yet`}</small></button>`;
    return d.state === 'limit' ? `<div class="cm-bbq"><p><b>Cheapest found${got ? `, ${got}` : ''}</b><small>${d.plan ? `at most ${eur(cheapest(d) - d.low)} less is possible, from ${esc(places(d.open))}` : `${esc(places(d.open))}: Cardmarket does not show every offer`}</small></p></div>` : '';
  }
  function panel() {
    const at = $('#cm-bar'); let el = $('#cm-best');
    if (!deal || !at || !S.best) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('section'); el.id = 'cm-best'; el.setAttribute('aria-label', 'Best buy'); at.after(el); }
    const { to, list, others, plan, n } = deal, where = esc(POST.COUNTRIES[to]), said = deal.said ? `<p class="cm-bbx" role="alert">${esc(deal.said)}</p>` : '';
    if (!plan) { CM.put(el, `<div><p><b>${deal.state === 'all' ? `Only ${plural(list.copies, 'copy', 'copies')} on sale that can go to ${where}` : `These offers have only ${plural(list.copies, 'copy', 'copies')} for ${where}`}, you want ${n}.</b></p><div class="cm-bba">${verdict(deal)}</div></div>${said}`); return; }
    const from = plural(plan.packages, 'seller'), cost = p => eur(p.cost), last = list[list.length - 1], got = CM.sum(plan.parts, p => CM.sum([...p.take.values()])), row = id => info.get(document.getElementById(id)) || {};
    // what sellers wrote and one should know before buying
    const says = plan.parts.map(p => { const l = [...p.take.keys()].map(row), four = l.find(x => x.lot > 1), least = Math.max(0, ...l.map(x => x.min || 0)), extra = CM.sum([...p.take.values()]) - p.n; return extra > 0 && four ? `${p.seller.name} only sells ${four.lot} at once, so you get ${extra} more than you want. It is still the cheapest way.` : least > p.cards + 0.004 ? `${p.seller.name} asks for an order of at least ${eur(least)}: "${l.find(x => x.min === least).note}"` : ''; }).filter(Boolean);
    const cards = plan.parts.flatMap(p => [...p.take].map(([id, k], i) => { const x = info.get(document.getElementById(id)) || {}; return `<button type="button" data-row="${esc(id)}" title="${esc(`${k} × ${eur(x.price)}${i ? '' : ` + ${eur(p.post)} post (${p.method.name})`}. Click to see the offer.`)}"><b>${k} ×</b> ${esc(p.seller.name)}${x.cond > 2 ? ` <em>${WORST[x.cond]}</em>` : ''} ${i ? '' : `<i>${eur(p.cost)}</i>`}</button>`; })).join('');
    const button = deal.done ? `<a class="cm-bbgo" href="${CM.site()}/ShoppingCart"><b>Open my cart</b><small>${plural(got, 'card')} from ${from} added</small></a>` : deal.busy ? `<p class="cm-bbgo wait" role="status"><b>${esc(deal.busy)}</b><small>Please wait a moment</small></p>` : `<button type="button" class="cm-bbgo" data-fill><b>Put ${got === 1 ? 'it' : `these ${got}`} in my cart</b><small>from ${from}. Does not pay.</small></button>`;
    const near = list.filter(p => p === plan || p === last || p.cost <= Math.max(last.cost * 1.35, last.cost + 1.5)); // twice the price for one letter less is no choice
    const fewer = near.length > 1 && !deal.done && !deal.busy ? `<span>Fewer packages?</span>${near.slice().reverse().map(p => `<button type="button" class="cm-bbp" data-packs="${p.packages}" aria-pressed="${p === plan}">${plural(p.packages, 'package')} <b>${cost(p)}</b>${p === last ? '' : ` <small>+${eur(p.cost - last.cost)}</small>`}</button>`).join('')}` : '';
    const else1 = !deal.done && !deal.busy ? others.filter(o => o.length).map(o => `<button type="button" class="cm-bbp cm-t${tone(o.to)}" data-sort="${o.to}">sent to ${esc(POST.COUNTRIES[o.to])} <b>${cost(o[o.length - 1])}</b></button>`).join('') : '';
    const self = deal.done || deal.busy ? '' : `<button type="button" class="cm-switch" role="switch" aria-checked="${S.auto}" data-auto title="Searches every card page you open right away. Costs 1 or 2 more Cardmarket pages per card, sometimes up to 5."><i></i><span>Find it by itself on every card</span></button>`;
    CM.put(el, `<div><p>Best buy for ${plural(n, 'card')} <strong>${cost(plan)}</strong> <span>with post to ${where}, from ${from}</span></p><div class="cm-bba">${verdict(deal)}${button}</div></div><div class="cm-bbs">${cards}${self}</div>
      ${says.map(t => `<p class="cm-bbl">${esc(t)}</p>`).join('')}${said}<div class="cm-bbf">${fewer}${else1}</div>`);
  }
  /* Puts the gold offers in the Cardmarket cart: the amount box is set and the row's own cart button pressed, one after the
     other. The little number on the cart has to grow each time, otherwise it stops and says so. */
  async function fill() {
    const d = deal; if (!d || d.busy || d.done) return;
    if (busy) { busy.stop = true; CMC.stop(); }
    const list = [...gold]; let k = 0; d.said = '';
    for (const [row, n] of list) {
      const x = info.get(row), s = $('select[name^="amount["]', row), b = $('.actions-container form[data-ajax-action*="ShoppingCart_Add"] [type="submit"]', row), had = CMC.cartCount(document);
      if (inCart.has(row.id)) { k++; continue; }
      d.busy = `${++k} of ${list.length}: ${n} from ${x.seller}`; panel();
      let ok = false;
      if (b && had !== null) {
        if (s && +s.value !== n) { s._byUs = true; s.value = String(n); s.dispatchEvent(new Event('change', { bubbles: true })); s._byUs = false; }
        b.click();
        for (let t = 0; t < 12000 && !ok; t += 200) { await CMC.sleep(200); const c = CMC.cartCount(document); ok = c !== null && c >= had + n; }
      }
      if (!ok) { d.busy = ''; d.said = `Cardmarket did not confirm the ${plural(n, 'card')} from ${x.seller}${k > 1 ? `, the ones before are in your cart` : ''}. Look at your cart before you try again.`; panel(); return; }
      inCart.set(row.id, n); paint(gold); await CMC.sleep(900 + Math.random() * 700);
    }
    d.busy = ''; d.done = true; panel(); if (S.vanilla) { amounts(); refresh(); } // Vanilla was pressed meanwhile
  }

  // under the list: what is hidden, and a way to get a full list of 50 useful offers
  function note() {
    if (!body) return;
    const off = rows().filter(r => hidden(info.get(r)?.lang || langOf(r))), n = { post: 0, sales: 0, cond: 0 }; rows().forEach(r => { const x = info.get(r); if (x && x.why && visible(r)) n[x.why]++; });
    let el = $('#cm-note');
    if (!off.length && !n.post && !n.sales && !n.cond) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'cm-note'; body.after(el); }
    const kinds = [...new Set(off.map(r => CM.SWITCHES.find(s => s[0].includes(info.get(r)?.lang))?.[1]).filter(Boolean))], mine = CM.game() === 'OnePiece' && KIND && KIND !== 'shop' && off.length && $('#loadMoreButton');
    CM.put(el, `${off.length ? `${plural(off.length, 'offer')} hidden: ${esc(words(kinds))}.` : ''}${n.post ? ` ${plural(n.post, 'seller')} hidden who ${n.post === 1 ? 'does' : 'do'} not ship to ${esc(POST.COUNTRIES[home] || 'you')}.` : ''}${n.sales ? ` ${plural(n.sales, 'offer')} hidden from sellers with fewer than ${S.minSales} sales.` : ''}${n.cond ? ` ${plural(n.cond, 'offer')} hidden below ${WORST[S.minCond]}.` : ''}${mine ? ` <button type="button" data-mine>Fill the list with my languages<small>loads this page once more</small></button>` : ''}`);
  }

  // no offer at all in my languages (a card that is only sold in Japanese, say): say so instead of leaving an empty page
  function nothing() {
    const main = $('#mainContent') || $('main'); if (!main || !byUs) return;
    let el = $('#cm-note'); if (!el) { el = document.createElement('div'); el.id = 'cm-note'; el.className = 'big'; ($('#cm-strip') || $('#filter', main) || main.lastElementChild).after(el); }
    const u = new URL(location.href); u.searchParams.delete('language');
    CM.put(el, `Nobody offers this ${KIND === 'card' ? 'card' : 'version'} in your languages right now. ${esc(words(CM.hiddenNames()))} ${CM.hiddenNames().length === 1 ? 'is' : 'are'} switched off. <button type="button" data-every>Show the offers in every language<small>only on this page, only this once</small></button>`);
    $('[data-every]', el).onclick = () => { sessionStorage.setItem('cm:every', u.pathname); location.href = u.href; };
  }

  /* ---------- offers in my languages from the start ---------- */
  const LISTS = /^\/\w+\/\w+\/(?:Cards\/[^/]+|Products\/Singles\/[^/]+\/[^/]+)\/?$/;
  function mine(url) { // the same page, but Cardmarket itself leaves out the other languages
    const u = new URL(url, location.href), one = /\/OnePiece\//.test(u.pathname);
    const ids = CM.shownLangs().filter(l => !one || [1, 2, 6, 7, 10, 11].includes(l)); // the languages One Piece is sold in
    if (!S.hide.length || !ids.length) u.searchParams.delete('language'); else u.searchParams.set('language', ids.join(','));
    return u.href.replace(/%2C/gi, ',');
  }
  function aim(e) { // just before a link is used
    const a = CM.member && S.askMine && S.hide.length && CM.game() === 'OnePiece' && e.target.closest && e.target.closest('a[href]');
    if (!a || a.origin !== location.origin || !LISTS.test(a.pathname) || (/[?&]language=/.test(a.search) && !a._mine)) return;
    a.href = mine(a.href); a._mine = true;
  }
  ['pointerdown', 'focusin'].forEach(t => document.addEventListener(t, aim, true));
  // a language was switched on, but this page was loaded without it (a filter set by hand on Cardmarket is left alone)
  const asked = new URLSearchParams(location.search).get('language'), byUs = !!asked && ['card', 'product'].includes(KIND) && asked === new URL(mine(location.href)).searchParams.get('language');
  const missing = () => byUs && CM.shownLangs().some(x => [1, 2, 6, 7, 10, 11].includes(x) && !asked.split(',').includes(String(x)));

  /* ---------- search results, sets, shops: whole products ---------- */
  // rows and tiles of products (not offers): Asian sets go while Japanese is off, versions get their colour
  function products() {
    if (KIND === 'card' || KIND === 'product' || /^(Wants|ShoppingCart|Orders|Stock|Account)/.test(PATH) || CM.game() !== 'OnePiece') return;
    const main = $('main'); if (!main) return;
    const boxes = new Map(); let off = 0; // one row or tile per product; the link with the name in it carries the label
    for (const a of $$('a[href*="/Products/Singles/"]', main)) {
      if (!LISTS.test(a.pathname) || a.closest('#cm-strip,.cm-root,.article-row')) continue;
      const box = a.closest('[id^="productRow"]') || a.closest('.card') || a.closest('tr') || a.closest('.table-body > *') || a.closest('.col');
      if (box && (!boxes.has(box) || !boxes.get(box).textContent.trim())) boxes.set(box, a);
    }
    for (const [box, a] of boxes) {
      const tile = $('.card-body', box), cell = box.classList.contains('card') && box.parentElement.children.length === 1 && /\bcol/.test(box.parentElement.className) ? box.parentElement : box;
      const id = +(box.id.match(/^productRow(\d+)$/) || [])[1] || productOf(box), p = CAT.loaded && CAT.product(id), slug = a.pathname.split('/')[5] || '';
      const sym = $('.expansion-symbol', box), asian = p ? CAT.isAsia(p) : /-(?:Non-English|Asia-Region[^/]*|Japanese)$/i.test(slug);
      if (p && sym) CAT.learn(p.set, tip(sym));
      cell.classList.toggle('cm-gone', asian && CM.asiaOff()); if (asian && CM.asiaOff()) { off++; continue; }
      if (!p || !S.versions) { $('.cm-ver', box)?.remove(); continue; }
      const l = CAT.label(p), cost = CAT.price(p); let el = $('.cm-ver', box);
      if (!el) { el = document.createElement('span'); el.className = 'cm-ver flat'; if (tile) tile.append(el); else a.after(el); }
      el.dataset.peek = p.id; el.style.setProperty('--cm-v', l.colour); CM.put(el, `<b>${esc(l.kind)}</b>${cost ? `<small>${tile ? 'usually ' : ''}${eur(cost)}</small>` : ''}`);
    }
    let el = $('#cm-note2');
    if (!off) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'cm-note2'; const last = [...boxes.keys()].pop(); (last.closest('.table') || last.closest('.row') || last.parentElement).after(el); }
    CM.put(el, `${plural(off, 'card')} from Asian sets hidden.`);
  }

  /* ---------- the cart: a last look before paying ---------- */
  function cart() {
    if (!/^ShoppingCart/.test(PATH)) return;
    const main = $('main'), bad = new Map();
    if (!main) return;
    $$('.cm-warn', main).forEach(e => e.remove());
    for (const e of $$('.icon', main)) {
      const t = tip(e), id = Object.keys(NAMES).find(k => NAMES[k].includes(t)), tr = e.closest('tr');
      if (!id || !hidden(id) || !tr || bad.has(tr)) continue;
      const n = +(tr.textContent.match(/(\d+)\s*[x×]/) || [0, 1])[1];
      bad.set(tr, [LANGS[id][0].replace(/^[ST]-/, ''), n]);
      const a = $('a[href*="/Products/"]', tr) || $('td', tr), w = document.createElement('span'); w.className = 'cm-warn'; w.textContent = LANGS[id][0].replace(/^[ST]-/, ''); if (a) a.after(' ', w);
    }
    // the version of every card in the cart, by its picture or its link
    if (CAT.loaded) for (const a of $$('a[href*="/Products/Singles/"]', main)) {
      const tr = a.closest('tr'), p = S.versions && tr && a.textContent.trim() && (CAT.product(productOf(tr)) || CAT.fromLink(a.getAttribute('href'), a.textContent)); let e = tr && $('.cm-ver', tr);
      if (!p) { if (e) e.remove(); continue; }
      const l = CAT.label(p); if (!e) { e = document.createElement('span'); e.className = 'cm-ver flat'; a.after(' ', e); }
      e.dataset.peek = p.id; e.style.setProperty('--cm-v', l.colour); CM.put(e, `<b>${esc(l.kind)}</b>${CAT.price(p) ? `<small>usually ${eur(CAT.price(p))}</small>` : ''}`);
    }
    let el = $('#cm-cart');
    const shown = [...bad].filter(([tr]) => tr.offsetParent !== null || !tr.closest('.d-none')), langs = [...new Set(shown.map(x => x[1][0]))], n = CM.sum(shown, x => x[1][1]);
    if (!n) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'cm-cart'; ($('.page-title-container', main) || main.firstElementChild).after(el); }
    CM.put(el, `<b>Careful: ${plural(n, 'card')} in this cart ${n === 1 ? 'is' : 'are'} ${esc(words(langs))}.</b> You have ${langs.length === 1 ? 'that language' : 'those languages'} switched off, so you probably do not want ${n === 1 ? 'it' : 'them'}. The rows are marked.`);
  }

  /* ---------- post steps on a seller's page and in the cart ---------- */
  const placeIn = box => { for (const e of $$('[title],[data-bs-original-title],[aria-label],[data-bs-title]', box)) { const t = tip(e), n = t.slice(t.lastIndexOf(':') + 1).trim(); if (t.length < 60 && country.has(n)) return country.get(n); } return 0; };
  const sellerFrom = () => { const main = $('main'); if (!main) return 0; readCountries(); return placeIn($('.page-title-container', main) || main) || placeIn(main); };
  async function shopSteps() {
    if (KIND !== 'shop' || !S.ship) { $('#cm-steps')?.remove(); return; }
    const main = $('main'), from = placeIn($('.page-title-container', main) || main) || placeIn(main); if (!from) return;
    const parts = await Promise.all(dests().map(async to => { try { return `<p class="cm-t${tone(to)}"><b>${esc(POST.COUNTRIES[to])}</b> ${esc(POST.explain(await POST.tiers(from, to)))}</p>`; } catch (e) { return ''; } }));
    let el = $('#cm-steps'); if (!el) { el = document.createElement('div'); el.id = 'cm-steps'; const at = $('#table') || $('.table', main) || (body && body.parentElement); if (!at) return; at.before(el); }
    CM.put(el, `<h3>Post from ${esc(POST.COUNTRIES[from])}</h3>${parts.join('')}`);
  }
  async function cartSteps() {
    if (!S.ship) return;
    for (const a of $$('main a[href*="/Users/"]')) {
      let box = a.parentElement; while (box && box.tagName !== 'MAIN' && !(box.querySelector('select') && /\d+\s+Articles?/i.test(box.textContent) && /Shipping/i.test(box.textContent))) box = box.parentElement;
      if (!box || box.tagName === 'MAIN' || box._cmSteps) continue;
      box._cmSteps = true;
      const bare = box.cloneNode(true); $$('.cm-ver,.cm-warn,.cm-room', bare).forEach(e => e.remove()); // only what Cardmarket wrote
      const text = bare.textContent.replace(/\s+/g, ' '), n = +(text.match(/(\d+)\s+Articles?/i) || [])[1], sums = [...text.matchAll(/(\d[\d.]*,\d{2})\s*€/g)].map(m => money(m[1])), value = sums[0], post = sums[1], from = placeIn(box);
      if (!n || !from || !isFinite(value)) continue;
      const to = home; if (!to) continue; let t; try { t = await POST.tiers(from, to); } catch (e) { continue; }
      const now = CMO.shipFor(t.all, n, value); if (!now || Math.abs(now.price - post) > 0.011) continue; // another method or another address was picked: better say nothing
      const s = POST.steps(t.all, value).find(x => x[0] >= n), next = s && CMO.shipFor(t.all, s[0] + 1, value), room = s ? s[0] - n : 0;
      const el = document.createElement('p'); el.className = 'cm-room';
      el.textContent = `${room ? `${plural(room, 'more card')} from this seller ${room === 1 ? 'fits' : 'fit'} at the same post.` : 'This letter is full.'}${next ? ` From card ${s[0] + 1} on it costs ${eur(next.price)}.` : ''}`;
      const at = [...box.querySelectorAll('*')].filter(e => !e.children.length && /^(Total|Gesamt|Totale?)$/i.test(e.textContent.trim())).map(e => { let p = e; while (p.parentElement && p.parentElement !== box && !/Contents|Inhalt|Contenu|Contenido|Contenuto/i.test(p.textContent)) p = p.parentElement; return p; })[0];
      (at || box).append(el);
    }
  }

  /* ---------- the big picture next to the mouse, for everything with data-peek ---------- */
  let peek = null, wait = 0, not = null; // not: the element that was just clicked, no picture for it until the mouse has left
  const noPeek = () => { clearTimeout(wait); if (peek) peek.hidden = true; };
  function showPeek(e) {
    const a = e.target.closest && e.target.closest('[data-peek]'), p = a && CAT.loaded && CAT.product(a.dataset.peek), key = a && (a.dataset.peek + (a.closest('[data-k]') || a).dataset.k);
    if (!p) { noPeek(); not = null; return; }
    if (key === not) return;
    not = null; clearTimeout(wait);
    if (peek && !peek.hidden) bigPicture(a, p); else wait = setTimeout(() => { if (a.isConnected) bigPicture(a, p); }, 220);
  }
  function bigPicture(a, p) {
    if (!peek) { peek = document.createElement('div'); peek.id = 'cm-peek'; document.body.append(peek); }
    const l = CAT.label(p);
    CM.put(peek, `<img class="cm-pic" src="${CAT.picture(p)}" alt=""><p style="--cm-v:${l.colour}"><b>${esc(l.kind)}</b> ${esc(l.set)}${l.v ? ` ${l.v}` : ''}<span>${CAT.price(p) ? `usually ${eur(CAT.price(p))}` : ''}</span></p>`);
    peek.hidden = false;
    // beside the quick search or the search panel of a want list, so it does not cover what one is comparing; else beside the card
    const r = a.getBoundingClientRect(), side = a.closest('#cm-find,.cm-find'), f = side ? side.getBoundingClientRect() : r, w = 300, h = 452;
    const left = f.right + 14 + w < innerWidth ? f.right + 14 : f.left - w - 14 > 8 ? f.left - w - 14 : r.right + 14 + w < innerWidth ? r.right + 14 : Math.max(8, r.left - w - 14);
    peek.style.left = `${left}px`; peek.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, r.top + r.height / 2 - h / 2))}px`;
  }

  /* ---------- keeping up ---------- */
  let queued = 0;
  function refresh() { clearTimeout(queued); queued = setTimeout(all, 20); }
  let runs = 0;
  async function all() {
    if (!body) { products(); cart(); if (/^ShoppingCart/.test(PATH)) cartSteps(); if (['card', 'product'].includes(KIND)) { strip(); nothing(); } return; }
    const run = ++runs, theirs = new Set(own().map(r => r.id));
    rows().forEach(r => { if (r.dataset.cmFound && theirs.has(r.id)) r.remove(); }); // "Show more" brought an offer the search had found before
    await Promise.all(rows().map(decorate)); if (run !== runs) return;
    const next = await bestBuy(); if (run !== runs) return;
    const changed = paint(next); changed.forEach(amount); await Promise.all(changed.map(decorate)); if (run !== runs) return;
    bar(); panel(); sort(); strip(); note(); products(); shopSteps();
  }
  function start() {
    home = CM.load('cm:home', 0) || POST.idOf(CM.load('cmo:dest', ''));
    readCountries();
    body = $('#table .table-body') || $('.article-row')?.parentElement;
    if (body && (!rows().length || PRIVATE)) body = null;
    if (body) {
      watch = new MutationObserver(recs => { if (recs.some(r => [...r.addedNodes].some(n => n.nodeType === 1 && n.classList.contains('article-row') && !info.has(n)))) refresh(); });
      watch.observe(body, { childList: true });
    }
    // set names as Cardmarket writes them, seen on the way
    if (CM.game() === 'OnePiece') $$('input[name^="idExpansion["]').forEach(i => { const l = $(`label[for="${CSS.escape(i.id)}"]`), id = +(i.name.match(/\[(\d+)\]/) || [])[1]; const n = l && (l.querySelector(':scope > span:last-child') || l); if (n && id) CAT.learn(id, n.textContent.trim()); });
    all();
    if (CM.game() === 'OnePiece' && (S.versions || S.strip) && (KIND || $('main a[href*="/Products/Singles/"]')) && !/^(Stock|Orders|Account|Wants)/.test(PATH)) CAT.ready().then(() => { CAT.onRenew(refresh); refresh(); }, e => console.warn('cardmarket script:', e.message));
    document.addEventListener('mouseover', showPeek);
    document.addEventListener('scroll', noPeek, { passive: true, capture: true });
    document.addEventListener('pointerdown', e => { const a = e.target.closest && e.target.closest('[data-peek]'); not = a ? a.dataset.peek + (a.closest('[data-k]') || a).dataset.k : null; noPeek(); }, true);
    document.addEventListener('change', e => {
      const t = e.target;
      if (t.matches('#cm-bar [data-cards]')) { rows().forEach(r => { delete r.dataset.cmAmount; }); CM.set({ cards: +t.value }); return; }
      if (t.matches('#cm-bar [data-cond]')) { CM.set({ minCond: +t.value }); return; }
      if (t.matches('#cm-bar [data-dest]')) { const id = +t.dataset.dest, d = t.checked ? [...dests(), id] : dests().filter(x => x !== id); CM.set({ dests: d, sort: d.includes(S.sort) || !S.sort ? S.sort : d[0] || -1 }); return; }
      if (t.matches('#cm-bar [data-more]')) { if (t.value) CM.set({ dests: [...dests(), +t.value] }); return; }
      const row = t.matches('select[name^="amount["]') && t.closest('.article-row');
      if (row && body && body.contains(row) && !t._byUs) { row.dataset.cmAmount = t.value; decorate(row); }
    });
    document.addEventListener('click', e => {
      const b = e.target.closest && e.target.closest('#cm-bar button,#cm-strip [data-only],#cm-note [data-mine],#cm-best button');
      $$('.cm-drop[open]').forEach(d => { if (!e.composedPath().includes(d)) d.open = false; });
      if (!b) return;
      if (b.dataset.sort !== undefined) CM.set({ sort: +b.dataset.sort, vanilla: false });
      else if (b.dataset.vanilla !== undefined) CM.set({ vanilla: true });
      else if (b.dataset.packs) { packs = +b.dataset.packs; thaw(); refresh(); }
      else if (b.dataset.row) { const r = document.getElementById(b.dataset.row); if (r) { r.scrollIntoView({ block: 'center', behavior: 'smooth' }); r.classList.add('cm-flash'); setTimeout(() => r.classList.remove('cm-flash'), 1300); } }
      else if (b.dataset.fill !== undefined) fill();
      else if (b.dataset.search !== undefined) search();
      else if (b.dataset.load) load(+b.dataset.load);
      else if (b.dataset.auto !== undefined) { quiet = false; CM.set({ auto: !S.auto }); }
      else if (b.dataset.enough !== undefined) { if (busy) { busy.stop = true; CMC.stop(); } bar(); panel(); }
      else if (b.dataset.only) { only = only === +b.dataset.only ? 0 : +b.dataset.only; thaw(); refresh(); }
      else location.href = mine(location.href);
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') $$('.cm-drop[open]').forEach(d => { d.open = false; }); });
  }
  // the cart button should take as many cards as the bar says
  function amount(r) { const s = $('select[name^="amount["]', r), n = vanilla() ? +(s && ([...s.options].find(o => o.defaultSelected) || s.options[0]) || {}).value : gold.get(r) || (info.has(r) ? sold(info.get(r), S.cards) : 1); if (s && !r.dataset.cmAmount && +s.value !== n && [...s.options].some(o => +o.value === n)) { s._byUs = true; s.value = String(n); s.dispatchEvent(new Event('change', { bubbles: true })); s._byUs = false; } }
  const amounts = () => rows().forEach(amount);
  CM.on(['auto'], () => { panel(); byItself(); });
  CM.on(['vanilla'], () => { only = 0; if (S.vanilla && busy && busy.what === 'search') { busy.stop = true; CMC.stop(); } thaw(); amounts(); refresh(); });
  CM.on(['ship', 'best', 'cards', 'dests', 'sort', 'versions', 'strip', 'near', 'noPost', 'minSales', 'minCond', 'asiaSets'], ch => { if (ch.includes('cards') || ch.includes('dests')) packs = 0; thaw(); if (ch.includes('cards')) amounts(); refresh(); });
  CM.on(['hide'], () => { if (missing()) setTimeout(() => { if (missing()) location.replace(mine(location.href)); }, 900); });
  CM.ready(start);
  return { mine, langOf, refresh, sellerFrom, dests };
})();
/* Own pages inside Cardmarket's frame (optimizer, want lists, special settings), the buttons in the header, and the
   quick language menu on its right side. */
const PAGES = (() => {
  const { $, $$, S, esc, plural, words } = CM;

  /* ---------- router: a page is shown instead of the content of <main>, which stays as it is underneath ---------- */
  const routes = []; let now = null;
  // route: { name, when(): is it this page?, title, mount(box), unmount() }
  function add(route) { routes.push(route); }
  function go() {
    const main = $('main'), next = main ? routes.find(r => r.when()) || null : null;
    if (next === now) return;
    if (now) { if (now.unmount) now.unmount(); $('.cm-root', main)?.remove(); main.classList.remove('cm-taken'); if (now.was) document.title = now.was; }
    document.documentElement.classList.toggle('cm-own', !!next); if (now && !next) setTimeout(() => dispatchEvent(new Event('resize')), 0); // banners and carousels measure themselves again
    now = next;
    if (!now) return;
    const box = document.createElement('div'); box.className = 'cm-root'; box.id = now.id || 'cm-page';
    now.was = document.title; main.classList.add('cm-taken'); main.prepend(box);
    document.title = `${now.title} | Cardmarket`;
    now.mount(box);
    scrollTo(0, 0);
  }

  /* ---------- buttons in the header ---------- */
  const ICONS = {
    lists: '<path d="M7 9.500h14v18H7z"/><path d="M11 9.500v-4h14v18h-4"/><path d="M10.500 15h7M10.500 19h7M10.500 23h4"/>',
    settings: '<path d="M4 9h10M20 9h8M4 16h4M14 16h14M4 23h13M23 23h5"/><circle cx="17" cy="9" r="2.800"/><circle cx="11" cy="16" r="2.800"/><circle cx="20" cy="23" r="2.800"/>',
  };
  function button(id, icon, top, below, href, title, click) {
    const cart = $('header a[href*="ShoppingCart"]'), li = document.createElement('li');
    if (!cart || document.getElementById(id)) return;
    li.id = id; li.className = cart.parentElement.className;
    li.innerHTML = `<a class="${esc(cart.className)}" href="${esc(href)}" title="${esc(title)}"><svg viewBox="0 0 32 32" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${ICONS[icon]}</svg><div class="line-height115 ms-md-2"><span class="d-none d-xl-block">${top}</span><span class="text-nowrap d-none d-sm-block small text-muted">${below}</span></div></a>`;
    li.addEventListener('click', e => { if (click && !e.ctrlKey && !e.metaKey && e.button === 0) { e.preventDefault(); click(); } });
    [cart.parentElement, $('#cmo-nav'), $('#cm-nav-lists')].filter(Boolean).pop().after(li);
  }

  /* ---------- not logged in: all of it is locked, this is the only thing one sees ---------- */
  function locked() {
    const at = $('#HamburgerMenu') || $('header nav.navbar'); if (!at || $('#cm-lock')) return;
    const el = document.createElement('button'); el.id = 'cm-lock'; el.type = 'button'; el.title = 'Cardmarket Optimizer v2 is locked until you log in to Cardmarket. Nothing on this page was changed.';
    el.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M5 11h14v9H5z"/><path d="M8 11V8a4 4 0 0 1 8 0v3M12 14.500v2"/></svg><b>Log in to use Optimizer v2</b>';
    el.addEventListener('click', () => { // to Cardmarket's own login, whichever this page has
      const seen = e => e.getClientRects().length > 0, pass = $$('input[type="password"]').find(seen), name = pass && pass.form && [...pass.form.elements].find(e => /^(text|email)$/.test(e.type) && seen(e)), link = $$('a[href*="/Login"]').find(seen);
      if (pass) (name || pass).focus(); else if (link) link.click(); else scrollTo(0, 0);
    });
    at.prepend(el);
  }

  /* ---------- quick language menu ---------- */
  const EYE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 12s3.500-6 9-6 9 6 9 6-3.500 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.600"/><path class="cut" d="M4 20 20 4"/></svg>';
  let more = false;
  const toggle = (attr, on, text) => `<button type="button" class="cm-switch" role="switch" aria-checked="${on}" ${attr}><i></i><span>${text}</span></button>`;
  function quick() {
    const at = $('#HamburgerMenu') || $('header nav.navbar');
    if (!at) return;
    let el = $('#cm-quick');
    if (!el) {
      el = document.createElement('div'); el.id = 'cm-quick';
      el.innerHTML = '<button type="button" class="cm-qbtn" aria-expanded="false" aria-haspopup="true"></button><div class="cm-qmenu" hidden></div>';
      at.prepend(el);
      el.firstElementChild.addEventListener('click', () => open(el.lastElementChild.hidden));
      el.lastElementChild.addEventListener('click', e => {
        const s = e.target.closest('[data-lang]');
        if (s) { const sw = CM.SWITCHES[+s.dataset.lang]; CM.flip(sw[0], !CM.isOff(sw)); }
        else if (e.target.closest('[data-more]')) { more = !more; quick(); }
        else if (e.target.closest('[data-all]')) { e.preventDefault(); open(false); location.hash = '#special-settings'; }
      });
      document.addEventListener('click', e => { if (!e.composedPath().includes(el)) open(false); }); // a clicked switch is drawn anew and no longer inside
      document.addEventListener('keydown', e => { if (e.key === 'Escape' && !el.lastElementChild.hidden) { open(false); el.firstElementChild.focus(); } });
    }
    const off = CM.SWITCHES.filter(CM.isOff), btn = el.firstElementChild;
    CM.put(btn, `${EYE}${off.length ? off.slice(0, 5).map(s => CM.flag(s[0][0], 'off')).join('') : ''}<b>${off.length ? `${off.length > 5 ? `+${off.length - 5} ` : ''}hidden` : 'All languages'}</b>`);
    btn.classList.toggle('none', !off.length); btn.title = off.length ? `${words(off.map(s => s[1]))} cards are hidden everywhere. Click to change.` : 'Cards in every language are shown. Click to change.';
    const row = (s, i) => `<li>${CM.flag(s[0][0])}<b>${s[1]}</b>${toggle(`data-lang="${i}" aria-label="Show ${s[1]} cards"`, !CM.isOff(s), CM.isOff(s) ? 'hidden' : 'shown')}</li>`;
    CM.put(el.lastElementChild, `<h3>Card languages</h3><p>Hidden ones never show up, on any Cardmarket page. It stays like this until you change it.</p>
      <ul>${CM.SWITCHES.slice(0, CM.MAIN).map(row).join('')}</ul>
      <button type="button" class="cm-link" data-more aria-expanded="${more}">${more ? 'Fewer languages' : 'Languages of other games'}</button>${more ? `<ul>${CM.SWITCHES.slice(CM.MAIN).map((s, i) => row(s, i + CM.MAIN)).join('')}</ul>` : ''}
      <a href="#special-settings" class="cm-all" data-all>All special settings</a>`);
  }
  function open(on) { const el = $('#cm-quick'); if (!el) return; el.lastElementChild.hidden = !on; el.firstElementChild.setAttribute('aria-expanded', String(!!on)); }

  /* ---------- special settings ---------- */
  const COND = ['', 'Mint', 'Near Mint', 'Excellent', 'Good', 'Light Played', 'Played', 'Poor'];
  const sw = (key, title, text) => `<div class="cm-set"><div><b id="cm-l-${key}">${title}</b><p>${text}</p></div>${toggle(`data-key="${key}" aria-labelledby="cm-l-${key}"`, !!S[key], S[key] ? 'on' : 'off')}</div>`;
  const pick = (key, title, text, list) => `<div class="cm-set"><div><label for="cm-s-${key}"><b>${title}</b></label><p>${text}</p></div><select id="cm-s-${key}" data-key="${key}">${list.map(([v, n]) => `<option value="${esc(v)}" ${String(S[key]) === String(v) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>`;
  const SECTIONS = {
    languages: ['Card languages', () => `<p class="cm-lead">What is off never shows up: not in offer lists, not in the optimizer, not when you add cards to a want list. In your cart such cards get a warning.</p>
      <div class="cm-langs">${CM.SWITCHES.map((s, i) => `<div>${CM.flag(s[0][0])}<b>${s[1]}</b>${toggle(`data-lang="${i}" aria-label="Show ${s[1]} cards"`, !CM.isOff(s), CM.isOff(s) ? 'hidden' : 'shown')}</div>`).join('')}</div>
      ${sw('asiaSets', 'Leave out whole Asian sets', 'While Japanese is off, sets like "OP14-JP" and "(Asia Region Legal)" also vanish from search results, set pages and version lists.')}
      ${sw('askMine', 'Ask Cardmarket for my languages', 'Opens card pages with your languages already chosen, so all 50 offers of the first page are useful. Without it the others are only hidden and a list can look short.')}`],
    post: ['Offers and post', () => `${sw('ship', 'Show post under every price', 'Like Cardmarket does on boosters. The bar above the offers sets for how many cards, to which countries, and what the list is sorted by. "Vanilla" there shows the list just like Cardmarket does.')}
      ${sw('best', 'Mark the best buy in gold', 'Works out the cheapest way to get as many copies as the bar says, post included, from one seller or several. Those offers come first in the list.')}
      ${sw('auto', 'Find the cheapest by itself', 'A list only shows the 50 cheapest cards, but a dearer card with cheaper post can win. "Find the cheapest" in the gold box asks every country that could still beat the best buy. With this on it does so on every card page you look at. Costs 1 or 2 more Cardmarket pages per card, sometimes up to 5.')}
      ${pick('noPost', 'Sellers who do not ship to you', 'Cardmarket marks them with a grey cart. With a second country in the bar they always stay, because they might ship there.', [['show', 'Show them like all others'], ['dim', 'Show them faded'], ['hide', 'Hide them']])}
      ${pick('minSales', 'Sellers without much history', 'Hides offers of sellers with fewer sales than this. New sellers are not bad, only harder to judge.', [[0, 'Show all sellers'], ...[5, 10, 25, 50, 100, 500].map(n => [n, `At least ${n} sales`])])}
      ${pick('minCond', 'Worst condition to show', 'Offers below it are hidden in every list. Your want lists and the optimizer keep their own condition.', COND.map((n, i) => [i, i === 7 ? 'Show every condition' : n]).slice(1).reverse())}`],
    versions: ['Versions of a card', () => `${sw('versions', 'Show which version an offer really is', 'Cardmarket\'s "all offers" page mixes every version of a card under one picture. This puts the right picture, name and colour on each offer.')}
      ${sw('strip', 'All versions on top of a card page', 'With the price each one usually goes for. English ones first.')}
      ${pick('near', 'Point out alt arts that cost at most', 'more than the plain card. They get a mark in the version list, in the search and in your want lists.', [[0.2, '0,20 €'], [0.5, '0,50 €'], [1, '1 €'], [2, '2 €'], [5, '5 €'], [10, '10 €']])}`],
    search: ['Search', () => `${sw('find', 'Quick card search', 'Type in Cardmarket\'s search box and see cards, all their versions and prices at once, without loading a page. Press / to jump into the box, and Enter for Cardmarket\'s own search.')}`],
    lists: ['Want lists', () => `${sw('lists', 'Want lists in the new look', 'Your lists as decks, with card search on the left and the list on the right. Off: Cardmarket\'s own pages.')}
      ${pick('wantCond', 'New cards need at least this condition', 'For every card you add to a list. You can change it per card.', COND.map((n, i) => [i, n]).slice(1).reverse())}
      ${sw('shop', 'What does this seller have for me?', 'On every seller\'s page one button checks all your want lists at once and shows every card you want, how many are missing, and the total with post. Instead of Cardmarket\'s filter that takes one list at a time.')}
      ${sw('shopAuto', 'Check every seller by itself', 'As soon as you open a seller\'s page. Opens one more Cardmarket page per want list, so about 10 seconds.')}
      <div class="cm-set"><div><b>Language of new cards</b><p>Normally English only. A card that only exists in Asian sets gets those languages.</p></div><span class="cm-fix">${CM.flag(1)} English</span></div>
      ${sw('wide', 'Use the whole screen', 'The want list editor and the optimizer get wider on big screens.')}`],
    data: ['Prices and data', () => `<p class="cm-lead">Card pictures, versions and usual prices come from files Cardmarket publishes every night, card details from the official card list. Nothing about you is sent anywhere.</p>
      <div class="cm-set"><div><b>Card catalog</b><p>${CAT.loaded ? `${CAT.cards.length.toLocaleString('de-DE')} cards, prices read ${new Date(CAT.at).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}.` : 'Loads the first time it is needed.'} Renewed by itself once a day.</p></div><button type="button" class="cm-btn" data-renew>Renew now</button></div>
      <div class="cm-set"><div><b>Start over</b><p>All special settings back to how they came. Your want lists and the optimizer keep everything.</p></div><button type="button" class="cm-btn" data-reset>Reset the settings</button></div>`],
  };
  let section = 'languages', asked = false;
  function settings(box) {
    if (!box) return;
    if (!box.firstChild) box.innerHTML = '<div class="cm-top"><div><h1>Special settings</h1><p>Every change counts at once, in all open Cardmarket tabs, and stays until you change it.</p></div><button type="button" class="cm-btn" data-close>Close</button></div><div class="cm-two"><nav aria-label="Special settings"></nav><section></section></div>';
    CM.put($('nav', box), Object.entries(SECTIONS).map(([k, [n]]) => `<button type="button" data-sec="${k}" aria-current="${k === section}">${n}</button>`).join(''));
    CM.put($('section', box), `<h2>${SECTIONS[section][0]}</h2>${SECTIONS[section][1]()}`);
  }
  const page = () => $('#cm-settings');
  // Close: back to what was open before the settings (the optimizer, a list, any Cardmarket page)
  let from = '';
  addEventListener('hashchange', e => { const old = e.oldURL ? new URL(e.oldURL).hash : ''; if (location.hash === '#special-settings' && old !== '#special-settings') from = old; });
  function back() { history.replaceState(history.state, '', location.pathname + location.search + from); dispatchEvent(new HashChangeEvent('hashchange')); }
  add({
    name: 'settings', id: 'cm-settings', title: 'Special settings', when: () => location.hash === '#special-settings',
    mount(box) {
      settings(box);
      box.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.sec) { section = b.dataset.sec; asked = false; settings(box); }
        else if (b.dataset.lang !== undefined) { const s = CM.SWITCHES[+b.dataset.lang]; CM.flip(s[0], !CM.isOff(s)); }
        else if (b.dataset.key) CM.set({ [b.dataset.key]: !S[b.dataset.key] });
        else if (b.dataset.close !== undefined) back();
        else if (b.dataset.renew !== undefined) { b.disabled = true; b.textContent = 'Loading…'; CAT.renew().then(() => settings(box), err => { b.disabled = false; b.textContent = 'Try again'; b.title = err.message; }); }
        else if (b.dataset.reset !== undefined) { if (!asked) { asked = true; b.textContent = 'Really reset? Click again'; setTimeout(() => { asked = false; if (b.isConnected) b.textContent = 'Reset the settings'; }, 5000); } else { asked = false; CM.set(Object.assign({}, CM.DEFAULTS)); } }
      });
      box.addEventListener('change', e => { const k = e.target.dataset.key; if (k) CM.set({ [k]: isNaN(+e.target.value) ? e.target.value : +e.target.value }); });
      CAT.ready().then(() => settings(page()), () => {});
    },
  });
  CM.on('*', () => { quick(); if (page()) settings(page()); wide(); });
  const wide = () => document.documentElement.classList.toggle('cm-wide', !!S.wide);

  /* The two small scripts from before 4.0.0 do the same as this one now. Their marks are hidden by cm.css; French cards
     would stay hidden by the old one even when French is switched on. */
  function oldOnes() {
    const styles = $$('style').filter(s => s.textContent.includes('.cnf-note{') && !s.textContent.includes('--cm-text')), ship = $('.cms-bar,.cms-ship');
    if (!CM.hidden(2)) styles.forEach(s => s.remove());
    if ((!styles.length && !ship) || $('#cm-old') || CM.load('cm:oldSeen', 0) > Date.now() - CM.DAY) return;
    const names = [ship && '"Cardmarket: shipping on singles"', styles.length && '"Cardmarket: no French cards"'].filter(Boolean), el = document.createElement('div'); el.id = 'cm-old';
    el.innerHTML = `<p><b>One script does it all now.</b> Please delete ${words(names)} in Tampermonkey (click its icon, Dashboard, bin on the right). Everything they did is in here.</p><button type="button">OK</button>`;
    el.lastElementChild.addEventListener('click', () => { CM.save('cm:oldSeen', Date.now()); el.remove(); });
    document.body.append(el);
  }

  CM.ready(() => {
    wide();
    const list = `${location.origin}/${location.pathname.split('/')[1] || 'en'}/OnePiece/Wants`;
    if (CM.game() === 'OnePiece') button('cm-nav-lists', 'lists', 'Want', 'lists', list, 'Your want lists');
    button('cm-nav-settings', 'settings', 'Special', 'settings', '#special-settings', 'Languages, post, versions and more', () => { location.hash = '#special-settings'; });
    quick(); setTimeout(oldOnes, 2500);
    addEventListener('hashchange', go);
    setTimeout(go, 0); // after all pages have signed up
  });
  CM.there(() => { if (!CM.member) locked(); });
  return { add, go, toggle, get current() { return now ? now.name : ''; } };
})();
/* Quick search under Cardmarket's own search box: type, and see the cards with all their versions, pictures and usual
   prices at once. Nothing is loaded from Cardmarket while typing (their search page also likes to ask for a human
   check). Enter still starts Cardmarket's own search. */
const FIND = (() => {
  const { $, $$, S, esc, eur, plural } = CM;
  let box = null, input = null, at = -1, quiet = false;
  const on = () => S.find && CM.game() === 'OnePiece';
  const cardUrl = c => `${CM.site()}/Cards/${CAT.slug(c.code ? `${c.name} ${c.code}` : c.name)}`;
  function hide() { if (box) box.hidden = true; document.documentElement.classList.remove('cm-finding'); at = -1; }
  function place() { const r = input.getBoundingClientRect(), w = Math.min(Math.max(r.width, 860), innerWidth - 24); box.style.top = `${r.bottom + 4}px`; box.style.width = `${w}px`; box.style.left = `${Math.max(12, Math.min(r.left, innerWidth - w - 12))}px`; }
  function draw() {
    const q = input.value.trim();
    if (!on() || q.length < 2) { hide(); return; }
    if (!box) {
      box = document.createElement('div'); box.id = 'cm-find'; box.className = 'cm-ui'; document.body.append(box);
      box.addEventListener('mousedown', e => { if (!e.target.closest('a')) e.preventDefault(); }); // the search box keeps the focus
    }
    place(); box.hidden = false; document.documentElement.classList.add('cm-finding');
    if (!CAT.loaded) { box.innerHTML = '<p class="cm-dim cm-wait">Loading all cards and prices, only this once…</p>'; CAT.ready().then(draw, e => { box.innerHTML = `<p class="cm-wait">${esc(e.message)}</p>`; }); return; }
    const all = CAT.search(q, c => CAT.versions(c).length), list = all.slice(0, 7);
    at = -1;
    box.innerHTML = list.map(c => {
      const v = CAT.versions(c), low = CAT.cheapest(c), base = CAT.price(low), face = CAT.face(c), text = [c.colours && [...c.colours].map(x => CAT.COLOURS[x][0]).join('/'), CAT.KINDS[c.kind], c.cost !== null && c.kind !== 'L' ? `cost ${c.cost}` : '', c.power ? c.power : ''].filter(Boolean).join(', ');
      return `<div class="cm-fr"><a class="cm-fn" href="${esc(cardUrl(c))}" data-peek="${face.id}" title="All offers of every version"><img class="cm-pic" src="${CAT.picture(face)}" alt=""><span><b>${esc(c.name)}</b> <i>${c.code}</i><small>${text}</small></span></a>
        <div class="cm-fv">${v.slice(0, 7).map(p => { const l = CAT.label(p), cost = CAT.price(p), more = cost - base, close = p !== low && !p.plain && cost && base && more <= S.near; return `<a href="${esc(CAT.link(p))}" data-peek="${p.id}" class="${close ? 'near' : ''}" style="--cm-v:${l.colour}" title="${esc(l.setName)}"><b>${esc(l.kind)}</b><small>${esc(l.set)}</small><strong>${cost ? eur(cost) : '-'}</strong></a>`; }).join('')}${v.length > 7 ? `<a class="more" href="${esc(cardUrl(c))}">${v.length - 7} more</a>` : ''}</div></div>`;
    }).join('') + (list.length ? `<p class="cm-ff">${all.length > list.length ? `${plural(all.length, 'card')} fit, keep typing to narrow it down. ` : ''}Colored names are versions, prices are what they usually go for. Enter: Cardmarket's own search. <a href="#special-settings">Settings</a></p>` : `<p class="cm-dim cm-wait">No card fits "${esc(q)}". Press Enter for Cardmarket's own search.</p>`);
  }
  CM.ready(() => {
    input = $('#ProductSearchInput') || $('header input[name="searchString"]');
    if (!input) return;
    let t = 0;
    // while the quick search is on, Cardmarket's own suggestions are not asked for, so nothing is loaded per key
    for (const type of ['keyup', 'input']) document.addEventListener(type, e => { if (e.target === input && on()) { e.stopPropagation(); if (type === 'input') { clearTimeout(t); t = setTimeout(draw, 40); } } }, true);
    input.addEventListener('focus', () => { if (on() && !quiet) { CAT.details().catch(() => {}); if (input.value.trim().length > 1) draw(); } });
    document.addEventListener('keydown', e => {
      if (!box || box.hidden) return;
      if (e.key === 'Escape') { hide(); quiet = true; input.focus(); quiet = false; return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (e.target !== input && !box.contains(e.target)) return;
      e.preventDefault(); const l = $$('.cm-fn', box); at = Math.max(-1, Math.min(l.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))); (at < 0 ? input : l[at]).focus();
    });
    document.addEventListener('keydown', e => { // "/" jumps into the search box, from anywhere (a want list has its own)
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || !on() || $('#cm-list') || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.isContentEditable) return;
      e.preventDefault(); input.focus(); input.select();
    });
    document.addEventListener('pointerdown', e => { if (box && !box.hidden && !box.contains(e.target) && e.target !== input) hide(); });
    addEventListener('resize', () => { if (box && !box.hidden) place(); });
    addEventListener('hashchange', hide);
  });
  CM.on(['find'], () => { if (!S.find) hide(); });
  CM.on(['hide', 'asiaSets', 'near'], () => { if (box && !box.hidden) draw(); });
  CAT.onRenew(() => { if (box && !box.hidden) draw(); });
  return { cardUrl };
})();
/* Want lists in a new look, in the manner of a deck builder: all lists as decks, and an editor
   with card search on the left and the list on the right. Nothing is sent to Cardmarket until "Save on Cardmarket" is
   pressed; unsaved changes are kept in the browser and come back after a reload. */
const LISTS = (() => {
  const { $, $$, S, esc, eur, num, plural, sum, big, keyed, put, words } = CM;
  const LIST = /\/OnePiece\/Wants\/(\d+)\/?$/, HOME = /\/OnePiece\/Wants\/?$/;
  const listId = () => (location.pathname.match(LIST) || [])[1] || '';
  const base = () => `${location.origin}/${location.pathname.split('/')[1] || 'en'}/OnePiece/Wants`;
  const ICON = {
    search: '<svg viewBox="0 0 20 20" class="cm-i"><circle cx="8.500" cy="8.500" r="5.500"/><path d="m13 13 4.500 4.500"/></svg>', copy: '<svg viewBox="0 0 20 20" class="cm-i"><rect x="3" y="3" width="10" height="10" rx="1.500"/><path d="M7 16.500h9.500V7"/></svg>',
    art: '<svg viewBox="0 0 20 20" class="cm-i"><rect x="2.500" y="4.500" width="8.500" height="12" rx="1.200"/><path d="M8 4.500V3.200c0-.7.500-1.200 1.200-1.200h7c.7 0 1.300.6 1.300 1.300v9.400c0 .7-.6 1.300-1.300 1.300H11"/></svg>', undo: '<svg viewBox="0 0 20 20" class="cm-i"><path d="M4 8h8a4.500 4.500 0 0 1 0 9H8"/><path d="M7.500 4 3.500 8l4 4"/></svg>',
  };
  const WEST = [1, 2, 3, 4, 5, 8, 9, 12, 13, 14, 15];
  const COND = ['', 'Mint', 'Near Mint', 'Excellent', 'Good', 'Light Played', 'Played', 'Poor'], CSHORT = ['', 'MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'];

  /* ---------- cards and prices ---------- */
  const cardOf = x => (CAT.loaded ? (x.code && CAT.card(x.code)) || (x.meta && CAT.byMeta(x.meta)) || (x.pic && CAT.byMeta(CAT.product(x.pic)?.meta)) || null : null);
  const fits = (langs, p) => { if (!langs.length) return CAT.seen(p); const west = langs.some(l => WEST.includes(l)), east = langs.some(l => !WEST.includes(l)); return CAT.isAsia(p) ? east : west; };
  function pool(x) { const c = cardOf(x); return !c ? [] : x.products && x.products.length ? x.products.map(CAT.product).filter(Boolean) : c.products.filter(p => fits(x.langs, p)); }
  const costOf = x => { const c = cardOf(x), p = c && CAT.cheapest(c, pool(x)); return p ? CAT.price(p) : 0; };
  // the picture: the chosen version, else the plain English card
  function faceOf(x) { const c = cardOf(x); if (!c) return null; return (x.products && x.products.length && CAT.product(x.products[0])) || c.products.find(p => fits(x.langs, p)) || CAT.face(c); }
  const pictureOf = x => { const p = faceOf(x); return p ? CAT.picture(p) : x.art || ''; };
  const short = n => n.replace(CAT.CODE, '').replace(/\s*\(V\.\d+\)\s*$/, '').trim();
  // alt arts that cost hardly more than the plain card
  function nearArt(x) {
    const c = cardOf(x); if (!c || !x.products || x.products.length) return null;
    const cost = costOf(x), l = pool(x).filter(p => !p.plain && !/^Event/.test(p.kind) && CAT.price(p) && CAT.price(p) - cost <= S.near).sort((a, b) => CAT.price(a) - CAT.price(b));
    return cost && l.length ? [l[0], CAT.price(l[0]) - cost] : null;
  }

  /* ---------- what is known about lists that were opened before ---------- */
  let memory = null;
  const recall = async () => (memory = memory || await big.get('lists').catch(() => null) || {});
  async function remember(id, name, rows) { const m = await recall(); m[id] = { at: Date.now(), name, items: rows.map(r => ({ code: r.code, name: r.name, n: r.n, langs: r.langs, cond: r.cond, products: r.products, pic: r.pic, meta: r.meta })) }; await big.set('lists', m).catch(() => {}); const t = CM.load('cm:tiles', null); if (t && !t.tiles.some(x => x.id === String(id))) CM.save('cm:tiles', null); }
  const forget = async id => { const m = await recall(); delete m[id]; CM.save('cm:tiles', null); await big.set('lists', m).catch(() => {}); };

  /* ---------- one job at a time, with progress in plain words ---------- */
  let work = null; // { text, i, n }
  async function job(text, run, draw, reads) {
    if (work) return null;
    work = { text, i: 0, n: 1, reads }; CMC.begin(() => {}); draw();
    try { return await run(p => { Object.assign(work, p); draw(); }); }
    catch (e) { if (e.code !== 'stopped') { error = e.message; code = e.code || ''; console.warn('cardmarket script', e); } return null; }
    finally { work = null; CM.save('cmo3:opened', CMC.history.get()); draw(); }
  }
  let error = '', code = '', note = '';
  const help = () => ({ check: 'Open the check', login: 'Open Cardmarket to log in' }[code]);
  const messages = () => `${error ? `<div class="cm-msg bad" role="alert">${esc(error)}${help() ? ` <a href="${base()}" target="_blank" rel="noopener">${help()}</a>` : ''}${code === 'changed' ? ' <button type="button" class="cm-btn small" data-act="reload">Load it again, keep my changes</button>' : ''}<button type="button" class="cm-link" data-act="hide">OK</button></div>` : ''}${note ? `<div class="cm-msg">${esc(note)}<button type="button" class="cm-link" data-act="hide">OK</button></div>` : ''}`;
  const progress = () => (work ? `<div class="cm-work" role="status"><b>${esc(work.text)}</b><div class="cm-prog"><i style="width:${Math.round(100 * Math.max(0.06, (work.i - 0.5) / work.n))}%"></i></div><span>${work.reads ? 'One list after the other, calmly.' : 'Cardmarket\'s own forms are filled in for you, one after the other. Please leave this tab open.'}</span></div>` : '');

  /* ---------- dialogs ---------- */
  let dlg = null;
  function dialog(html, act) {
    close();
    const el = document.createElement('dialog'); dlg = el; el.className = 'cm-dialog cm-ui'; el.innerHTML = html; el._act = act;
    document.body.append(el); el.showModal();
    el.addEventListener('close', () => { el.remove(); if (dlg === el) dlg = null; });
    dlg.addEventListener('click', e => { if (e.target === dlg) { close(); return; } const b = e.target.closest('[data-d]'); if (b) act(b.dataset.d, b, dlg); });
    return dlg;
  }
  function close() { if (dlg) { const d = dlg; dlg = null; d.close(); d.remove(); } }

  /* ==================== all lists ==================== */
  let tiles = null; // [{ id, name, art, wants, copies }]
  // what is known of a list, unless it was changed since (the tile on Cardmarket has other amounts then)
  const knownOf = t => { const k = (memory || {})[t.id]; return k && k.items.length === t.wants && sum(k.items, x => x.n) === t.copies ? k : null; };
  const leader = items => { const l = items.map(cardOf).filter(Boolean), lead = l.find(c => c.kind === 'L'); if (lead) return [lead, lead.colours]; const n = {}; items.forEach(x => { const c = cardOf(x); if (c) for (const k of c.colours) n[k] = (n[k] || 0) + x.n; }); return [l[0], Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0]).join('')]; };
  function drawHome() {
    const box = $('#cm-lists'); if (!box) return;
    if (!box.firstChild) box.innerHTML = '<div class="cm-top"><div><h1>Want lists</h1><p data-part="sub"></p></div><div class="cm-row"><span data-part="all"></span><button type="button" class="cm-btn cream" data-act="new"><b>New list</b><small>empty, or from a deck list</small></button></div></div><div data-part="msg"></div><div class="cm-decks" data-part="decks"></div><p class="cm-foot" data-part="foot"></p>';
    const P = n => $(`[data-part="${n}"]`, box), m = memory || {}, known = (tiles || []).filter(knownOf), rest = (tiles || []).filter(t => t.wants && !knownOf(t)), worth = CAT.loaded ? sum(known, t => sum(m[t.id].items, x => x.n * costOf(x))) : 0;
    put(P('sub'), tiles ? `${plural(tiles.length, 'list')}, ${plural(sum(tiles, t => t.copies), 'copy', 'copies')}${worth ? `. ${known.length < tiles.length ? `The ${known.length} opened so far cost` : 'All together cost'} about ${eur(worth)} without post` : ''}.` : 'Loading your lists…');
    put(P('msg'), progress() + messages());
    put(P('all'), rest.length && memory ? `<button type="button" class="cm-btn" data-act="readall" ${work ? 'disabled' : ''}><b>Show all prices</b><small>reads ${plural(rest.length, 'list')} once, about ${Math.max(5, Math.round(CMC.seconds(rest.length) / 5) * 5)} seconds</small></button>` : '');
    keyed(P('decks'), (tiles || []).map(t => {
      const k = knownOf(t), [c, col] = k && CAT.loaded ? leader(k.items) : [null, ''], cost = k && CAT.loaded ? sum(k.items, x => x.n * costOf(x)) : 0;
      return [t.id, `<article class="cm-deck"><a class="cm-art" href="${base()}/${t.id}" aria-label="Open ${esc(t.name)}">${c ? `<img class="cm-pic" src="${esc(CAT.picture(CAT.face(c)))}" alt="">` : t.art ? `<img class="cm-pic" src="${esc(CAT.loaded ? CAT.english(t.art) : t.art)}" alt="">` : ''}</a>
        <div><p class="cm-dots">${[...col].map(x => `<i style="background:${CAT.COLOURS[x][1]}" title="${CAT.COLOURS[x][0]}"></i>`).join('')}</p><h2><a href="${base()}/${t.id}">${esc(t.name)}</a></h2><p>${plural(t.wants, 'card')}, ${plural(t.copies, 'copy', 'copies')}</p><p>${cost ? `about <b class="cm-n">${eur(cost)}</b>` : k || !t.wants ? '' : `<span class="cm-dim">${m[t.id] ? 'changed since, price after opening it' : 'price after opening it once'}</span>`}</p>
        <div class="cm-row"><a class="cm-btn blue small" href="${base()}/${t.id}">Open</a><button type="button" class="cm-btn small" data-act="cheap" data-id="${t.id}" title="Find the cheapest cart for this list">Cheapest cart</button><button type="button" class="cm-del" data-act="del" data-id="${t.id}" ${work ? 'disabled' : ''}>Delete</button></div></div>
        <button type="button" class="cm-round" data-act="dup" data-id="${t.id}" title="Make a copy of this list" aria-label="Copy ${esc(t.name)}" ${work ? 'disabled' : ''}>${ICON.copy}</button></article>`];
    }));
    put(P('foot'), `<a href="#original">Show Cardmarket's own page</a>`);
  }
  const toOptimizer = id => OPT.open(id);
  const homeActs = {
    hide: () => { error = note = code = ''; drawHome(); },
    cheap: b => toOptimizer(b.dataset.id),
    new: () => newDialog(),
    readall: () => { const l = tiles.filter(t => t.wants && !knownOf(t)); job('Reading your lists', async say => { for (const [i, t] of l.entries()) { say({ text: `Reading ${t.name}`, i: i + 1, n: l.length }); await remember(t.id, t.name, (await CMC.wantsList(t.id)).rows); drawHome(); } }, drawHome, true); },
    dup: b => { const t = tiles.find(x => x.id === b.dataset.id); askName(`Copy "${t.name}"`, `${t.name.slice(0, 25)} copy`, 'Make the copy', name => job(`Copying ${t.name}`, async say => {
      const l = await CMC.newList(name); say({ i: 1, n: 3 }); await CMC.copyList(t.id, l.id); say({ i: 2, n: 3 });
      const got = (await CMC.wantsList(l.id)).rows; await remember(l.id, l.name, got); tiles = await CMC.lists(false);
      if (got.length === t.wants) note = `"${l.name}" is ready.`; else error = `Only ${got.length} of ${t.wants} cards are in "${l.name}". Look at both lists on Cardmarket.`;
    }, drawHome)); },
    del: b => { const t = tiles.find(x => x.id === b.dataset.id); dialog(`<h2>Delete "${esc(t.name)}"?</h2><p>All ${plural(t.wants, 'card')} go with it, on Cardmarket too. This cannot be undone.</p><div class="cm-row end"><button type="button" class="cm-btn red" data-d="yes">Yes, delete the list</button><button type="button" class="cm-btn" data-d="no" autofocus>Keep it</button></div>`, d => { close(); if (d === 'yes') job(`Deleting ${t.name}`, async () => { await CMC.deleteList(t.id, t.name); await forget(t.id); tiles = await CMC.lists(false); note = `"${t.name}" is deleted.`; }, drawHome); }); },
  };
  // a new list on Cardmarket with these cards in it: { id, name, notes }
  async function make(name, items, say = () => {}) {
    const l = await CMC.newList(name), r = items.length ? await CMC.applyChanges(l.id, [], items, p => say({ text: p.text, i: p.i + 1, n: p.n + 1 })) : { notes: [] };
    return Object.assign(l, { notes: r.notes });
  }
  // opens the new list; a message goes along to the next page
  function goTo(l, text) { try { if (text || l.notes.length) sessionStorage.setItem('cm:note', JSON.stringify([l.id, l.notes.join(' ') || text, l.notes.length > 0])); } catch (e) { /* then without a message */ } location.href = `${base()}/${l.id}`; }
  function askName(title, value, yes, then) {
    dialog(`<h2>${esc(title)}</h2><label class="cm-f">Name of the new list<input type="text" maxlength="30" value="${esc(value)}" data-name></label><p class="cm-dim">Letters, numbers and spaces, 30 at most.</p><div class="cm-row end"><button type="button" class="cm-btn cream" data-d="yes"><b>${esc(yes)}</b></button><button type="button" class="cm-btn" data-d="no">Cancel</button></div>`,
      (d, b, el) => { const n = CMC.plainName($('[data-name]', el).value); if (d === 'yes' && !n) { $('[data-name]', el).focus(); return; } close(); if (d === 'yes') then(n); });
    $('[data-name]', dlg).select();
  }
  /* A list handed over by another page, behind the # of the address: #new-list={"name":"…","text":"4 Nami EB05-055\n…"}.
     The script for OPlayTCG's deck builder does that. It only fills in the window, creating the list stays a click. */
  function handed() {
    if (!location.hash.startsWith('#new-list=')) return null;
    try { const x = JSON.parse(decodeURIComponent(location.hash.slice(10))); return { name: CMC.plainName(String(x.name || '')), text: String(x.text || '').slice(0, 9000) }; } catch (e) { return { name: '', text: '' }; }
  }
  function takeOver() { const x = handed(); if (x && !dlg) newDialog(x.text, x.name); }
  addEventListener('hashchange', () => { if ($('#cm-lists')) takeOver(); });
  function newDialog(text = '', name = '') {
    const el = dialog(`<h2>New want list</h2><label class="cm-f">Name<input type="text" maxlength="30" data-name placeholder="New deck" value="${esc(name)}"></label><label class="cm-f">Deck list, if you have one<textarea data-text rows="9" spellcheck="false" placeholder="4xOP14-118&#10;4 Nami (EB05-055)&#10;EB05-050 x3">${esc(text)}</textarea></label><p class="cm-dim" data-read>One card per line. Lists copied from OPlayTCG work as they are.</p><div class="cm-row end"><button type="button" class="cm-btn cream" data-d="yes"><b>Create it on Cardmarket</b><small>about 10 seconds</small></button><button type="button" class="cm-btn" data-d="no">Cancel</button></div>`, async (d, b, box) => {
      const name = CMC.plainName($('[data-name]', box).value) || 'New deck', lines = $('[data-text]', box).value;
      close(); if (d !== 'yes') return;
      const l = await job(`Creating ${name}`, async say => { if (lines.trim()) await CAT.ready(); return make(name, lines.trim() ? CAT.parse(lines).cards.map(x => fresh(x.card, x.n)) : [], say); }, drawHome);
      if (l) goTo(l, `"${l.name}" is on Cardmarket.`);
    });
    const read = () => { const t = $('[data-text]', el).value, r = CAT.loaded && t.trim() ? CAT.parse(t) : null; $('[data-read]', el).textContent = r ? `${plural(r.cards.length, 'card')}, ${plural(sum(r.cards, x => x.n), 'copy', 'copies')} recognised.${r.odd.length ? ` Not understood: ${r.odd.slice(0, 3).join(' / ')}` : ''}` : 'One card per line. Lists copied from OPlayTCG work as they are.'; };
    $('[data-text]', el).addEventListener('input', read); $('[data-name]', el).focus(); $('[data-name]', el).select(); CAT.ready().then(read, () => {});
    el.addEventListener('close', () => { if (handed()) history.replaceState(history.state, '', location.pathname + location.search); }); // until then it survives a reload
  }

  /* ==================== the editor ==================== */
  let E = null; // { id, name, lists, base: rows on Cardmarket, items: working copy, past: undo steps }
  let noDetails = false, F = null, shown = 0, found = [], panel = '', stats = true;
  const cleanF = () => ({ q: '', colour: [], kind: [], cost: [], power: [], counter: [], rarity: [], set: [], kw: [], type: [], attr: [], block: [], max: 0, sort: 'new' });
  let seq = 0;
  const westOnly = c => c.products.some(p => !CAT.isAsia(p));
  function fresh(c, n, products = []) { return { k: `n${++seq}`, want: '', name: c.full, code: c.code, meta: c.meta, n, langs: westOnly(c) ? [1] : [7, 6, 11, 10], cond: S.wantCond, price: 0, products, sets: [], pic: 0, art: '' }; }
  const copyOf = l => l.map(x => Object.assign({}, x, { langs: x.langs.slice(), products: x.products && x.products.slice() }));
  const keyOf = rows => rows.map(r => [r.want, r.n, r.langs.join('.'), r.cond, r.products ? r.products.join('.') : 'some'].join('|')).sort().join(';');
  const stamp = rows => rows.map(r => [r.want, r.n, r.langs.join('.'), r.cond, (r.sets || []).join('+')].join('|')).sort().join(';'); // the list on Cardmarket a draft belongs to
  const plan = () => CMC.planChanges(E.base, E.items);
  const live = () => E.items.filter(x => x.n > 0);

  function readPage() {
    const rows = CMC.wantsRows(document).map(r => Object.assign(r, { k: r.want || `r${++seq}` }));
    return { id: listId(), name: ($('main h1:not(.cm-root *)') || {}).textContent?.trim() || 'Want list', base: rows, items: copyOf(rows), past: [],
      lists: [...document.querySelectorAll('#ModifyForm select[name="move"] option')].filter(o => +o.value).map(o => ({ id: o.value, name: o.textContent.trim() })).concat({ id: listId(), name: ($('main h1:not(.cm-root *)') || {}).textContent?.trim() || 'Want list' }).sort((a, b) => (a.name < b.name ? -1 : 1)) };
  }
  let saveDraft = null;
  function touched() { // after every change
    clearTimeout(saveDraft);
    const id = E.id; saveDraft = setTimeout(() => { saveDraft = null; const d = E && E.id === id && draft(); if (d !== false) (d ? big.set(`draft:${id}`, d) : big.del(`draft:${id}`)).catch(() => {}); }, 400);
    draw();
  }
  const draft = () => (plan().pages ? { at: Date.now(), of: stamp(E.base), items: E.items } : null);
  addEventListener('pagehide', () => { if (saveDraft && E) { clearTimeout(saveDraft); saveDraft = null; CM.late.set(`draft:${E.id}`, draft()); } }); // left right after a change
  function step() { E.past.push(copyOf(E.items)); if (E.past.length > 60) E.past.shift(); }
  const mine = c => live().filter(x => cardOf(x) === c);
  function addCard(c, products = []) {
    if (work) return; step();
    const x = E.items.find(y => cardOf(y) === c && (products.length ? y.products && y.products.join() === products.join() : y.products && !y.products.length)) || (!products.length && E.items.find(y => cardOf(y) === c));
    if (x) x.n = Math.min(99, Math.max(0, x.n) + 1); else E.items.push(fresh(c, 1, products));
    touched();
  }
  function setN(k, n) { if (work) return; const x = E.items.find(y => y.k === k); if (!x) return; step(); x.n = Math.max(0, Math.min(99, n)); if (!x.n && !x.want) E.items = E.items.filter(y => y !== x); touched(); }

  /* ---------- left: search ---------- */
  const POWER = [['0 to 2000', 0, 2000], ['3000 to 4000', 3000, 4000], ['5000 to 6000', 5000, 6000], ['7000 to 8000', 7000, 8000], ['9000 and more', 9000, 1e9]];
  const PILLS = [['colour', 'Color'], ['kind', 'Type'], ['cost', 'Cost'], ['power', 'Power'], ['counter', 'Counter'], ['rarity', 'Rarity'], ['set', 'Set'], ['kw', 'Keyword'], ['type', 'Archetype'], ['attr', 'Attribute'], ['block', 'Block'], ['max', 'Price']];
  function choices(k) {
    if (k === 'colour') return Object.entries(CAT.COLOURS).map(([v, [n, c]]) => [v, `<i style="background:${c}"></i>${n}`]);
    if (k === 'kind') return Object.entries(CAT.KINDS);
    if (k === 'cost') return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => [n, n === 10 ? '10+' : String(n)]);
    if (k === 'power') return POWER.map((p, i) => [i, p[0]]);
    if (k === 'counter') return [[2000, '+2000'], [1000, '+1000'], [0, 'No counter']];
    if (k === 'rarity') return Object.entries(CAT.RARE);
    if (k === 'kw') return CAT.KEYWORDS.map((w, i) => [String.fromCharCode(97 + i), w]);
    if (k === 'attr') return Object.entries(CAT.ATTRS);
    if (k === 'block') return [1, 2, 3, 4, 5].map(n => [n, `Block ${n}`]);
    if (k === 'set') { const m = new Map(); for (const s of CAT.sets.values()) if (!(s.asia && CM.asiaOff()) && !['event'].includes(s.kind) && !m.has(s.code)) m.set(s.code, s.name); return [...m].sort((a, b) => a[0].replace(/\d+/, d => d.padStart(3, '0')) < b[0].replace(/\d+/, d => d.padStart(3, '0')) ? -1 : 1).map(([c, n]) => [c, c, n]); }
    if (k === 'type') { const m = new Map(); CAT.cards.forEach(c => c.types.forEach(t => m.set(t, (m.get(t) || 0) + 1))); return [...m].sort((a, b) => b[1] - a[1]).map(([t, n]) => [t, `${esc(t)} <small>${n}</small>`]); }
    return [];
  }
  function passes(c) {
    const has = (k, v) => !F[k].length || F[k].map(String).includes(String(v));
    if (!CAT.versions(c).length) return false;
    if (F.colour.length && !F.colour.some(x => c.colours.includes(x))) return false;
    if (!has('kind', c.kind) || !has('rarity', c.rarity) || !has('block', c.block)) return false;
    if (F.cost.length && (c.cost === null || !F.cost.map(Number).includes(Math.min(10, c.cost)))) return false;
    if (F.counter.length && (c.kind !== 'C' || !F.counter.map(Number).includes(c.counter))) return false;
    if (F.power.length && (c.power === null || !F.power.some(i => c.power >= POWER[i][1] && c.power <= POWER[i][2]))) return false;
    if (F.kw.length && !F.kw.every(x => c.kw.includes(x))) return false;
    if (F.attr.length && !F.attr.some(x => c.attrs.includes(x))) return false;
    if (F.type.length && !F.type.some(x => c.types.includes(x))) return false;
    if (F.set.length && !CAT.versions(c).some(p => F.set.includes((CAT.set(p.set) || {}).code))) return false;
    if (F.max) { const p = CAT.cheapest(c); if (!p || CAT.price(p) > F.max) return false; }
    return true;
  }
  const priceOf = c => CAT.price(CAT.cheapest(c)) || 1e9;
  function seek() {
    found = CAT.search(F.q, passes);
    const by = { price: (a, b) => priceOf(a) - priceOf(b), dear: (a, b) => (priceOf(b) % 1e9) - (priceOf(a) % 1e9), cost: (a, b) => (a.cost ?? 99) - (b.cost ?? 99), name: (a, b) => (a.flat < b.flat ? -1 : 1), new: F.q ? null : (a, b) => (b.first > a.first ? 1 : b.first < a.first ? -1 : a.code < b.code ? -1 : 1) }[F.sort];
    if (by) found.sort(by);
    shown = 0;
  }
  const tag = c => { const p = CAT.cheapest(c); return p ? eur(CAT.price(p)) : ''; };
  function drawFound(more) {
    const el = $('#cm-found'); if (!el) return;
    if (!CAT.loaded) { put(el, '<p class="cm-dim cm-wait">Loading all cards and prices…</p>'); return; }
    if (el._html) { el._html = null; el.innerHTML = ''; }
    if (!more) { shown = Math.max(60, Math.min(shown, 600)); } else shown += 60;
    const inList = new Map(); live().forEach(x => { const c = cardOf(x); if (c) inList.set(c, (inList.get(c) || 0) + x.n); });
    keyed(el, found.slice(0, shown).map(c => {
      const n = inList.get(c) || 0, v = CAT.versions(c).length;
      return [c.meta, `<div class="cm-hit${n ? ' in' : ''}"><button type="button" data-add="${c.meta}" data-peek="${CAT.face(c).id}" aria-label="Add ${esc(c.name)} ${c.code}"><img class="cm-pic" src="${CAT.picture(CAT.face(c))}" alt="${esc(c.name)} ${c.code}" loading="lazy"><i>+</i></button>${n ? `<b class="cm-x">×${n}</b>` : ''}<span class="cm-tag">${tag(c)}</span>${v > 1 ? `<button type="button" class="cm-round" data-vers="${c.meta}" title="${v} versions" aria-label="${v} versions of ${esc(c.name)}">${ICON.art}</button>` : ''}</div>`];
    }));
    if (!found.length) { put(el, `<p class="cm-dim cm-wait">No card fits.${F.q ? '' : ' Take a filter away.'}</p>`); }
  }
  const active = () => PILLS.filter(([k]) => (k === 'max' ? F.max : F[k].length)).length;
  function drawPills() {
    const el = $('#cm-pills'); if (!el || !CAT.loaded) return;
    if (!CAT.detailed) { put(el, `<span class="cm-dim">${noDetails ? 'Colors, costs and types did not load. Reload the page to try again.' : 'Loading colors, costs and types, only this once…'}</span>`); put($('#cm-count'), `<b class="cm-n">${found.length.toLocaleString('de-DE')}</b> cards`); return; }
    put(el, PILLS.map(([k, n]) => { const c = k === 'max' ? (F.max ? 1 : 0) : F[k].length; return `<button type="button" class="cm-pill${c ? ' on' : ''}" data-pill="${k}" aria-expanded="${panel === k}">${n}${c ? ` <b>${k === 'max' ? `≤ ${num(F.max).replace(',00', '')} €` : c}</b>` : ''}</button>`; }).join('') + (active() ? '<button type="button" class="cm-del" data-act="clearf">Clear filters</button>' : ''));
    const box = $('#cm-choices'), l = panel && panel !== 'max' ? choices(panel) : [], chips = l.map(([v, h, t]) => `<button type="button" class="cm-chip${F[panel].map(String).includes(String(v)) ? ' on' : ''}" data-choice="${esc(v)}" aria-pressed="${F[panel].map(String).includes(String(v))}" ${t ? `title="${esc(t)}"` : ''}>${h}</button>`).join('');
    box.hidden = !panel;
    put(box, panel === 'max' ? `<span>Plain card costs at most</span>${[0.1, 0.25, 0.5, 1, 2, 5, 10].map(v => `<button type="button" class="cm-chip${F.max === v ? ' on' : ''}" data-choice="${v}">${eur(v)}</button>`).join('')}` : chips);
    put($('#cm-count'), `<b class="cm-n">${found.length.toLocaleString('de-DE')}</b> cards`);
  }

  /* ---------- right: the list ---------- */
  const ORDER = ['L', 'C', 'E', 'S', 'D', ''];
  const GROUP = { L: 'Leader', C: 'Characters', E: 'Events', S: 'Stages', D: 'DON!!', '': 'Other cards' };
  function chart(items) {
    const cards = items.map(x => [cardOf(x), x.n]).filter(x => x[0]), at = {}, col = {}, trait = {}, count = { 2000: 0, 1000: 0, 0: 0 };
    cards.forEach(([c, n]) => { if (c.kind !== 'L' && c.cost !== null) at[Math.min(10, c.cost)] = (at[Math.min(10, c.cost)] || 0) + n; if (c.kind !== 'L') for (const k of c.colours) col[k] = (col[k] || 0) + n; if (c.kind === 'C') count[c.counter] = (count[c.counter] || 0) + n; c.types.forEach(t => { trait[t] = (trait[t] || 0) + n; }); });
    const top = Math.max(1, ...Object.values(at)), ctop = Math.max(1, ...Object.values(col)), N = k => sum(cards.filter(x => x[0].kind === k), x => x[1]), cost = cards.filter(x => x[0].cost !== null && x[0].kind !== 'L'), avg = cost.length ? sum(cost, x => x[0].cost * x[1]) / sum(cost, x => x[1]) : 0;
    const lines = l => l.map(([n, t]) => `<p><b class="cm-n">${n}</b> ${esc(t)}</p>`).join('');
    return `<div class="cm-curve"><h3>Cost curve <span>average ${avg.toFixed(1).replace('.', ',')}</span></h3><div>${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => `<span><small>${at[i] || ''}</small><i style="height:${Math.round(46 * (at[i] || 0) / top)}px"></i><em>${i === 10 ? '10+' : i}</em></span>`).join('')}</div></div>
      <div class="cm-curve"><h3>Colors</h3><div>${Object.entries(col).map(([k, n]) => `<span><small>${n}</small><i style="height:${Math.round(46 * n / ctop)}px;background:${CAT.COLOURS[k][1]}"></i><em>${CAT.COLOURS[k][0]}</em></span>`).join('')}</div></div>
      <div><h3>Types</h3>${lines([[N('C'), 'Characters'], [N('E'), 'Events'], [N('S'), 'Stages']])}</div><div><h3>Counter</h3>${lines([[count[1000], '+1000'], [count[2000], '+2000'], [count[0], 'No counter']])}</div><div><h3>Archetype</h3>${lines(Object.entries(trait).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, n]) => [n, t]))}</div>`;
  }
  function drawList() {
    const box = $('#cm-mine'); if (!box) return;
    const items = live().slice(), was = new Map(E.base.map(b => [b.want, b])), rank = x => { const c = cardOf(x); return [ORDER.indexOf(c ? c.kind : ''), c ? c.cost ?? 99 : 99, c ? c.code : x.name]; };
    items.sort((a, b) => { const p = rank(a), q = rank(b); return p[0] - q[0] || p[1] - q[1] || (p[2] < q[2] ? -1 : 1); });
    let last = null; const totals = {}; items.forEach(x => { const c = cardOf(x), g = c ? c.kind : ''; totals[g] = (totals[g] || 0) + x.n; });
    const gone = E.base.filter(b => { const x = E.items.find(y => y.want === b.want); return !x || x.n < 1; });
    keyed(box, items.map(x => {
      const c = cardOf(x), g = c ? c.kind : '', head = g !== last ? `<h3>${GROUP[g] || 'Other cards'}${g === 'L' ? '' : ` <span>${totals[g]}</span>`}</h3>` : '', cost = CAT.loaded ? costOf(x) : 0, b = was.get(x.want), near = CAT.loaded ? nearArt(x) : null, p = CAT.loaded ? faceOf(x) : null, lab = p && x.products && x.products.length ? CAT.label(p) : null; last = g;
      const plainLang = x.langs.length === 1 && x.langs[0] === 1, change = !x.want ? 'new' : b && b.n !== x.n ? `${b.n} to ${x.n}` : b && (keyOf([b]) !== keyOf([x])) ? 'changed' : '';
      return [x.k, `<div class="cm-card" style="--n:${Math.min(4, x.n)}">${head}<div class="cm-stack" ${p ? `data-peek="${p.id}"` : ''}><img class="cm-pic" src="${esc(CAT.loaded ? pictureOf(x) : x.art)}" alt="${esc(x.name)}" loading="lazy">
        <div class="cm-hov"><button type="button" data-n="${x.k}" data-by="-1" aria-label="One copy less">−</button><button type="button" data-n="${x.k}" data-by="1" aria-label="One copy more">+</button></div>
        <button type="button" class="cm-round" data-item="${x.k}" title="Versions, language, condition" aria-label="Versions, language and condition of ${esc(short(x.name))}">${ICON.art}</button><b class="cm-x">×${x.n}</b></div>
        <p class="cm-name" title="${esc(x.name)}">${esc(short(x.name))}</p><p><b class="cm-n">${cost ? eur(cost) : ''}</b>${lab ? ` <span class="cm-ver flat" style="--cm-v:${lab.colour}" title="${esc(x.products.map(id => CAT.product(id)).filter(Boolean).map(q => { const l = CAT.label(q); return `${l.kind} (${l.set}${l.v ? ` ${l.v}` : ''})`; }).join(', '))}"><b>${esc(lab.kind)}${x.products.length > 1 ? ` +${x.products.length - 1}` : ''}</b></span>` : x.products === null ? ` <span class="cm-ver flat" title="${esc(x.sets.join(', '))}"><b>some versions</b></span>` : ''}${plainLang ? '' : ` ${x.langs.length ? x.langs.slice(0, 4).map(l => CM.flag(l)).join('') : '<small>any language</small>'}`}${x.cond < 7 ? ` <small class="cm-cond">${CSHORT[x.cond]}+</small>` : ''}</p>
        ${change ? `<em class="cm-chg">${change}</em>` : ''}${near ? `<button type="button" class="cm-near" data-item="${x.k}" title="Click to choose it">${esc(near[0].kind)} ${near[1] > 0.004 ? `+${eur(near[1])}` : 'same price'}</button>` : ''}</div>`];
    }).concat(gone.map(b => [`gone${b.want}`, `<div class="cm-card gone"><div class="cm-stack"><img class="cm-pic" src="${esc(CAT.loaded ? pictureOf(b) : b.art)}" alt="" loading="lazy"></div><p class="cm-name">${esc(short(b.name))}</p><p>removed</p><button type="button" class="cm-near" data-back="${b.want}">Put back ×${b.n}</button></div>`]), items.length || gone.length ? [] : [['none', '<div class="cm-none"><b>This list is empty.</b><span>Click a card on the left to put it here, or import a deck list.</span></div>']]));
  }
  function drawHead() {
    const el = $('#cm-head'); if (!el) return;
    const p = plan(), items = live(), n = sum(items, x => x.n), cost = CAT.loaded ? sum(items, x => x.n * costOf(x)) : 0, noPrice = CAT.loaded ? items.filter(x => !costOf(x)).length : 0, dis = work ? 'disabled' : '';
    const changes = [p.add.length && plural(p.add.length, 'new card'), p.remove.length && `${p.remove.length} removed`, (p.groups.size || p.edit.length) && `${sum([...p.groups.values()], g => g.wants.length) + p.edit.length} changed`].filter(Boolean), secs = Math.max(5, Math.round(CMC.seconds(p.pages) / 5) * 5);
    put(el, `<div class="cm-bar1"><label class="cm-pick"><span class="visually-hidden">Another list</span><select data-goto ${dis}>${(E.lists.length ? E.lists : [{ id: E.id, name: E.name }]).map(l => `<option value="${l.id}" ${l.id === E.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label><button type="button" class="cm-link" data-act="rename" ${dis}>Rename</button>
        <p><b class="cm-n">${items.length}</b> ${items.length === 1 ? 'card' : 'cards'}, <b class="cm-n">${n}</b> ${n === 1 ? 'copy' : 'copies'}</p><p class="cm-worth">${cost ? `about <b class="cm-n">${eur(cost)}</b> <small>${noPrice ? `without ${plural(noPrice, 'card')} that has no price` : 'usual prices, without post'}</small>` : ''}</p></div>
      <div class="cm-bar2"><button type="button" class="cm-btn ${p.pages ? 'cream' : ''}" data-act="save" ${dis || (p.pages ? '' : 'disabled')}><b>${p.pages ? 'Save on Cardmarket' : 'Everything is saved'}</b><small>${p.pages ? `${words(changes)}, about ${secs} seconds` : 'the same as on Cardmarket'}</small></button>
        <button type="button" class="cm-btn" data-act="undo" title="Take back the last step (Ctrl+Z)" ${dis || (E.past.length ? '' : 'disabled')}>${ICON.undo} Undo</button>${p.pages ? `<button type="button" class="cm-btn" data-act="drop" ${dis}>Drop all changes</button>` : ''}
        <button type="button" class="cm-btn" data-act="cheap" ${dis || (items.length ? '' : 'disabled')}><b>${p.pages ? 'Save and find the cheapest cart' : 'Find the cheapest cart'}</b></button>
        <span class="cm-gap"></span><button type="button" class="cm-pill${stats ? ' on' : ''}" data-act="stats" aria-pressed="${stats}">Stats</button><button type="button" class="cm-pill" data-act="io" ${dis}>Import / Export</button><button type="button" class="cm-pill" data-act="asnew" ${dis || (items.length ? '' : 'disabled')}>Save as new list</button><button type="button" class="cm-del" data-act="clear" ${dis || (items.length ? '' : 'disabled')}>Clear all</button></div>${progress()}${messages()}`);
    const st = $('#cm-stats'); st.hidden = !stats || !items.length || !CAT.loaded; if (!st.hidden) put(st, chart(items));
    $('#cm-list')?.classList.toggle('busy', !!work);
  }
  function draw() { if (!$('#cm-list') || !E) return; drawHead(); drawList(); drawPills(); drawFound(); }

  // versions, language and condition of one card
  function itemDialog(x, c) {
    const isNew = !x, card = c || cardOf(x); if (!card) return;
    let sel = x ? (x.products || []).slice() : [];
    const list = CAT.versions(card).concat(sel.map(CAT.product).filter(p => p && !CAT.seen(p))), low = CAT.price(CAT.cheapest(card, list.filter(p => !CAT.isAsia(p)).length ? list.filter(p => !CAT.isAsia(p)) : list));
    let langs = x ? x.langs.slice() : null, cond = x ? x.cond : S.wantCond;
    const html = () => `<div class="cm-vhead"><h2>${esc(card.name)} <span>${card.code}</span></h2><button type="button" class="cm-btn small" data-d="ok"><b>${isNew ? 'Close' : 'Done'}</b></button></div>
      ${isNew ? '<p class="cm-dim">Click a version to put exactly that one on your list.</p>' : `<label class="cm-any"><input type="checkbox" data-d="any" ${sel.length ? '' : 'checked'}><span><b>Any version is fine</b><small>The cheapest one gets bought. Or pick the versions you accept:</small></span></label>`}
      <div class="cm-vers">${list.map(p => { const l = CAT.label(p), cost = CAT.price(p), more = cost - low, close2 = cost && low && !p.plain && more <= S.near; return `<button type="button" class="cm-vt${sel.includes(p.id) ? ' on' : ''}" data-d="ver" data-id="${p.id}" aria-pressed="${sel.includes(p.id)}" style="--cm-v:${l.colour}"><img class="cm-pic" src="${CAT.picture(p)}" alt="" loading="lazy"><b>${esc(l.kind)}</b><small>${esc(l.set)} ${l.v}</small><strong class="cm-n">${cost ? eur(cost) : 'no price'}</strong>${close2 ? `<em>${more > 0.004 ? `only ${eur(more)} more` : 'same price'}</em>` : ''}</button>`; }).join('')}</div>
      ${isNew ? '' : `<div class="cm-opts"><div><b>Languages</b><div class="cm-row">${[1, 2, 7, 6, 11, 10].filter(l => !CM.hidden(l) || langs.includes(l)).map(l => `<button type="button" class="cm-chip${langs.includes(l) ? ' on' : ''}" data-d="lang" data-id="${l}" aria-pressed="${langs.includes(l)}">${CM.flag(l)} ${CM.LANGS[l][0]}</button>`).join('')}${langs.length ? '' : '<span class="cm-dim">any language</span>'}</div></div><label><b>At least</b><select data-cond>${COND.map((n, i) => (i ? `<option value="${i}" ${cond === i ? 'selected' : ''}>${n}</option>` : '')).join('')}</select></label></div>`}`;
    const el = dialog(html(), (d, b, box) => {
      if (d === 'ver') {
        const id = +b.dataset.id;
        if (isNew) { addCard(card, [id]); b.classList.add('on'); return; }
        sel = sel.includes(id) ? sel.filter(y => y !== id) : [...sel, id];
        if (sel.length && CAT.isAsia(CAT.product(id)) && !langs.some(l => !WEST.includes(l))) langs = [7];
      } else if (d === 'any') sel = [];
      else if (d === 'lang') { const l = +b.dataset.id; langs = langs.includes(l) ? langs.filter(y => y !== l) : [...langs, l]; }
      else if (d === 'ok') { close(); return; }
      const pic = box.scrollTop; box.innerHTML = html(); box.scrollTop = pic;
      if (!isNew) { step(); Object.assign(x, { products: x.products === null && !sel.length && d === 'lang' ? null : sel.slice(), langs: langs.slice(), cond }); touched(); }
    });
    el.classList.add('wide');
    el.addEventListener('change', e => { if (e.target.dataset.cond !== undefined) { cond = +e.target.value; step(); x.cond = cond; touched(); } });
  }
  function ioDialog() {
    const coded = live().filter(x => x.code), left = live().length - coded.length; // DON!! cards have no code, neither side could read them
    const text = f => coded.map(x => (f === 'cm' ? `${x.n} ${short(x.name)} ${x.code}` : `${x.n}x${x.code}`)).join('\n'); let fmt = 'op';
    const el = dialog(`<div class="cm-vhead"><h2>Import and export</h2><button type="button" class="cm-btn small" data-d="ok">Close</button></div><div class="cm-half"><div><h3>Import</h3><textarea data-in rows="14" spellcheck="false" placeholder="4xOP14-118&#10;4 Nami (EB05-055)"></textarea><p class="cm-dim" data-read>Paste a deck list, one card per line.</p><div class="cm-row"><button type="button" class="cm-btn cream" data-d="add" disabled><b>Add these cards</b></button><button type="button" class="cm-btn" data-d="replace" disabled>Replace the whole list</button></div></div>
      <div><h3>Export</h3><textarea data-out rows="14" readonly>${esc(text('op'))}</textarea><p class="cm-dim">Works in OPlayTCG's import.${left ? ` Without ${plural(left, 'DON!! card')}, they have no code.` : ''}</p><div class="cm-row"><button type="button" class="cm-btn" data-d="copy">Copy</button><button type="button" class="cm-link" data-d="fmt">With names, for Cardmarket</button></div></div></div>`, (d, b, box) => {
      const got = CAT.parse($('[data-in]', box).value);
      if (d === 'ok') close();
      else if (d === 'copy') { const o = $('[data-out]', box); o.select(); (navigator.clipboard ? navigator.clipboard.writeText(o.value) : Promise.reject()).catch(() => document.execCommand('copy')); b.textContent = 'Copied'; }
      else if (d === 'fmt') { fmt = fmt === 'op' ? 'cm' : 'op'; $('[data-out]', box).value = text(fmt); b.textContent = fmt === 'op' ? 'With names, for Cardmarket' : 'Codes only, for OPlayTCG'; }
      else if (got.cards.length) {
        step();
        if (d === 'replace') E.items.forEach(x => { x.n = 0; });
        for (const { card, n } of got.cards) { const x = E.items.find(y => cardOf(y) === card); if (x) x.n = d === 'replace' ? n : x.n + n; else E.items.push(fresh(card, n)); }
        E.items = E.items.filter(x => x.want || x.n > 0); close(); touched();
      }
    });
    el.classList.add('wide');
    $('[data-in]', el).addEventListener('input', e => { const r = CAT.parse(e.target.value); $('[data-read]', el).textContent = e.target.value.trim() ? `${plural(r.cards.length, 'card')}, ${plural(sum(r.cards, x => x.n), 'copy', 'copies')} recognised.${r.odd.length ? ` Not understood: ${r.odd.slice(0, 3).join(' / ')}` : ''}` : 'Paste a deck list, one card per line.'; $$('[data-d="add"],[data-d="replace"]', el).forEach(b => { b.disabled = !r.cards.length; }); });
    $('[data-in]', el).focus();
  }

  async function save(then) {
    const p = plan(); if (!p.pages) { if (then) then(); return; }
    const go = async () => {
      error = note = code = '';
      const r = await job('Opening the list', say => CMC.applyChanges(E.id, E.base, E.items, say), draw);
      if (!r) { // some of it may be saved already
        if (!code || code === 'form') { const said = error; await rebase(true); error = plan().pages ? `${/[.!?]$/.test(said) ? said : `${said}.`} What was saved before that counts, the rest is still marked here: press Save again.` : ''; note = plan().pages ? '' : 'Saved on Cardmarket.'; draw(); }
        return;
      }
      E.base = r.rows.map(x => Object.assign(x, { k: x.want }));
      // chosen versions are known better here than the list page can tell
      E.base.forEach(b => { const x = E.items.find(y => y.want === b.want); if (x && x.products && b.products === null) b.products = x.products.slice(); });
      E.items = copyOf(E.base); E.past = []; await big.del(`draft:${E.id}`).catch(() => {}); await remember(E.id, E.name, E.base);
      if (r.notes.length) error = r.notes.join(' '); else note = 'Saved on Cardmarket.';
      draw(); if (then && !r.notes.length) then();
    };
    if (E.base.length > 2 && p.remove.length > E.base.length / 2) dialog(`<h2>Remove ${plural(p.remove.length, 'card')}?</h2><p>That is most of this list. On Cardmarket they are gone after saving.</p><div class="cm-row end"><button type="button" class="cm-btn cream" data-d="yes"><b>Yes, save it like this</b></button><button type="button" class="cm-btn" data-d="no" autofocus>Not yet</button></div>`, d => { close(); if (d === 'yes') go(); });
    else go();
  }
  // somebody (another tab) changed the list: take the new version and put the changes made here on top of it
  async function rebase(quiet) {
    const got = await job('Loading the list again', () => CMC.wantsList(E.id), draw); if (!got) return false;
    const was = new Map(E.base.map(b => [b.want, b])), mineNow = new Map(E.items.filter(x => x.want).map(x => [x.want, x])), base = got.rows.map(x => Object.assign(x, { k: x.want }));
    // cards added from here a moment ago are on the list already
    const taken = new Set(); E.items.filter(x => !x.want && x.n > 0).forEach(x => { const r = base.find(y => !was.has(y.want) && !taken.has(y.want) && CMC.sameCard(x, y)); if (r) { taken.add(r.want); mineNow.set(r.want, x); was.set(r.want, r); x.want = r.want; } });
    const items = copyOf(base).map(x => {
      const o = was.get(x.want), m = mineNow.get(x.want); if (!o) return x; // new on Cardmarket
      if (!m || m.n < 1) return Object.assign(x, { n: 0 });
      for (const f of ['n', 'cond', 'price']) if (m[f] !== o[f]) x[f] = m[f];
      if (m.langs.join() !== o.langs.join()) x.langs = m.langs.slice();
      if ((m.products || []).join() !== (o.products || []).join()) x.products = m.products && m.products.slice();
      return x;
    });
    E.past = []; E.base = base; E.items = items.concat(copyOf(E.items.filter(x => !x.want))); E.items.forEach(x => { const c = cardOf(x); if (c) x.meta = c.meta; });
    if (!quiet) { error = code = ''; note = 'This is the list as it is on Cardmarket now, with your changes on top.'; } touched(); return true;
  }
  const acts = {
    reload: () => rebase(),
    hide: () => { error = note = code = ''; draw(); },
    save: () => save(), undo: () => { if (E.past.length) { E.items = E.past.pop(); touched(); } }, drop: () => { step(); E.items = copyOf(E.base); touched(); },
    cheap: () => save(() => toOptimizer(E.id)), stats: () => { stats = !stats; draw(); }, io: () => ioDialog(),
    clear: () => { step(); E.items.forEach(x => { x.n = 0; }); E.items = E.items.filter(x => x.want); touched(); },
    clearf: () => { F = Object.assign(cleanF(), { q: F.q, sort: F.sort }); panel = ''; seek(); draw(); },
    rename: () => askName(`Rename "${E.name}"`, E.name, 'Rename it', async n => { const ok = await job('Renaming the list', () => CMC.renameList(E.id, n), draw); if (ok) { E.name = ok; const l = E.lists.find(x => x.id === E.id); if (l) l.name = ok; note = 'Renamed.'; draw(); } }),
    asnew: () => askName('Save as a new list', `${E.name.slice(0, 26)} 2`, 'Create it on Cardmarket', async name => {
      const some = live().filter(x => x.products === null).length; // the list page does not tell which versions were picked
      const l = await job(`Creating ${name}`, say => make(name, live().map(x => Object.assign({}, x, { want: '', meta: (cardOf(x) || {}).meta, products: x.products || [] })), say), draw);
      if (l) { if (some) l.notes.push(`${plural(some, 'card')} had some versions picked, here ${some === 1 ? 'it accepts' : 'they accept'} any version.`); goTo(l, `"${l.name}" is on Cardmarket.`); }
    }),
  };

  function mountList(box) {
    if (!E || E.id !== listId()) {
      E = readPage(); error = note = code = '';
      try { const [id, text, bad] = JSON.parse(sessionStorage.getItem('cm:note') || '[]'); sessionStorage.removeItem('cm:note'); if (id === E.id) { if (bad) error = text; else note = text; } } catch (e) { /* no message */ }
    }
    F = F || cleanF();
    box.classList.add('cm-ui');
    box.innerHTML = `<div class="cm-edit"><section class="cm-find"><div class="cm-q">${ICON.search}<input type="search" id="cm-q" placeholder="Search by name, code or archetype" autocomplete="off" spellcheck="false" enterkeyhint="search" aria-label="Search cards"></div><div id="cm-pills"></div><div id="cm-choices" hidden></div>
        <div class="cm-meta"><span id="cm-count"></span><label>Sorted by <select id="cm-sorted"><option value="new">newest first</option><option value="price">cheapest first</option><option value="dear">dearest first</option><option value="cost">cost</option><option value="name">name</option></select></label></div><div id="cm-found"></div></section>
      <section id="cm-list"><div id="cm-head"></div><div id="cm-stats" hidden></div><div id="cm-mine"></div></section></div><p class="cm-foot">Click a card on the left to add it. <a href="${base()}">All want lists</a> · <a href="#original">Show Cardmarket's own page</a></p>`;
    $('#cm-q').value = F.q; $('#cm-sorted').value = F.sort;
    let t = 0;
    $('#cm-q').addEventListener('input', e => { F.q = e.target.value; clearTimeout(t); t = setTimeout(() => { seek(); drawPills(); drawFound(); $('#cm-found').scrollTop = 0; }, 60); });
    $('#cm-q').addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
    $('#cm-found').addEventListener('scroll', e => { const el = e.target; if (shown < found.length && el.scrollTop + el.clientHeight > el.scrollHeight - 900) drawFound(true); }, { passive: true });
    box.addEventListener('change', e => { if (e.target.id === 'cm-sorted') { F.sort = e.target.value; seek(); drawFound(); $('#cm-found').scrollTop = 0; } else if (e.target.dataset.goto !== undefined) location.href = `${base()}/${e.target.value}`; });
    box.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b || b.disabled) return; const d = b.dataset;
      if (d.add) addCard(CAT.byMeta(d.add));
      else if (d.vers) itemDialog(null, CAT.byMeta(d.vers));
      else if (d.item) itemDialog(E.items.find(x => x.k === d.item));
      else if (d.n) { const x = E.items.find(y => y.k === d.n); if (x) setN(d.n, x.n + +d.by); }
      else if (d.back) { const o = E.base.find(x => x.want === d.back), x = E.items.find(y => y.want === d.back); step(); if (x) x.n = o.n; else E.items.push(copyOf([o])[0]); touched(); }
      else if (d.pill) { panel = panel === d.pill ? '' : d.pill; drawPills(); }
      else if (d.choice !== undefined) { if (panel === 'max') F.max = F.max === +d.choice ? 0 : +d.choice; else F[panel] = F[panel].map(String).includes(d.choice) ? F[panel].filter(x => String(x) !== d.choice) : [...F[panel], d.choice]; seek(); drawPills(); drawFound(); $('#cm-found').scrollTop = 0; }
      else if (acts[d.act]) acts[d.act](b);
    });
    draw();
    recall(); remember(E.id, E.name, E.base);
    CAT.ready().then(() => { CMC.resolve(E.base); CMC.resolve(E.items); E.base.concat(E.items).forEach(x => { const c = cardOf(x); if (c) x.meta = c.meta; }); seek(); draw(); return CAT.details().catch(() => { noDetails = true; draw(); }); }, e => { error = e.message; draw(); });
    CM.late.get(`draft:${E.id}`).then(d => {
      if (!d || E.past.length || plan().pages) return;
      if (d.of === stamp(E.base)) { E.items = copyOf(d.items); note = 'Your changes from last time are back. They are not on Cardmarket yet.'; draw(); } else big.del(`draft:${E.id}`);
    }).catch(() => {});
  }
  document.addEventListener('keydown', e => {
    if (!$('#cm-list') || dlg) return; const typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
    if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !typing) { e.preventDefault(); acts.undo(); }
    if (e.key === '/' && !typing) { e.preventDefault(); $('#cm-q').focus(); }
  });
  addEventListener('beforeunload', e => { if (work && E) e.preventDefault(); });

  CAT.onRenew(() => { if ($('#cm-list') && E) { E.base.concat(E.items).forEach(x => { const c = cardOf(x); if (c) x.meta = c.meta; }); seek(); draw(); } if ($('#cm-lists')) drawHome(); });
  const plainHash = () => ['', '#', '#lists'].includes(location.hash);
  PAGES.add({ name: 'list', id: 'cm-editor', title: 'Want list', when: () => S.lists && !!listId() && plainHash(), mount: mountList });
  PAGES.add({ name: 'lists', id: 'cm-lists', title: 'Want lists', when: () => HOME.test(location.pathname) && ((S.lists && plainHash()) || !!handed()), mount(box) {
    box.classList.add('cm-ui');
    box.addEventListener('click', e => { const b = e.target.closest('button[data-act]'); if (b && !b.disabled && homeActs[b.dataset.act]) homeActs[b.dataset.act](b); });
    drawHome();
    CMC.lists(true).then(l => { tiles = l; drawHome(); }, e => { error = e.message; drawHome(); });
    recall().then(drawHome); CAT.ready().then(drawHome, () => {}); CAT.details().catch(() => {});
    takeOver();
  } });
  // the way back from Cardmarket's own page
  function original() {
    let a = $('#cm-back'); const on = S.lists && location.hash === '#original' && (listId() || HOME.test(location.pathname));
    if (!on) { if (a) a.remove(); return; }
    if (a) return;
    a = document.createElement('p'); a.id = 'cm-back'; a.innerHTML = '<a href="#lists">Back to the new look</a>'; ($('.page-title-container') || $('main').firstElementChild).before(a);
  }
  CM.ready(() => { original(); addEventListener('hashchange', original); });
  CM.on(['lists'], () => PAGES.go());
  CM.on(['hide', 'asiaSets', 'near'], () => { if ($('#cm-list') && CAT.loaded) { seek(); draw(); } if ($('#cm-lists')) drawHome(); });
  return { remember, recall, make, fresh, get dirty() { return !!(E && plan().pages); }, _test: { get E() { return E; }, plan } };
})();
/* "What does this seller have for you?": on a seller's page all want lists at once, in place of Cardmarket's wants filter
   that takes one list at a time. That filter is asked for every list, one page each, and the answers come together here:
   every offer once, which lists want it, how many copies are still missing, and what all of it costs with post. Every offer
   has a checkbox, and the cart gets exactly what is shown and ticked: a list picked on top leaves out all the others.
   Buying goes through CMC.addPackage, the same way the optimizer fills the cart. */
const SHOP = (() => {
  const { $, $$, S, esc, eur, plural, sum, big, keyed, put } = CM;
  const at = location.pathname.match(/^\/\w+\/OnePiece\/Users\/([^/]+)(\/Offers\/Singles)?\/?$/);
  if (!at) return {};
  const seller = decodeURIComponent(at[1]), KEEP = 30 * 60e3, TILES = 20 * 60e3; // results of a shop, and the overview of the lists, are used again that long
  let st = null; // { at, lists: [{ id, name, items }], hits: [offer + for: [[list, number of the want]]], cart: [{ n, seller, price, code }], done, pick }
  let work = null, error = '', code = '', from = 0, tracked = false;
  /* What is chosen, kept with the shop, so a reload does not lose it. only: the list picked on top; choose: what is ticked by
     itself ('all' = as many as are missing, 'fair' = only at about the usual price, 'letter' = the best bargains that fit into
     a cheap letter, 'none'); on, n: ticks and copies set by hand, by offer. */
  const fresh = () => ({ only: '', choose: 'all', on: {}, n: {} });
  let pick = fresh();
  const marks = new Map(); // what became of an offer in the cart
  const ago = ts => { const m = Math.round((Date.now() - ts) / 60e3); return m < 1 ? 'just now' : `${m} min ago`; };

  /* ---------- my want lists ---------- */
  const listed = () => { const t = CM.load('cm:tiles', null); return t && Date.now() - t.at < TILES ? t : null; };
  const changed = (k, l, t) => !k || (k.at < t.at && (k.items.length !== l.wants || sum(k.items, x => x.n) !== l.copies)); // read before, but the list has other numbers now
  const picked = t => t.tiles.filter(l => l.wants && !S.shopSkip.includes(l.id));
  async function wants(say) {
    let t = listed();
    if (!t) { say('Reading your want lists'); t = { at: Date.now(), tiles: (await CMC.lists(false)).map(({ id, name, wants, copies }) => ({ id, name, wants, copies })) }; CM.save('cm:tiles', t); }
    const out = [];
    for (const l of picked(t)) {
      let k = (await LISTS.recall())[l.id];
      if (changed(k, l, t)) { say(`Reading ${l.name}`); k = await read(l); }
      out.push({ id: l.id, name: l.name, items: k.items });
    }
    return out;
  }
  const read = async l => { await LISTS.remember(l.id, l.name, (await CMC.wantsList(l.id)).rows); return (await LISTS.recall())[l.id]; };
  const fits = (x, w) => CMC.sameCard(x, w) && !(w.products && w.products.length && x.pid && !w.products.includes(x.pid)) && (!w.langs.length || !x.lang || w.langs.includes(CMC.LANGS[x.lang])) && !(CMC.CONDS[x.cond] > w.cond);

  /* ---------- the check ---------- */
  async function check() {
    if (work) return;
    const me = work = { text: 'Starting', i: 0, n: 1 }; error = code = ''; marks.clear(); st = null; // ticks set by hand stay
    CMC.begin(); CMC.history.set(CM.load('cmo3:opened', []));
    const say = text => { me.text = text; draw(); };
    try {
      const lists = await wants(say), s = st = { at: Date.now(), lists, hits: [], cart: [], through: 0, pick };
      me.n = lists.length;
      if (CMC.cartCount(document) !== 0) { say('Looking at what is in your cart'); s.cart = await CMC.cartList() || []; }
      for (const [i, l] of lists.entries()) {
        me.i = i + 1; say(`Looking for ${l.name}`);
        for (let page = 1, more = true; more && page <= 6; page++) {
          const r = await CMC.shopPage(seller, l.id, page); more = r.more;
          // Cardmarket says it fits the list, but the list as it is remembered does not know it: the list was changed
          if (!l.fresh && r.rows.some(x => !l.items.some(w => fits(x, w)))) { l.items = (await read(l)).items; l.fresh = true; }
          for (const x of r.rows) { let h = s.hits.find(y => y.id === x.id); if (!h) s.hits.push(h = Object.assign(x, { for: [] })); if (!h.for.some(f => f[0] === l.id)) h.for.push([l.id, l.items.findIndex(w => fits(x, w))]); }
          draw();
        }
        s.through = i + 1;
      }
      s.done = true; keep();
    } catch (e) { if (e.code !== 'stopped') { error = e.message; code = e.code || ''; console.warn('cardmarket script', e); } }
    finally { CM.save('cmo3:opened', CMC.history.get()); work = null; draw(); }
  }
  // the last shops with what was ticked, so going back and forth costs nothing
  async function keep() { const all = await big.get('shops').catch(() => null) || {}; all[seller] = st; const old = Object.entries(all).filter(([, v]) => Date.now() - v.at < KEEP).sort((a, b) => b[1].at - a[1].at).slice(0, 12); await big.set('shops', Object.fromEntries(old)).catch(() => {}); }
  let later = 0; const chosen = () => { draw(); clearTimeout(later); later = setTimeout(() => { later = 0; if (st && st.done) keep(); }, 300); }; // after every change by hand
  addEventListener('pagehide', () => { if (later && st && st.done) { clearTimeout(later); later = 0; CM.late.set(`pick:${seller}`, pick); } }); // left right after a tick

  /* ---------- what to take ----------
     For every want the cheapest offers that fit it; copies that already lie in the cart count, whoever sells them. */
  const usual = h => { const p = CAT.loaded && CAT.product(h.pid); return p ? CAT.price(p) : 0; }, fair = h => !usual(h) || h.price <= usual(h) * 1.1 + 0.05;
  /* What the plain card usually costs, when this is another version of it (0 = it is the plain one, or nothing is known).
     A list that takes any version means the plain card, not an alt art for 40 €: such ones are shown, but never ticked by
     themselves, unless the list asks for exactly this version. */
  const plain = h => { const p = CAT.loaded && CAT.product(h.pid), c = p && !p.plain && CAT.byMeta(p.meta), q = c && CAT.cheapest(c, c.products.filter(x => !CAT.isAsia(x))); return q && q.id !== p.id ? CAT.price(q) : 0; };
  const dear = (h, w) => !(w && w.products && w.products.length) && plain(h) > 0 && h.price > plain(h) + S.near;
  const shown = h => !pick.only || h.for.some(f => f[0] === pick.only);
  function allot() {
    const left = new Map(st.hits.map(h => [h.id, h.qty])), take = new Map(), more = new Map(), has = new Map(), got = new Map(), need = new Map(); // more: copies of dear versions that would still be missing
    for (const r of st.cart) if (r.code) has.set(r.code, (has.get(r.code) || 0) + r.n);
    for (const l of st.lists) l.items.forEach((w, i) => {
      const hits = st.hits.filter(h => h.for.some(f => f[0] === l.id && f[1] === i)).sort((a, b) => a.price - b.price); if (!hits.length) return;
      const c = Math.min(w.n, has.get(w.code) || 0); if (c) has.set(w.code, has.get(w.code) - c); got.set(`${l.id}|${i}`, c);
      if (pick.only && l.id !== pick.only) return;
      let n = w.n - c; need.set(`${l.id}|${i}`, n);
      for (const [to, some] of [[take, hits.filter(h => !dear(h, w))], [more, hits.filter(h => dear(h, w))]]) for (const h of some) {
        const lot = h.lot || 1, k = Math.floor(Math.min(n, left.get(h.id)) / lot) * lot; if (k > 0) { to.set(h.id, (to.get(h.id) || 0) + k); left.set(h.id, left.get(h.id) - k); n -= k; }
      }
    });
    const small = pick.choose === 'letter' && fit ? bargains(take, fit) : null;
    const auto = h => (small ? small.get(h.id) || 0 : pick.choose === 'none' || (pick.choose === 'fair' && !fair(h)) ? 0 : take.get(h.id) || 0);
    const most = h => Math.floor(h.qty / (h.lot || 1)) * (h.lot || 1), ticked = h => shown(h) && most(h) > 0 && (h.id in pick.on ? pick.on[h.id] : auto(h) > 0);
    // as many as it is when ticked; another offer of a card that is covered already: what is missing once those are unticked
    const known = h => pick.n[h.id] || auto(h) || take.get(h.id) || more.get(h.id) || 0, keys = h => h.for.filter(f => !pick.only || f[0] === pick.only).map(f => f.join('|'));
    const missing = h => { const k = keys(h); return sum(k, x => need.get(x) || 0) - sum(st.hits.filter(o => o !== h && ticked(o) && keys(o).some(x => k.includes(x))), o => known(o) || 1); };
    const copies = h => { const lot = h.lot || 1; return Math.min(most(h), known(h) || Math.max(lot, Math.floor(missing(h) / lot) * lot)); };
    const odd = h => h.for.every(([id, i]) => (pick.only && id !== pick.only) || dear(h, (st.lists.find(l => l.id === id) || { items: [] }).items[i])); // every list that wants it means the plain card
    return { got, take, more, ticked, copies, odd, n: h => (ticked(h) ? copies(h) : 0) };
  }
  let tiers = null; // country the post goes to -> its steps from here; null = not known yet
  const mine = () => { const l = st.cart.filter(r => r.seller === seller); return [sum(l, r => r.n), sum(l, r => r.n * (r.price || 0))]; }; // copies and worth of what is in the cart from here
  /* Up to 4 cards travel from Germany for 1,55 €, the fifth makes it 7,99 €. When a cheaper letter saves at least 1 €, it is
     offered: with the best bargains that fit into it. */
  let fit = null;
  function cheaper(B) {
    const t = tiers && [...tiers.values()][0]; if (!t || !B.n) return null;
    const list = tracked ? t.tracked : t.all, [n0, v0] = mine(), now = CMO.shipFor(list, n0 + B.n, v0 + B.v);
    return now ? list.filter(x => x.price < now.price - 1 && x.maxCards > n0 && x.maxValue > v0).sort((a, b) => b.price - a.price || b.maxCards - a.maxCards)[0] || null : null;
  }
  function bargains(take, m) { // take has nothing of the dear versions
    let [n, v] = mine(); const out = new Map(), gain = h => (usual(h) ? usual(h) - h.price : 0);
    for (const h of st.hits.filter(h => take.get(h.id)).sort((a, b) => gain(b) - gain(a) || b.price - a.price)) {
      const lot = h.lot || 1; let k = 0; while (k + lot <= take.get(h.id) && n + lot <= m.maxCards && v + lot * h.price <= m.maxValue + 1e-9) { k += lot; n += lot; v += lot * h.price; }
      if (k) out.set(h.id, k);
    }
    return out;
  }
  function bill(A) { // cards, and the post they add to what is already in the cart from this seller
    const l = st.hits.map(h => [h, A.n(h)]).filter(x => x[1]), n = sum(l, x => x[1]), v = sum(l, x => x[1] * x[0].price), [n0, v0] = mine();
    const post = [...(tiers || [])].map(([to, t]) => { const list = tracked ? t.tracked : t.all, a = CMO.shipFor(list, n0 + n, v0 + v), b = n0 ? CMO.shipFor(list, n0, v0) : null; return a && n ? [to, a.price - (b ? b.price : 0), CMO.shipFor(list, n0 + n + 1, v0 + v), a] : null; }).filter(Boolean);
    return { n, v, post, n0, v0, usual: l.every(([h]) => usual(h)) ? sum(l, x => x[1] * usual(x[0])) : 0 };
  }

  /* ---------- into the cart ---------- */
  async function fill() {
    if (work || !st) return;
    const A = allot(), by = new Map(), want = new Map(st.hits.map(h => [h.id, A.n(h)]).filter(x => x[1])), count = sum([...want.values()], x => x); // fixed now: shown and ticked
    for (const h of st.hits) if (want.has(h.id)) { const l = pick.only || h.for[0][0]; if (!by.has(l)) by.set(l, []); by.get(l).push([h, want.get(h.id)]); }
    if (!count) return;
    const me = work = { text: `Putting ${plural(count, 'card')} in your cart`, i: 0, n: by.size, cart: true }; error = code = ''; marks.clear();
    CMC.begin(null, true); CMC.history.set(CM.load('cmo3:opened', [])); draw();
    const took = r => r.forEach((x, id) => {
      const h = st.hits.find(y => y.id === id), n = want.get(id), in1 = x.kind === 'added' ? n : x.kind === 'part' ? x.has : 0; marks.set(id, Object.assign({ asked: n }, x));
      if (in1) { st.cart.push({ n: in1, seller, price: h.price, code: h.code }); h.qty -= in1; h.mine = (h.mine || 0) + in1; delete pick.on[id]; delete pick.n[id]; }
      if (x.kind === 'gone') h.qty = 0; if (x.kind === 'fewer') h.qty = x.qty; if (x.price) h.price = x.price;
      if (x.cart != null) CMC.showTotal(x.cart);
    });
    try {
      for (const [list, l] of by) { me.i++; draw(); took(await CMC.addPackage(seller, list, l.map(([h, n]) => ({ id: h.id, qty: n, price: h.price, have: 0, code: h.code, name: h.name })), null)); }
    } catch (e) { if (e.done) took(e.done); if (e.code !== 'stopped') { error = e.message; code = e.code || ''; console.warn('cardmarket script', e); } }
    finally { CM.save('cmo3:opened', CMC.history.get()); work = null; keep(); draw(); }
  }

  /* ---------- drawing ---------- */
  const SAID = { added: () => 'in your cart', part: x => `only ${x.has} went in`, gone: () => 'sold in the meantime', fewer: x => `only ${x.qty} left`, price: x => `now ${eur(x.price)}, look again`, failed: x => x.msg || 'Cardmarket did not take it', unsure: () => 'look into your cart' };
  function row(h, A) {
    const p = CAT.loaded && CAT.product(h.pid), l = p && CAT.label(p), often = usual(h), on = A.ticked(h), n = A.n(h), few = A.copies(h), other = A.odd(h) ? plain(h) : 0, off = work ? 'disabled' : '', m = marks.get(h.id), name = h.name.replace(CAT.CODE, '').replace(/\s*\(V\.\d+\)\s*$/, '').trim(), lang = CMC.LANGS[h.lang];
    const lists = h.for.map(([id, i]) => { const x = st.lists.find(y => y.id === id), w = x && x.items[i], c = A.got.get(`${id}|${i}`) || 0; return x ? `<span class="cm-shfor" title="${esc(w ? `${x.name}: ${plural(w.n, 'copy', 'copies')}${c ? `, ${c} already in your cart` : ''}` : x.name)}">${w ? `<b>${w.n - c}</b> for ` : ''}${esc(x.name)}${c ? ` <i>${c >= w.n ? 'all' : c} in your cart</i>` : ''}</span>` : ''; }).join('');
    const lot = h.lot || 1, max = Math.floor(Math.min(h.qty, 24) / lot) * lot, tell = h.lot > 1 || h.min ? `<small class="cm-shsays">${esc(h.note)}</small>` : '', said = m ? `<em class="${m.kind === 'added' ? 'ok' : 'bad'}">${esc((SAID[m.kind] || SAID.failed)(m))}</em>` : h.mine ? '<em class="ok">in your cart</em>' : '';
    return `<article class="cm-shrow ${on ? '' : 'none'}" style="--cm-v:${l ? l.colour : 'var(--cm-line)'}">${max ? `<input type="checkbox" data-tick="${h.id}" ${on ? 'checked' : ''} ${off} aria-label="Take ${esc(name)} ${esc(h.code || '')}">` : '<i></i>'}<a href="${esc(p ? CAT.link(p) : `${CM.site()}/${h.path}`)}" ${p ? `data-peek="${p.id}"` : ''} class="cm-shpic">${p ? `<img class="cm-pic" src="${CAT.picture(p)}" alt="" loading="lazy">` : ''}</a>
      <div class="cm-shname"><b>${esc(name)}</b><small>${esc(h.code || '')}${l ? ` <span>${esc(l.kind)}${l.v ? ` ${l.v}` : ''}</span>` : ''}</small>${tell}</div>
      <div class="cm-shkind"><span class="article-condition condition-${esc(h.cond.toLowerCase())}"><span class="badge">${esc(h.cond)}</span></span>${lang ? CM.flag(lang) : ''}</div>
      <div class="cm-shlist">${lists}</div>
      <div class="cm-shprice"><b>${eur(h.price)}</b>${often ? `<small class="${h.price <= often * 0.9 ? 'low' : !fair(h) ? 'high' : ''}">usually ${eur(often)}</small>` : ''}${other ? `<small class="high">plain card ${eur(other)}</small>` : ''}</div>
      <div class="cm-shn">${max ? `<select data-n="${h.id}" aria-label="Copies of ${esc(name)}" ${off}>${Array.from({ length: max / lot }, (_, i) => (i + 1) * lot).map(i => `<option value="${i}" ${i === Math.min(few, max) ? 'selected' : ''}>${i}</option>`).join('')}</select><small>of ${h.qty}</small>` : ''}${said}</div>
      <div class="cm-shsum">${n ? eur(n * h.price) : ''}</div></article>`;
  }
  const url = () => `${CM.site()}/Wants`;
  function draw() {
    const main = $('main'); if (!main || !S.shop) { $('#cm-shop')?.remove(); return; }
    let el = $('#cm-shop'); const was = document.activeElement, back = el && was && el.contains(was) && (was.dataset.tick ? `[data-tick="${was.dataset.tick}"]` : was.dataset.n ? `[data-n="${was.dataset.n}"]` : was.dataset.choose ? `[data-choose="${was.dataset.choose}"]` : '');
    if (!el) { el = document.createElement('section'); el.id = 'cm-shop'; el.className = 'cm-ui'; el.innerHTML = '<div class="cm-shtop"></div><div class="cm-shmsg"></div><div class="cm-shpick"></div><div class="cm-shrows"></div><div class="cm-shfoot"></div>'; ($('.page-title-container', main) || $('#Info', main) || main.firstElementChild).after(el); } // a profile page has only the info box
    const per = st ? st.lists.map(l => [l, st.hits.filter(h => h.for.some(f => f[0] === l.id)).length]).filter(x => x[1]) : []; if (pick.only && !work && !per.some(x => x[0].id === pick.only)) pick.only = '';
    const bar = $('#header'); el.style.setProperty('--cm-top', `${bar && getComputedStyle(bar).position === 'fixed' ? Math.round(bar.getBoundingClientRect().height) : 0}px`); // the total stays in view below the site's own bar
    const [top, msg, picks, list, foot] = el.children, A = st && allot(), B = st && bill(A), cards = st ? new Set(st.hits.map(h => h.code || h.name)).size : 0, busy = work && !work.cart, here = st ? st.hits.filter(shown) : [];
    const rest = here.filter(h => A.odd(h) && !A.ticked(h)).length, open = st ? sum([...A.take.values(), ...A.more.values()], x => x) : 0, hand = st && here.some(h => h.id in pick.on || pick.n[h.id]), named = pick.only ? st && st.lists.find(l => l.id === pick.only).name : '';
    const t = listed(), tiles = t ? t.tiles : $$('#IdWantslist option').filter(o => +o.value).map(o => ({ id: o.value, name: o.textContent.trim(), wants: 1 })), n = t ? picked(t).length : tiles.filter(l => !S.shopSkip.includes(l.id)).length;
    const secs = Math.max(5, Math.round(CMC.seconds((t ? 0 : 1) + (n || 6) + (CMC.cartCount(document) ? 1 : 0)) / 5) * 5), again = st && st.done;
    const go = `<button type="button" class="cm-btn ${st && st.hits.length ? '' : 'cream'}" data-sh="check"><b>${again ? 'Check again' : 'Check all my want lists'}</b><small>${n ? `${plural(n, 'list')}, ` : ''}about ${secs} seconds</small></button>`;
    const head = !st && !work ? `<h2>What does ${esc(seller)} have for you?</h2><p>All your want lists at once, no picking one after the other.</p>`
      : !st || (!cards && !st.done) ? `<h2>What does ${esc(seller)} have for you?</h2><p>${busy ? 'Nothing found yet.' : 'Stopped before anything was found.'}</p>`
        : `<h2>${esc(seller)} has ${cards ? `${plural(cards, 'card')} you want` : 'nothing from your want lists right now'}</h2><p>${plural(st.done ? st.lists.length : st.through, 'list')} ${st.done ? `checked ${ago(st.at)}` : `of ${st.lists.length} checked${busy ? ' so far' : ''}`}.${B.n ? ` <b>${plural(B.n, 'copy', 'copies')} ticked</b>${named ? ` for ${esc(named)}` : ''}.` : ''}${rest ? ` ${plural(rest, 'special version')} not ticked, the plain ${rest === 1 ? 'card costs' : 'cards cost'} far less.` : ''}${cards && !open && [...A.got.values()].some(Boolean) ? ' Everything you need from here is in your cart.' : ''}</p>`;
    const post = B ? B.post.map(([to, p, next, m], i) => `<small>${B.n0 && p < 0.005 ? 'no extra post' : `${B.n0 ? 'adds' : i ? 'or' : 'with'} ${eur(p)} post`} to ${esc(POST.COUNTRIES[to])}${m.maxCards < 400 ? `, same letter up to ${plural(m.maxCards, 'card')}` : ''}</small>`).join('') : '';
    const less = B ? cheaper(B) : null, count = less && B.n0 + B.n > less.maxCards, worth = less && B.v0 + B.v > less.maxValue + 1e-9, eu = x => `${String(+x.toFixed(2)).replace('.', ',')} €`;
    const hint = less ? `${count ? `up to ${plural(less.maxCards, 'card')}${worth ? ` for ${eu(less.maxValue)}` : ''}` : `up to ${eu(less.maxValue)} of cards`}: only ${eur(less.price)} post` : '', late = B && B.n && !tiers && from ? '<small>post is loading…</small>' : ''; if (less && (pick.choose !== 'letter' || !fit)) { const again1 = pick.choose === 'letter'; fit = less; if (again1) { draw(); return; } } // after a reload the letter has to be found again
    const inCart = marks.size && [...marks.values()].some(m => m.kind === 'added' || m.kind === 'part');
    put(top, `<div>${head}</div><div class="cm-row">${B && B.n ? `<p class="cm-shsum1"><strong>${eur(B.v + (B.post[0] ? B.post[0][1] : 0))}</strong>${post || late}${B.usual ? `<small class="${B.v > B.usual * 1.1 ? 'high' : B.v < B.usual ? 'low' : ''}">these cards usually cost ${eur(B.usual)}</small>` : ''}${hint ? `<small class="cm-shless">${hint}</small>` : ''}</p>` : ''}
      ${busy ? '<button type="button" class="cm-btn" data-sh="stop"><b>Stop</b><small>keeps what is found</small></button>' : work ? '' : `${B && B.n ? `<button type="button" class="cm-btn cream" data-sh="fill"><b>Put ${B.n === 1 ? 'it' : `these ${B.n}`} in my cart</b><small>only what is ticked, does not pay</small></button>` : inCart ? `<a class="cm-btn cream" href="${CM.site()}/ShoppingCart"><b>Open my cart</b></a>` : ''}${go}`}</div>`);
    const help = { check: 'Open the check', login: 'Open Cardmarket to log in' }[code];
    put(msg, `${work ? `<div class="cm-work" role="status"><b>${esc(work.text)}</b><div class="cm-prog"><i style="width:${Math.round(100 * Math.max(0.05, (work.i - 0.4) / Math.max(1, work.n)))}%"></i></div></div>` : ''}${error ? `<div class="cm-msg bad" role="alert">${esc(error)}${help ? ` <a href="${url()}" target="_blank" rel="noopener">${help}</a>` : ''}</div>` : ''}`);
    const sums = st ? [sum([...A.take.values()], x => x), sum(here.filter(fair), h => A.take.get(h.id) || 0)] : [0, 0], into = pick.choose === 'letter' && fit ? fit : less, cheap = into && sums[0] ? sum([...bargains(A.take, into).values()], x => x) : 0;
    put(picks, (per.length > 1 ? `<button type="button" data-only="" aria-pressed="${!pick.only}">All ${cards}</button>${per.map(([l, k]) => `<button type="button" data-only="${l.id}" aria-pressed="${pick.only === l.id}" title="Shows and takes only what is for ${esc(l.name)}">${esc(l.name)} <b>${k}</b></button>`).join('')}` : '')
      + (st && here.length > 1 && open ? `<span class="cm-shch" role="group" aria-label="Tick">Tick ${[['all', `all ${sums[0]}`, 'As many copies as are missing, without special versions that cost far more than the plain card'], ['fair', `fair prices ${sums[1]}`, 'Only what costs about the usual price or less'], ...(cheap ? [['letter', `cheap letter ${cheap}`, `The best bargains that travel for ${eur(into.price)}`]] : []), ['none', 'none', 'Start from nothing']].map(([k, name, tip]) => `<button type="button" data-choose="${k}" title="${tip}" aria-pressed="${pick.choose === k && !hand}">${name}</button>`).join('')}</span>` : ''));
    /* All offers of a card stand together, cheapest first, the dearest cards on top; special versions come last. The order
       never follows the ticks, so nothing jumps away under the mouse. */
    const cardOf = h => h.code || h.name, top1 = new Map(), open1 = new Set(); here.forEach(h => { const odd = A.odd(h), k = `${odd}${cardOf(h)}`; top1.set(k, Math.max(top1.get(k) || 0, h.price)); if (A.take.has(h.id) || A.more.has(h.id)) open1.add(k); });
    const key = h => `${A.odd(h)}${cardOf(h)}`, rows = here.sort((a, b) => A.odd(a) - A.odd(b) || open1.has(key(b)) - open1.has(key(a)) || top1.get(key(b)) - top1.get(key(a)) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) || a.price - b.price), first = rows.find(h => A.odd(h));
    keyed(list, rows.flatMap(h => [...(h === first ? [['special', '<p class="cm-shhead">Special versions. Your lists take any version, and the plain cards usually cost far less.</p>']] : []), [h.id, row(h, A)]]));
    put(foot, `<button type="button" class="cm-switch" role="switch" aria-checked="${S.shopAuto}" data-sh="auto" title="Opens a page per want list on every seller you look at"><i></i><span>Check every seller by itself</span></button>${tiles.length > 1 ? `<details class="cm-drop"><summary>${S.shopSkip.some(id => tiles.some(l => l.id === id)) ? `${n} of ${tiles.filter(l => l.wants).length} lists` : 'All lists'}</summary><div>${tiles.filter(l => l.wants).map(l => `<label><input type="checkbox" data-skip="${l.id}" ${S.shopSkip.includes(l.id) ? '' : 'checked'}>${esc(l.name)}</label>`).join('')}</div></details>` : ''}`);
    if (back) $(back, el)?.focus({ preventScroll: true });
  }

  /* ---------- the seller's own list below: what of it is wanted, from the lists as they are remembered ---------- */
  async function mark() {
    const all = Object.entries(await LISTS.recall()).filter(([id]) => !S.shopSkip.includes(id)); if (!S.shop || !all.length) return;
    $$('.article-row').forEach(r => {
      const x = CMC.offerOf(r), a = x && $('a[href*="/Products/"]', r); if (!a) return;
      const l = all.map(([, k]) => [k.name, k.items.find(w => fits(x, w))]).filter(y => y[1]); if (!l.length) return;
      let e = $('.cm-wanted', a.parentElement); if (!e) { e = document.createElement('span'); a.after(e); }
      const only = l.every(([, w]) => dear(x, w)); e.className = `cm-wanted${only ? ' soft' : ''}`; e.textContent = `you want ${sum(l, y => y[1].n)}${only ? `, plain card ${eur(plain(x))}` : ''}`; e.title = l.map(([name, w]) => `${name}: ${plural(w.n, 'copy', 'copies')}`).join('\n');
    });
  }

  function tick(id, on) { pick.on[id] = on; marks.delete(id); chosen(); }
  async function start() {
    if (!$('main') || $('header a[href*="/Account"]')?.textContent.trim() === seller) return;
    from = OFFERS.sellerFrom(); tracked = $$('main [title],main [data-bs-original-title]').some(e => /Untracked shipping is not eligible/i.test(e.getAttribute('title') || e.getAttribute('data-bs-original-title') || ''));
    document.addEventListener('click', e => {
      const b = e.target.closest && e.target.closest('#cm-shop [data-sh],#cm-shop [data-only],#cm-shop [data-choose]'), r = !b && e.target.closest && e.target.closest('#cm-shop .cm-shrow');
      if (r && !work && !e.target.closest('a,select,input') && !String(getSelection())) { const t = $('[data-tick]', r); if (t) tick(t.dataset.tick, !t.checked); } // the whole row is a checkbox
      if (!b) return;
      if (b.dataset.only !== undefined) { pick.only = b.dataset.only; chosen(); return; }
      if (b.dataset.choose) { pick.choose = b.dataset.choose; pick.on = {}; pick.n = {}; chosen(); return; }
      ({ check, fill, stop: () => { CMC.stop(); }, auto: () => { CM.set({ shopAuto: !S.shopAuto }); } })[b.dataset.sh]();
    });
    document.addEventListener('change', e => {
      const n = e.target.closest && e.target.closest('#cm-shop [data-n]'), s = e.target.closest && e.target.closest('#cm-shop [data-skip]');
      if (e.target.matches && e.target.matches('#cm-shop [data-tick]')) tick(e.target.dataset.tick, e.target.checked);
      if (n) { pick.n[n.dataset.n] = +n.value; tick(n.dataset.n, true); } // who sets a number wants it
      if (s) CM.set({ shopSkip: s.checked ? S.shopSkip.filter(x => x !== s.dataset.skip) : [...S.shopSkip, s.dataset.skip] });
    });
    draw(); await LISTS.recall(); mark();
    const old = ((await big.get('shops').catch(() => null)) || {})[seller]; if (old && Date.now() - old.at < KEEP && !st && !work) { const p = await CM.late.get(`pick:${seller}`).catch(() => null); pick = old.pick = Object.assign(fresh(), p || old.pick); st = old; if (p) { big.del(`pick:${seller}`).catch(() => {}); keep(); } }
    draw(); post(); CAT.ready().then(() => { draw(); mark(); }, () => {});
    byItself(); document.addEventListener('visibilitychange', byItself);
  }
  async function post() { if (!from) return; const out = new Map(); await Promise.all(OFFERS.dests().map(async to => { try { out.set(to, await POST.tiers(from, to)); } catch (e) { /* then without post */ } })); tiers = new Map(OFFERS.dests().filter(d => out.has(d)).map(d => [d, out.get(d)])); draw(); }
  function byItself() { if (!S.shop || !S.shopAuto || st || work || error || document.visibilityState !== 'visible') return; CMC.history.set(CM.load('cmo3:opened', [])); if (CMC.left() > 60) check(); }
  CM.on(['shopAuto'], () => { draw(); byItself(); });
  CM.on(['shop', 'shopSkip', 'hide', 'near'], () => { draw(); mark(); });
  CM.on(['dests'], post);
  CM.ready(() => setTimeout(start, 0));
  return { check, get state() { return st; } };
})();
/* Optimizer v2 page: header button, the #optimizer-v2 view on the Wants page, the search, the cart, rendering. */
let OPT = null;
const optimizer = () => {
  const ROUTE = '#optimizer-v2', TITLE = 'Optimizer v2 | Cardmarket', HOME = /\/OnePiece\/Wants\/?$/;
  const cartLink = document.querySelector('header a[href*="ShoppingCart"]');
  if (!cartLink) return;

  /* ---------- small tools ---------- */
  const HOUR = 3600e3, WEEK = 7 * 24 * HOUR;
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = x => (isFinite(x) ? x.toFixed(2).replace('.', ',') + ' €' : '-');
  const num = x => x.toFixed(2).replace('.', ',');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const about = s => (s < 50 ? `about ${Math.max(5, Math.round(s / 10) * 10)} seconds` : s < 90 ? 'about a minute' : `about ${Math.round(s / 60)} minutes`);
  const ago = ts => { const m = Math.round((Date.now() - ts) / 60e3); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
  const load = (k, d) => { try { const v = GM_getValue(k); return v === undefined || v === null ? d : v; } catch (e) { return d; } };
  const save = (k, v) => { try { GM_setValue(k, v); } catch (e) { console.warn('optimizer: could not save', k, e); } };
  const sum = (a, f) => a.reduce((n, x) => n + f(x), 0);

  /* ---------- state ---------- */
  const DEFAULTS = { dest: '', dest2: '', dest2Min: 0, customs: false, minSales: 0, anyLang: false, cond: 0, depth: 'normal' };
  function fromOld() { // settings of the 2.x versions
    const o = load('cmo:state', null), s = (o && o.settings) || {};
    return o ? { settings: { dest: s.dest || '', dest2: s.dest2 || '', dest2Min: +s.dest2Min || 0, customs: !!s.includeCustoms, minSales: +s.minSales || 0 }, out: o.excludeSellers || [], tracked: o.trackedSellers || [] } : {};
  }
  const S = Object.assign({ picked: [], cards: [], out: [], tracked: [], settings: {} }, load('cmo3:state', null) || fromOld());
  S.settings = Object.assign({}, DEFAULTS, S.settings);
  const persist = () => save('cmo3:state', { picked: S.picked, cards: S.cards, out: S.out, tracked: S.tracked, settings: S.settings });
  const mem = {
    lists: null, busy: '', step: null, error: '', note: null, store: CMS.newStore(), trail: [], cart: null, model: null, needs: [], fewer: null, view: null, naive: null, alone: null, at: 0,
    reason: '', rules: false, paste: false, deck: { name: '', text: '' }, gen: 0, dest: load('cmo:dest', ''), countries: null, ctx: null, engine: null, confirm: '', pack: new Map(), saved: null,
  };
  /* Offers put in the Cardmarket cart from here, kept 6 hours: they vanish from every list while they are reserved.
     One entry per offer and wants list, so copies bought for one deck are never taken for another deck's.
     tried: offers sent to the cart without an answer yet (tab closed in that second); the cart page settles those. */
  const entries = k => Object.entries(load(k, {}) || {}).filter(([, v]) => v && v.row && v.lists && Date.now() - v.at < 6 * HOUR);
  const added = new Map(entries('cmo:added')), tried = new Map(entries('cmo:tried'));
  const saveAdded = () => { save('cmo:added', Object.fromEntries(added)); save('cmo:tried', Object.fromEntries(tried)); };
  // an empty cart in the page header: bought, emptied or expired since, so the marks go
  if (CMC.cartTotal(document) === 0) { for (const m of [added, tried]) for (const [k, v] of m) if (Date.now() - v.at > 120e3) m.delete(k); saveAdded(); }
  const ours = v => v.lists.some(id => S.picked.includes(id));
  const held = (id, all) => sum([...added.values()].filter(v => v.id === id && (all || ours(v))), v => v.qty); // copies of an offer in the cart

  // a card as the rules want it: English where the list says any language, and never one that is switched off
  const foreign = c => /-(Japanese|Non-English|Asia[^/]*)\//i.test(c.url);
  function wanted(c) {
    const langs = c.langs.filter(l => !CMC.off(l)), list = langs.length ? langs : S.settings.anyLang || foreign(c) ? [] : [CMC.LANGS.English];
    const minCond = S.settings.cond ? Math.min(S.settings.cond, c.minCond) : c.minCond;
    // the search knows a card by product, languages and condition, whatever list it is on
    const filter = `${list.join('.')}/${minCond}${c.products && c.products.length > 1 ? `/${c.products.join('.')}` : ''}`;
    return Object.assign({}, c, { langs: list, minCond, filter, key: `${c.url.split('/').slice(5).join('/')}|${filter}`, lists: [c.list] });
  }
  const pathOf = x => x.key.slice(0, x.key.lastIndexOf('|'));
  const onlyOff = c => c.langs.length > 0 && c.langs.every(CMC.off);
  const isOn = c => c.on !== false && c.need > 0 && !onlyOff(c);
  // what to buy: a card on two picked lists is one card with the copies of both
  function active() {
    const out = new Map();
    for (const c of S.cards.filter(isOn).map(wanted)) { const o = out.get(c.key); if (!o) out.set(c.key, c); else { o.need += c.need; if (!o.lists.includes(c.list)) o.lists.push(c.list); } }
    return [...out.values()];
  }
  const copies = cards => sum(cards, c => c.need);
  const accept = (x, c) => !CMC.off(CMC.LANGS[x.lang]) && (!c.langs.length || !x.lang || c.langs.includes(CMC.LANGS[x.lang])) && !(CMC.CONDS[x.cond] > c.minCond) && !(c.products && c.products.length && x.pid && !c.products.includes(x.pid));

  /* ---------- shipping prices ---------- */
  const countries = async () => (mem.countries = mem.countries || Object.entries(POST.COUNTRIES).map(([id, name]) => ({ id: +id, name })).sort((a, b) => (a.name < b.name ? -1 : 1)));
  const destName = () => S.settings.dest || mem.dest || POST.COUNTRIES[CM.load('cm:home', 0)] || 'Germany';
  const second = () => (S.settings.dest2 && S.settings.dest2 !== destName() ? S.settings.dest2 : '');
  /* Shipping tiers per seller country. With a second address every package can go to either one: both tables are
     merged, the main address wins ties, and the second only counts when a package saves at least dest2Min. */
  async function shipping() {
    const key = [destName(), second(), S.settings.dest2Min, S.settings.customs].join('|');
    if (mem.ctx && mem.ctx.key === key) return mem.ctx;
    const all = await countries(), dest = all.find(c => c.name === destName()) || all.find(c => c.name === 'Germany'), dest2 = all.find(c => c.name === second());
    const main = await POST.table(dest.id); let tiers = main;
    if (dest2) {
      const t2 = await POST.table(dest2.id); tiers = {};
      for (const k of new Set([...Object.keys(main), ...Object.keys(t2)])) tiers[k] = CMO.mergeTiers([...(main[k] ? [{ dest: dest.name, tiers: main[k] }] : []), ...(t2[k] ? [{ dest: dest2.name, tiers: t2[k], bias: Math.max(0.005, +S.settings.dest2Min || 0) }] : [])]);
    }
    const names = Object.keys(tiers).filter(n => S.settings.customs || !CMC.NON_EU.has(n));
    return (mem.ctx = { key, dest: dest.name, dest2: dest2 ? dest2.name : '', tiers, main, names, ids: new Map(all.map(c => [c.name, c.id])) });
  }

  /* ---------- solver: HiGHS in a background worker, so the page never freezes ---------- */
  // both files come from jsDelivr once, are checked against their fingerprint every time, and stay in the browser's database
  const PARTS = { js: ['highs.js', '4e21caba96b452eb70c7796779082b7997727850a468d8ce5b0a3ee82e030e6e'], wasm: ['highs.wasm', '69a85477acde13876c8fe83357959724e795abdfd144af0531f920d41b5f813e'] };
  async function solverFile(kind) {
    const [name, sha] = PARTS[kind], key = `solver:${sha.slice(0, 16)}`;
    const right = async b => b && b.byteLength > 1000 && [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(b)))].map(x => x.toString(16).padStart(2, '0')).join('') === sha;
    let buf = await CM.big.get(key).catch(() => null);
    if (buf && await right(buf)) return buf;
    buf = await new Promise((res, rej) => GM_xmlhttpRequest({ method: 'GET', url: `https://cdn.jsdelivr.net/npm/highs@1.16.0/build/${name}`, responseType: 'arraybuffer', timeout: 60000, onload: r => (r.status === 200 ? res(r.response) : rej(new Error('HTTP ' + r.status))), onerror: () => rej(new Error('network')), ontimeout: () => rej(new Error('timeout')) }));
    if (!await right(buf)) throw new Error('the downloaded solver file is not the expected one');
    CM.big.set(key, buf).catch(() => {});
    return buf;
  }
  function startWorker(src, bytes) {
    // this HiGHS build ignores wasmBinary and tries to download highs.wasm, impossible from a blob worker, so it
    // gets the bytes through instantiateWasm
    const glue = '\n;let H=null;onmessage=async e=>{const m=e.data;try{if(m.init){H=await Module({instantiateWasm(i,d){WebAssembly.instantiate(m.bytes,i).then(r=>d(r.instance,r.module));return{}}});postMessage({id:m.id,ok:1});return}' +
      'const s=H.solve(m.lp,m.options);postMessage({id:m.id,sol:JSON.stringify(s)})}catch(err){postMessage({id:m.id,error:String(err&&err.message||err)})}};';
    const W = unsafeWindow, w = new W.Worker(W.URL.createObjectURL(new W.Blob([src + glue], { type: 'text/javascript' }))), waiting = new Map(); let seq = 0;
    w.onmessage = ev => { const p = waiting.get(ev.data.id); waiting.delete(ev.data.id); if (p) ev.data.error ? p.rej(new Error(ev.data.error)) : p.res(ev.data); };
    w.onerror = ev => { waiting.forEach(p => p.rej(new Error('solver: ' + (ev && ev.message)))); waiting.clear(); };
    const call = msg => new Promise((res, rej) => { const id = ++seq; waiting.set(id, { res, rej }); w.postMessage(Object.assign({ id }, msg)); });
    return call({ init: true, bytes }).then(() => ({ solve: async (lp, options) => JSON.parse((await call({ lp, options })).sol), kill: () => w.terminate() }));
  }
  let solverP = null;
  async function freshSolver() {
    const [js, wasm] = await Promise.all([solverFile('js'), solverFile('wasm')]), src = new TextDecoder().decode(js), bytes = new Uint8Array(wasm);
    try { const h = await startWorker(src, bytes); await h.solve('Minimize\n obj: x\nSubject To\n c: x >= 1\nEnd', {}); return h; }
    catch (e) { console.warn('optimizer: background solver failed, solving on the page', e); }
    const P = unsafeWindow, W = P.WebAssembly || WebAssembly;
    if (!P.Module) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = P.URL.createObjectURL(new P.Blob([src], { type: 'text/javascript' })); s.onload = res; s.onerror = () => rej(new Error('blocked')); document.head.append(s); });
    return P.Module({ instantiateWasm(imports, done) { W.instantiate(bytes, imports).then(r => done(r.instance, r.module)); return {}; } });
  }
  // a HiGHS crash poisons its worker: start a new one and try the same problem once more
  const solver = {
    async solve(lp, options) {
      for (let i = 0; ; i++) {
        solverP = solverP || freshSolver().catch(e => { solverP = null; throw new Error('The solver did not start: ' + e.message); });
        const h = await solverP;
        try { return await h.solve(lp, options); } catch (e) { if (h.kill) h.kill(); solverP = null; if (i) throw e; }
      }
    },
  };

  /* ---------- the search ---------- */
  /* n different cards on k wants lists. The numbers come from replaying real markets (test/search_sim.js); a shop is one
     page per list, so more lists need more pages. */
  const DEPTH = {
    quick: { name: 'Quick', limit: (n, k) => Math.round(12 + 1.5 * n + 10 * (k - 1)), patience: (n, k) => 8 * k, expect: (n, k) => Math.round(12 + 1.5 * n + 10 * (k - 1)) },
    normal: { name: 'Normal', limit: (n, k) => 64 + 2 * n + 30 * (k - 1), patience: (n, k) => Math.round(Math.min(20, 7 + 1.4 * n) * (k > 1 ? 1.3 : 1)), expect: (n, k) => Math.round(Math.min(12 + 5.6 * n, 52 + 1.7 * n)) + 20 * (k - 1) },
    thorough: { name: 'Thorough', limit: (n, k) => 100 + 2 * n + 30 * (k - 1), patience: () => 30, expect: (n, k) => 40 + 4 * n + 20 * (k - 1) },
  };
  const depthNow = () => DEPTH[S.settings.depth] || DEPTH.normal, listCount = () => Math.max(1, S.picked.length);
  const FRESH = 45 * 60e3; // prices read longer ago are read again by the next search
  function dropOld(store) {
    const cut = Date.now() - FRESH;
    for (const m of [store.lists, store.shops, store.offers]) for (const [k, v] of m) if ((v.at || 0) < cut) m.delete(k);
  }
  async function engine(cards) {
    const ctx = await shipping(), store = mem.store, mark = new Set(S.tracked);
    // reserved offers are gone from Cardmarket's lists, so they come back from what was saved when they were added
    const keep = new Map(), taken = new Map();
    // copies another deck's package took out of an offer after it was read are not there any more
    for (const v of added.values()) { const x = !ours(v) && store.offers.get(v.id); if (x && v.at > Math.max(x.at || 0, x.counted || 0)) { const t = taken.get(v.id) || [0, 0]; taken.set(v.id, [t[0] + v.qty, Math.max(t[1], v.at)]); } }
    for (const [id, [n, at]] of taken) { const x = store.offers.get(id); x.qty -= n; x.counted = at; if (x.qty < 1) store.offers.delete(id); }
    for (const v of added.values()) {
      const c = ours(v) && cards.find(x => pathOf(x) === pathOf(v) && accept(v.row, x));
      if (!c) continue;
      const n = held(v.id);
      keep.set(v.id, n);
      store.offers.set(v.id, Object.assign({}, v.row, { id: v.id, key: c.key, qty: Math.max(n, (v.row.qty || 0) - (held(v.id, true) - n)), at: Date.now() }));
    }
    for (const x of store.offers.values()) if (mark.has(x.seller)) x.trackedOnly = true;
    const e = CMS.create({
      cards, tiers: ctx.tiers, names: ctx.names, solver, store, accept,
      rules: { excludeCustoms: !S.settings.customs, excludeSellers: S.out, minSales: +S.settings.minSales || 0, tracked: S.tracked, keep },
      io: { list: (c, names, from) => CMC.list(c, names.map(n => ctx.ids.get(n)), from), shop: (s, l, page) => CMC.shop(s, l, page, S.cards.filter(c => c.list === l).map(wanted)) },
      on: ev => onSearch(ev),
    });
    e.ctx = ctx;
    return e;
  }
  function onSearch(ev) {
    if (ev.type === 'step') { if (mem.step) { mem.step.what = ev; mem.step.pages = mem.step.base + CMC.pages; } renderStep(); }
    else { mem.trail.push({ pages: mem.step ? mem.step.base + CMC.pages : 0, total: ev.cart.total, missing: sum(ev.cart.missing, m => m.missing) }); mem.at = Date.now(); show(ev.model, ev.cart); }
  }
  function show(model, cart) { // mem.at is when the prices were read, so working the cart out again does not touch it
    Object.assign(mem, { model, cart, needs: model.cards.map(c => c.need), naive: CMO.naiveCart(model, model.cards.map(c => c.need)), fewer: null, view: null, alone: null });
    renderCart();
  }
  const WAIT = ['check', 'login', 'slow', 'http', 'full']; // Cardmarket does not answer right now, the same button works later
  const CODES = ['stopped', 'login', 'check', 'slow', 'http', 'form', 'full', 'cart'];
  CMC.history.set(load('cmo3:opened', []));
  // one long job at a time: progress, Stop, errors in plain words, everything kept
  async function job(kind, run) {
    if (mem.busy) return false;
    Object.assign(mem, { busy: kind, error: '', code: '', note: null, confirm: '' });
    CMC.begin(e => { if (mem.step) { Object.assign(mem.step, e); renderStep(); } }, kind === 'add');
    working(false); render();
    let ok = false;
    try { await run(); ok = true; }
    catch (e) { if (e.code !== 'stopped') { mem.code = e.code || ''; mem.error = CODES.includes(e.code) ? e.message : `Something went wrong: ${e.message}`; console.warn('optimizer', e); } }
    finally { CMC.dropFrame(); save('cmo3:opened', CMC.history.get()); mem.busy = ''; mem.step = null; document.title = TITLE; working(false); render(); }
    return ok;
  }
  // where the packages go: every offer says it ("... from Spain to Germany"). Read once, on the very first search
  async function learnHome(card) {
    if (S.settings.dest || mem.dest || CM.load('cm:home', 0)) return;
    await CMC.list(card, Object.keys(POST.COUNTRIES).filter(id => !CMC.NON_EU.has(POST.COUNTRIES[id])), 0);
    if (CMC.dest) { mem.dest = CMC.dest; save('cmo:dest', mem.dest); mem.ctx = null; renderRules(); }
  }
  /* mode: 'find' (reuses prices read in the last 45 minutes), 'fresh' (reads everything again), 'more' (30 pages more
     than the last search), 'resume' (goes on with a search that was cut off: human check, logged out, hourly limit) */
  async function search(mode) {
    const cards = active();
    if (!cards.length || mem.busy) return;
    const depth = depthNow(), n = cards.length, k = listCount(), resume = mode === 'resume', more = mode === 'more' || resume;
    const gen = ++mem.gen, was = mode === 'more' && mem.cart ? mem.cart.total : null;
    mem.cut = false;
    await job('search', async () => {
      if (mode === 'fresh') mem.store = CMS.newStore(); else dropOld(mem.store);
      if (!more) Object.assign(mem, { trail: [], cart: null, fewer: null, view: null, naive: null, alone: null });
      const base = more && mem.trail.length ? mem.trail[mem.trail.length - 1].pages : 0;
      mem.step = { t0: Date.now(), pages: base, base, expect: mode === 'more' ? base + 30 : Math.max(base + 8, depth.expect(n, k)), what: null };
      render();
      if (tried.size) await syncCart();
      mem.pack.clear(); await learnHome(cards[0]);
      const e = mem.engine = await engine(cards);
      const state = await e.run(mode === 'more' ? { limit: 30, patience: 99 } : { limit: Math.max(12, depth.limit(n, k) - base), patience: depth.patience(n, k) }).finally(() => { mem.reason = e.state.reason; });
      mem.reason = state.reason;
    });
    if (WAIT.includes(mem.code)) { mem.cut = true; render(); }
    if (CMC.dest && CMC.dest !== mem.dest) { mem.dest = CMC.dest; save('cmo:dest', mem.dest); mem.ctx = null; renderRules(); }
    if (was !== null && mem.cart && !mem.error) { const less = was - mem.cart.total; mem.note = { text: less > 0.004 ? `Looking further saved another ${eur(less)}.` : 'Looking further found nothing cheaper.' }; renderPaper(); }
    if (mem.cart && document.hidden) document.title = `Done: ${eur(mem.cart.total)} | Optimizer v2`;
    keepLast();
    if (mem.cart && gen === mem.gen) extras(gen);
  }
  // rules, copies or ticks changed: work the cart out again from what was read, no page is opened
  let timer = null;
  const again = () => { working(true); clearTimeout(timer); timer = setTimeout(resolve, 280); };
  // tells the page (and the tests) what is going on: 'search', 'add', 'load', 'save', 'solve' or nothing
  function working(solving) { mem.solving = solving; const r = root(); if (r) r.dataset.busy = mem.busy || (solving ? 'solve' : ''); }
  async function resolve() {
    const cards = active(), gen = ++mem.gen;
    if (mem.busy || !mem.store.offers.size) { working(false); return; }
    if (!cards.length) { mem.cart = null; working(false); render(); return; }
    working(true); mem.pack.clear(); // the news about sold and dearer offers is in the prices now
    try {
      const e = mem.engine = await engine(cards), { model, r, quick } = await e.solve();
      if (gen !== mem.gen) return;
      mem.error = ''; show(model, r); render();
      if (quick) { // big lists: a good cart at once, then the exact one
        const f = await e.solve({ exact: true });
        if (gen !== mem.gen) return;
        if (f.r.total < r.total - 0.004) { show(f.model, f.r); render(); }
      }
      keepLast(); extras(gen);
    } catch (err) { mem.code = ''; mem.error = `Something went wrong: ${err.message}`; renderPaper(); }
    if (gen === mem.gen) working(false);
  }
  /* After the main answer: the cheapest carts with fewer packages, and what the cart would cost with the main
     address alone. Works on what was read; stops as soon as something changes. */
  async function extras(gen) {
    const cards = active(), best = mem.cart, model = mem.model, needs = mem.needs, out = [];
    if (sum(best.missing, m => m.missing)) { mem.fewer = []; renderFewer(); return; }
    try {
      const ctx = await shipping();
      if (ctx.dest2 && best.shipments.some(p => p.tier && p.tier.dest === ctx.dest2)) {
        const m = CMO.prepare({ cards, offers: [...mem.store.offers.values()].filter(x => { const c = cards.find(y => y.key === x.key); return c && accept(x, c); }), tiers: ctx.main, opts: { capExtra: 0, excludeCustoms: !S.settings.customs, excludeSellers: S.out, minSales: +S.settings.minSales || 0 } });
        const r = await CMO.solveMILP(solver, m, needs, { timeLimit: 10 });
        if (gen !== mem.gen) return;
        mem.alone = r.total; renderPaper();
      }
      // big lists: only the sellers that matter, and to a tenth of a percent
      const heavy = mem.engine && mem.engine.state.heavy ? mem.engine : null, m = heavy ? heavy.likely(model, model.lam || await heavy.marginals(model)) : model, opt = heavy ? { timeLimit: 10, gap: best.total * 0.001 } : { timeLimit: 10 };
      for (let k = best.shipments.length - 1; k >= 1 && out.length < 5; k--) {
        const r = await CMO.solveMILP(solver, m, needs, Object.assign({ maxShipments: k }, opt));
        if (gen !== mem.gen) return;
        // fewer packages and cheaper: the main answer was stopped by its time limit, so this one takes its place
        if (r.total < best.total - 0.004 && !r.missing.length) { mem.cart = r; renderCart(); keepLast(); extras(gen); return; }
        if (!isFinite(r.total) || r.missing.length || r.total > best.total * 1.45) break;
        k = r.shipments.length; out.push({ k, r }); mem.fewer = out.slice(); renderFewer();
      }
    } catch (e) { console.warn('optimizer: extras', e); }
    if (gen === mem.gen) { mem.fewer = out; renderFewer(); }
  }
  const shown = () => (mem.view && mem.fewer ? (mem.fewer.find(x => x.k === mem.view) || {}).r : null) || mem.cart;

  // the last search survives a reload, but is only shown when asked for (no cart by itself after F5)
  function keepLast() {
    if (!mem.cart) return;
    const st = mem.store, keys = new Set(S.cards.map(c => wanted(c).key));
    mem.saved = null;
    CM.big.set('last', { at: mem.at, total: mem.cart.total, packages: mem.cart.shipments.length, deck: S.picked.join(), trail: mem.trail, reason: mem.reason,
      offers: [...st.offers.values()].filter(x => keys.has(x.key)), lists: [...st.lists], shops: [...st.shops], sellers: [...st.sellers] }).catch(() => {});
  }
  async function showLast() {
    const v = mem.saved;
    if (!v) return;
    const back = x => (x === null ? Infinity : x), st = CMS.newStore(); // Infinity is saved as null
    v.offers.forEach(x => st.offers.set(x.id, x)); v.sellers.forEach(([k, x]) => st.sellers.set(k, x));
    for (const m of ['lists', 'shops']) v[m].forEach(([k, x]) => st[m].set(k, Object.assign(x, { cut: back(x.cut), low: x.low === null ? Infinity : x.low })));
    Object.assign(mem, { store: st, trail: v.trail || [], reason: v.reason || '', saved: null, at: v.at });
    await resolve();
  }

  /* ---------- filling the Cardmarket cart ---------- */
  // one line per offer; todo = copies that still have to go into the cart
  const linesOf = p => p.items.flatMap(it => it.lines.map(l => ({ id: l.ref.id, qty: l.qty, price: l.price, ref: l.ref, card: it.card, seller: p.seller })));
  const todo = l => Math.max(0, l.qty - held(l.id));
  const BAD = ['gone', 'fewer', 'price', 'part'];
  const isBad = l => todo(l) > 0 && mem.pack.has(l.id) && BAD.includes(mem.pack.get(l.id).kind);
  const open = p => linesOf(p).filter(l => todo(l) && !isBad(l));
  const inCart = p => linesOf(p).every(l => !todo(l));
  const canAdd = p => open(p).length > 0;
  const destOf = p => (p.tier && p.tier.dest) || '';
  const slot = l => `${l.id}@${l.card.lists.join('+')}`;
  // what became of one line. x.has = copies of the offer in the Cardmarket cart, x.qty = copies still for sale
  function verdict(l, x) {
    const k = slot(l), v = added.get(k), any = v || [...added.values()].find(e => e.id === l.id && ours(e)), all = held(l.id, true);
    const n = Math.max(0, (x.has !== undefined ? x.has : all) - all + (v ? v.qty : 0)), row = Object.assign({}, any ? any.row : l.ref);
    if (n) added.set(k, { id: l.id, lists: l.card.lists, key: l.card.key, code: l.card.code, name: plain(l.card), qty: n, at: Date.now(), seller: l.seller, row }); else added.delete(k);
    if (BAD.includes(x.kind)) row.qty = held(l.id) + (x.qty || 0);
    if (x.price) row.price = x.price;
    for (const e of added.values()) if (e.id === l.id) e.row = row;
    if (!row.qty) mem.store.offers.delete(l.id); else if (mem.store.offers.has(l.id)) Object.assign(mem.store.offers.get(l.id), { qty: row.qty, price: row.price });
    if (x.kind !== 'unsure') { tried.delete(k); mem.pack.set(l.id, x); }
    if (x.kind === 'added') mem.pack.delete(l.id);
    if (x.cart != null) headerTotal(x.cart);
  }
  // the marks follow the cart page: everything added from here, and everything that may have gone in
  async function syncCart() {
    const all = new Map();
    for (const v of [...added.values(), ...tried.values()]) { const o = all.get(v.id); if (o) o.want += v.qty; else all.set(v.id, { id: v.id, want: v.qty, seller: v.seller, price: v.row.price, code: v.code, name: v.name }); }
    const have = await CMC.inCart([...all.values()]);
    for (const id of all.keys()) {
      let n = have.get(id) || 0;
      for (const [k, v] of added) if (v.id === id) { v.qty = Math.min(v.qty, n); n -= v.qty; if (!v.qty) added.delete(k); }
      // more copies than known: the add without an answer did go in
      for (const [k, v] of tried) if (v.id === id) { const m = Math.min(v.qty, n), o = added.get(k); n -= m; tried.delete(k); if (m) added.set(k, Object.assign({}, v, { qty: m + (o ? o.qty : 0), at: Date.now() })); }
      mem.pack.delete(id);
    }
    saveAdded();
    if (have.total !== null) headerTotal(have.total);
  }
  // "Check my cart": after buying, or after taking something out on Cardmarket
  async function checkCart() {
    const was = added.size;
    if (!await job('check', syncCart)) return;
    const gone = was - added.size;
    mem.note = { text: !added.size ? 'None of these cards are in your Cardmarket cart.' : gone > 0 ? `${plural(gone, 'offer')} ${gone === 1 ? 'is' : 'are'} no longer in your Cardmarket cart, the marks are corrected.` : 'Everything marked here is in your Cardmarket cart.' };
    if (mem.cart) again(); render();
  }
  async function fill(packs) {
    const gen = mem.gen;
    packs = packs.filter(canAdd);
    if (!packs.length) return;
    await job('add', async () => {
      mem.step = { t0: Date.now(), pages: 0, base: 0, i: 0, n: packs.length };
      if (tried.size) await syncCart();
      for (const p of packs) {
        mem.step.i++; mem.step.seller = p.seller; mem.adding = p.seller; render();
        const byList = new Map();
        for (const l of open(p)) { if (!byList.has(l.card.list)) byList.set(l.card.list, []); byList.get(l.card.list).push(l); }
        for (const [list, lines] of byList) {
          const ask = lines.map(l => ({ id: l.id, qty: todo(l), have: held(l.id, true), price: l.price, code: l.card.code, name: plain(l.card) }));
          lines.forEach((l, i) => tried.set(slot(l), { id: l.id, lists: l.card.lists, key: l.card.key, code: l.card.code, name: plain(l.card), qty: ask[i].qty, at: Date.now(), seller: l.seller, row: Object.assign({}, l.ref) }));
          saveAdded(); // before the click, so a closed tab cannot lose it
          let done = null, err = null;
          try { done = await CMC.addPackage(p.seller, list, ask, S.cards.filter(c => c.list === list).map(wanted), sum([...added.values()], v => v.qty)); }
          catch (e) { err = e; done = e.done || new Map(); }
          for (const l of lines) if (done.has(l.id)) verdict(l, done.get(l.id)); else tried.delete(slot(l));
          saveAdded();
          if (err) { if (err.code === 'cart') await syncCart(); throw err; }
        }
        renderCart();
      }
    });
    mem.adding = '';
    if (gen === mem.gen) render();
  }
  function headerTotal(x) {
    mem.total = x; CMC.showTotal(x);
  }

  /* ---------- wants lists and typed decks ---------- */
  async function loadLists(here) {
    try { mem.lists = await CMC.lists(here); } catch (e) { mem.code = e.code || ''; mem.error = e.message; mem.lists = mem.lists || []; }
    renderLists(); renderPaper(); renderDeck();
  }
  async function pick(id, how) {
    if (mem.busy) return;
    const had = new Map(S.cards.map(c => [c.key, c]));
    if (how === 'drop') { S.picked = S.picked.filter(x => x !== id); S.cards = S.cards.filter(c => c.list !== id); changedDeck(); return; }
    mem.picking = id; renderLists();
    const ok = await job('load', async () => {
      const got = await CMC.wantsList(id); LISTS.remember(id, ((mem.lists || []).find(l => l.id === id) || {}).name || '', got.rows);
      const cards = got.map(c => { const o = how === 'reload' && had.get(c.key); return Object.assign(c, { on: o ? o.on : true, need: o && o.asked === c.need ? o.need : c.need, asked: c.need }); });
      if (!cards.length) throw Object.assign(new Error('That wants list has no cards yet.'), { code: 'form' });
      if (how === 'add' || how === 'reload') { S.cards = S.cards.filter(c => c.list !== id).concat(cards); if (!S.picked.includes(id)) S.picked.push(id); }
      else { S.picked = [id]; S.cards = cards; }
    });
    mem.picking = null;
    if (ok) changedDeck(how === 'reload'); else renderLists();
  }
  function changedDeck(same) {
    const had = !!mem.cart;
    mem.gen++; persist();
    Object.assign(mem, { cut: false, cart: null, fewer: null, view: null, trail: same ? mem.trail : [], naive: null, alone: null, note: null, confirm: '' });
    if (mem.saved && mem.saved.deck !== S.picked.join()) mem.saved = null;
    render();
    if (same && had) again();
  }
  /* "Apply on Cardmarket": the amounts set here go into the want lists themselves, 0 = off the list. Cards that are only
     left out of this search stay on the list. */
  const edits = () => S.cards.filter(c => c.asked !== undefined && c.need !== c.asked);
  async function applyDeck() {
    const all = edits(); if (!all.length) return;
    let saved = [];
    await job('save', async () => {
      for (const id of S.picked) {
        const mine = all.filter(c => c.list === id); if (!mine.length) continue;
        const name = ((mem.lists || []).find(l => l.id === id) || {}).name || 'the list';
        const r = await CMC.applyChanges(id, null, rows => {
          const left = new Map(mine.map(c => [c.key, c.need]));
          return rows.map(w => { const k = CMC.keyOf(id, w); if (!left.has(k)) return w; const n = left.get(k); left.set(k, 0); return Object.assign({}, w, { n }); }); // the same card twice on a list: the first row takes all
        }, p => { mem.saving = `${name}: ${p.text}`; renderDeck(); });
        saved.push(name); LISTS.remember(id, name, r.rows);
        mine.forEach(c => { c.asked = c.need; }); S.cards = S.cards.filter(c => !(mine.includes(c) && !c.need)); persist();
        if (r.notes.length) mem.note = { text: r.notes.join(' ') };
      }
    });
    mem.saving = ''; mem.applying = false;
    if (saved.length && !mem.error && !mem.note) mem.note = { text: `${saved.join(' and ')} ${saved.length === 1 ? 'is' : 'are'} up to date on Cardmarket.` };
    render();
  }
  async function saveDeck() {
    if (!await CAT.ready().catch(e => { mem.error = e.message; render(); return null; })) return;
    const deck = CAT.parse(mem.deck.text), name = mem.deck.name.trim() || 'New deck';
    if (!deck.cards.length) return;
    let made = null;
    const ok = await job('save', async () => { made = await LISTS.make(name, deck.cards.map(({ card, n }) => LISTS.fresh(card, n)), p => { if (mem.step) mem.step.text = p.text; }); mem.lists = await CMC.lists(false); });
    if (!ok || !made) return;
    Object.assign(mem, { paste: false, deck: { name: '', text: '' } });
    await pick(made.id);
    if (made.notes.length) { mem.note = { text: made.notes.join(' ') }; renderPaper(); }
  }

  /* ---------- drawing ---------- */
  // what the post calls itself on its stamps, and an ink colour
  const STAMPS = { Austria: ['ÖSTERREICH', '#a33a35'], Belgium: ['BELGIË', '#7a5a22'], Bulgaria: ['BULGARIA', '#3f7a58'], Croatia: ['HRVATSKA', '#a8383a'], Cyprus: ['KYPROS', '#a5702a'], 'Czech Republic': ['ČESKO', '#34508a'], Denmark: ['DANMARK', '#a33434'], Estonia: ['EESTI', '#2f5f9a'], Finland: ['SUOMI', '#33629a'], France: ['FRANCE', '#2f4f8f'], Germany: ['DEUTSCHLAND', '#3b3b40'], Greece: ['HELLAS', '#2f6ba0'], Hungary: ['MAGYARORSZÁG', '#3c7048'], Iceland: ['ÍSLAND', '#30508a'], Ireland: ['ÉIRE', '#3a7a4a'], Italy: ['ITALIA', '#2f6b46'], Japan: ['NIPPON', '#a8383a'], Latvia: ['LATVIJA', '#7a2f3c'], Liechtenstein: ['LIECHTENSTEIN', '#34508a'], Lithuania: ['LIETUVA', '#5f7030'], Luxembourg: ['LUXEMBOURG', '#33729a'], Malta: ['MALTA', '#9c3a3a'], Netherlands: ['NEDERLAND', '#b05c26'], Norway: ['NORGE', '#a33a45'], Poland: ['POLSKA', '#a33a4a'], Portugal: ['PORTUGAL', '#2f6b46'], Romania: ['ROMÂNIA', '#80661e'], Singapore: ['SINGAPORE', '#a83232'], Slovakia: ['SLOVENSKO', '#34558f'], Slovenia: ['SLOVENIJA', '#2e6a8e'], Spain: ['ESPAÑA', '#a23b2a'], Sweden: ['SVERIGE', '#2f5f8f'], Switzerland: ['HELVETIA', '#b03030'], 'United Kingdom': ['UNITED KINGDOM', '#2f3f7a'] };
  const root = () => document.getElementById('cmo-root');
  const part = n => $(`#cmo-root [data-part="${n}"]`);
  // keeps the elements that did not change, so pictures, open menus and focus stay put
  function keyed(parent, items) { // items: [[key, html]]
    const old = new Map([...parent.children].map(n => [n.dataset.k, n]));
    items.forEach(([k, html], i) => {
      let n = old.get(k);
      if (!n || n._html !== html) { const t = document.createElement('template'); t.innerHTML = html.trim(); const f = t.content.firstElementChild; f.dataset.k = k; f._html = html; if (n) { f.style.animation = 'none'; n.replaceWith(f); } n = f; }
      old.delete(k);
      if (parent.children[i] !== n) parent.insertBefore(n, parent.children[i] || null);
    });
    old.forEach(n => n.remove());
  }
  const put = (el, html) => { if (el && el._html !== html) { el.innerHTML = html; el._html = html; } };
  function picture(c, pid) {
    const real = pid && CAT.loaded && CAT.product(pid); if (real) return `<img class="cm-pic" src="${CAT.picture(real)}" alt="" data-peek="${real.id}" loading="lazy" decoding="async">`;
    const card = CAT.loaded && (CAT.card(c.code) || CAT.byMeta((CAT.product((String(c.art).match(/\/(\d+)\.(?:jpg|png)/) || [])[1]) || {}).meta)), p = card && (c.mode === 'product' ? CAT.product((String(c.art).match(/\/(\d+)\.(?:jpg|png)/) || [])[1]) : null) || (card && c.products && c.products.length ? CAT.product(c.products[0]) : null) || (card ? CAT.face(card) : null);
    return p ? `<img class="cm-pic" src="${CAT.picture(p)}" alt="" data-peek="${p.id}" loading="lazy" decoding="async">` : c.art ? `<img src="${esc(c.art)}" alt="" loading="lazy" decoding="async">` : '';
  }
  const plain = c => c.name.replace(/\s*\([A-Z]{1,4}\d{0,2}-\d{2,3}[A-Z]?\)/, '').replace(/\s*\(V\.\d+\)$/, '');

  const SKELETON = `
    <div class="o-top"><div><h1>Optimizer v2</h1><p>The cheapest way to buy a whole wants list, post included.</p></div>
      <button type="button" class="o-rulesbtn" data-act="rules" aria-expanded="false" data-part="rulesline"></button></div>
    <section class="o-rules" data-part="rules" hidden></section>
    <h2 class="o-ask">Which wants list do you want to buy?</h2>
    <section class="o-lists" data-part="lists"></section>
    <section class="o-paste" data-part="paste" hidden></section>
    <div class="o-work">
      <section data-part="deck"><div data-part="deckhead"></div><div class="o-cards" data-part="cards"></div></section>
      <section><div class="o-paper" data-part="paper"></div><div class="o-fewer" data-part="fewer" hidden></div><div class="o-packs" data-part="packs"></div></section>
    </div>
    <details class="o-how"><summary>How it works</summary><div>
      <p><b>It looks where the savings are.</b> First one page per card, for a first cart. Then it opens the shops in that cart, because a cheap common rides along for free in a package you already pay for. After every page it works the whole cart out again and picks the next page that can save the most.</p>
      <p><b>How good is the result?</b> Replayed on two decks whose whole market was read, a normal search ended 0,2 to 0,3 % above the best cart possible on average, and 1,3 % at worst. A quick one 0,7 to 1,9 % in half the time. Look further spends 30 more pages on what is left.</p>
      <p><b>Post</b> comes from Cardmarket's own price table: 4 cards in a 20 g letter, 17 in 50 g, 40 in 100 g, and untracked letters only up to 25 € of cards. The stamp on each package shows the price and whether it is tracked.</p>
      <p><b>Pace.</b> Pages open one after the other, calmly, and at most 200 an hour, to stay on good terms with Cardmarket. If it still asks for a human check, a link to it shows up here and the search goes on afterwards. You can use other tabs meanwhile.</p>
      <p><b>Your cart.</b> Every offer is checked again when it goes into your Cardmarket cart; sold or dearer ones are left out and shown here. The optimizer never pays or checks out.</p>
      <p><b>Languages.</b> Cards in a language you switched off (top right) are never bought. <a href="#special-settings">Special settings</a></p>
    </div></details>`;

  function render() { if (!root()) return; renderRules(); renderLists(); renderPaste(); renderDeck(); renderCart(); }

  function renderRules() {
    const s = S.settings, line = part('rulesline'), box = part('rules');
    if (!line) return;
    const bits = [`To ${esc(destName())}${second() ? `, or ${esc(second())} when that saves ${+s.dest2Min ? eur(+s.dest2Min) : 'anything'}` : ''}`, s.customs ? 'sellers worldwide' : 'sellers in the EU', +s.minSales ? `with ${+s.minSales}+ sales` : '', s.cond ? `${COND[s.cond]}` : '', S.out.length ? `${plural(S.out.length, 'seller')} left out` : ''].filter(Boolean);
    put(line, `<span>${bits.join(' · ')}</span><b>${mem.rules ? 'Close rules' : 'Change rules'}</b>`);
    line.setAttribute('aria-expanded', String(mem.rules));
    box.hidden = !mem.rules;
    if (!mem.rules) return;
    const opts = (cur, first) => first + (mem.countries || []).map(c => `<option ${cur === c.name ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    const off = mem.busy ? 'disabled' : '';
    put(box, `
      <div class="o-field"><label for="o-dest">Send packages to</label><select id="o-dest" data-set="dest" ${off}>${opts(s.dest, `<option value="">${esc(mem.dest || destName())} (your Cardmarket address)</option>`)}</select></div>
      <div class="o-field"><label for="o-dest2">Second address</label><select id="o-dest2" data-set="dest2" ${off}>${opts(s.dest2, '<option value="">None</option>')}</select>
        ${s.dest2 ? `<label>only when a package gets cheaper by <input type="number" min="0" step="0.5" data-set="dest2Min" value="${+s.dest2Min || 0}" inputmode="decimal" ${off}> €</label><small>Cardmarket sends one order to one address, so you check out twice.</small>` : ''}</div>
      <div class="o-field"><span>Sellers</span><label><input type="checkbox" data-set="customs" ${s.customs ? 'checked' : ''} ${off}>also from outside the EU</label><small>UK, Switzerland, Japan: import VAT and fees can come on top.</small>
        <label>at least <input type="number" min="0" step="10" data-set="minSales" value="${+s.minSales || 0}" inputmode="numeric" ${off}> sales</label></div>
      <div class="o-field"><label for="o-cond">Condition</label><select id="o-cond" data-set="cond" ${off}>${COND.map((t, i) => `<option value="${i}" ${+s.cond === i ? 'selected' : ''}>${t || 'As on the wants list'}</option>`).join('')}</select>
        <label><input type="checkbox" data-set="anyLang" ${s.anyLang ? 'checked' : ''} ${off}>any language where the list says any</label><small>Otherwise English. Languages you switched off are always left out.</small></div>
      ${S.out.length ? `<div class="o-field o-wide"><span>Left out sellers</span><div class="o-chips">${S.out.map(n => `<button type="button" class="o-chip" data-act="unban" data-seller="${esc(n)}" title="Allow this seller again" ${off}>${esc(n)} ×</button>`).join('')}</div></div>` : ''}
      ${S.tracked.length ? `<div class="o-field o-wide"><span>Marked as tracked post only</span><div class="o-chips">${S.tracked.map(n => `<button type="button" class="o-chip" data-act="untrack" data-seller="${esc(n)}" title="Remove the mark" ${off}>${esc(n)} ×</button>`).join('')}</div></div>` : ''}`);
  }
  const COND = ['', 'Mint only', 'Near Mint or better', 'Excellent or better', 'Good or better', 'Light Played or better', 'Played or better', 'Any condition'];

  function renderLists() {
    const el = part('lists');
    if (!el) return;
    const off = mem.busy ? 'disabled' : '';
    const tiles = (mem.lists || []).map(l => {
      const on = S.picked.includes(l.id);
      return [l.id, `<div class="o-list${on ? ' on' : ''}"><button type="button" class="o-pick" data-act="pick" data-id="${esc(l.id)}" aria-pressed="${on}" ${off}>
        ${l.art ? `<img class="cm-pic" src="${esc(CAT.loaded ? CAT.english(l.art) : l.art)}" alt="">` : '<img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==">'}<span><b>${esc(l.name)}</b><small>${mem.picking === l.id ? 'Loading…' : l.wants ? `${plural(l.wants, 'card')}, ${plural(l.copies, 'copy', 'copies')}` : 'open'}</small></span></button>
        ${on && S.picked.length > 1 ? `<button type="button" class="o-plus" data-act="drop" data-id="${esc(l.id)}" ${off}>Remove</button>` : !on && S.picked.length ? `<button type="button" class="o-plus" data-act="add" data-id="${esc(l.id)}" title="Buy it together with the cards below" ${off}>+ Add too</button>` : ''}</div>`];
    });
    if (mem.lists) tiles.push(['new', `<button type="button" class="o-pick o-new" data-act="paste" aria-expanded="${mem.paste}" ${off}><span><b>${mem.paste ? 'Close' : 'Type a deck list'}</b><small>${mem.paste ? 'back to your lists' : 'makes a new wants list'}</small></span></button>`]);
    else tiles.push(['wait', '<p class="o-dim">Loading your wants lists…</p>']);
    keyed(el, tiles);
  }

  function renderPaste() {
    const el = part('paste');
    if (!el) return;
    el.hidden = !mem.paste;
    if (!mem.paste) return;
    if (!el.firstChild) el.innerHTML = `
      <div class="o-col"><label for="o-text"><b>One card per line</b></label><textarea id="o-text" data-deck="text" spellcheck="false" placeholder="4 OP07-085&#10;4x Nami (EB05-055)&#10;OP17-022 x3"></textarea><p class="o-dim">Codes are enough. Lists copied from deck sites work too.</p></div>
      <div class="o-col"><label for="o-name"><b>Name of the new wants list</b></label><input type="text" id="o-name" data-deck="name" maxlength="30" placeholder="New deck" autocomplete="off" enterkeyhint="done"><div data-part="read" style="width:100%"></div></div>`;
    renderRead();
  }
  function renderRead() {
    const el = part('read');
    if (!el) return;
    if (!CAT.loaded) { CAT.ready().then(renderRead, e => { put(el, `<p>${esc(e.message)}</p>`); }); put(el, '<p class="o-dim">Loading card names…</p>'); return; }
    const d = CAT.parse(mem.deck.text), n = sum(d.cards, c => c.n);
    put(el, `${d.cards.length ? `<p><b>${plural(d.cards.length, 'card')}, ${plural(n, 'copy', 'copies')}</b></p><div class="o-read">${d.cards.map(({ card: c, n: k }) => `<div>${k}× ${esc(c.name)} <span class="o-dim">${c.code}</span></div>`).join('')}</div>` : '<p class="o-dim">The cards show up here while you type.</p>'}
      ${d.odd.length ? `<p style="margin:8px 0">Not understood: ${d.odd.slice(0, 6).map(esc).join(', ')}${d.odd.length > 6 ? ` and ${d.odd.length - 6} more` : ''}</p>` : ''}
      <button type="button" class="o-btn go" data-act="savedeck" style="margin-top:12px" ${d.cards.length && !mem.busy ? '' : 'disabled'}><b>${mem.busy === 'save' ? 'Making the list…' : 'Save as a wants list'}</b><small>Adds a new list to your Cardmarket account and opens it here</small></button>`);
  }

  // worth a remark: well above the cheapest copies (it pays off because it saves a letter)
  const dear = (price, base) => price > Math.max(base * 1.5, base + 0.5);
  function payOf() { // what each card costs in the shown cart, and its cheapest copies
    const pay = new Map(), low = new Map(), r = shown();
    if (r) r.shipments.forEach(p => p.items.forEach(it => { const x = pay.get(it.card.key) || { q: 0, cost: 0 }; x.q += it.qty; x.cost += it.cost; pay.set(it.card.key, x); }));
    if (mem.naive) mem.naive.shipments.forEach(p => p.items.forEach(it => { const x = low.get(it.card.key) || { q: 0, cost: 0 }; x.q += it.qty; x.cost += it.cost; low.set(it.card.key, x); }));
    return { pay, low };
  }
  // the button that writes changed amounts back to the want lists
  function apply() {
    const e = edits(), gone = e.filter(c => !c.need).length, diff = e.length - gone, dis = mem.busy ? 'disabled' : '';
    if (mem.saving) return `<div class="o-apply"><b>${esc(mem.saving)}</b></div>`;
    if (!e.length) return '';
    const what = [gone && `${gone} removed`, diff && `${plural(diff, 'amount')} changed`].filter(Boolean).join(', ');
    if (!mem.applying) return `<div class="o-apply"><button type="button" class="o-btn small go" data-act="apply" ${dis}><b>Apply on Cardmarket</b><small>${what}</small></button></div>`;
    return `<div class="o-apply"><p>This changes your want ${S.picked.length === 1 ? 'list' : 'lists'} on Cardmarket:</p><ul>${e.map(c => `<li>${esc(plain(c))} ${c.need ? `${c.asked} to <b>${c.need}</b>` : '<b>off the list</b>'}</li>`).join('')}</ul><div class="o-row"><button type="button" class="o-btn small go" data-act="applyyes" ${dis}><b>Yes, change the list</b></button><button type="button" class="o-btn small" data-act="applyno" ${dis}><b>Not now</b></button></div></div>`;
  }
  function renderDeck() {
    const head = part('deckhead'), el = part('cards');
    if (!el) return;
    if (!S.cards.length) { put(head, ''); keyed(el, [['empty', `<div class="o-empty" style="grid-column:1/-1">${mem.lists && !mem.lists.length ? 'You have no wants lists yet. Type a deck list above to make one.' : 'Your cards appear here once you pick a list.'}</div>`]]); return; }
    const on = S.cards.filter(isOn), off = mem.busy && mem.busy !== 'load' ? 'disabled' : '';
    const names = S.picked.map(id => (mem.lists || []).find(l => l.id === id)).filter(Boolean).map(l => l.name);
    put(head, `<div class="o-deckhead"><h2>${esc(names.join(' + ') || 'Your cards')}</h2><span class="o-dim">${on.length < S.cards.length ? `${on.length} of ${S.cards.length} cards` : plural(on.length, 'card')}, ${plural(copies(on), 'copy', 'copies')} · <button type="button" class="o-link" data-act="reload" title="After changing the list on Cardmarket" ${mem.busy ? 'disabled' : ''}>Reload</button>${S.picked.length === 1 ? ` · <a href="${CMC.HERE}/Wants/${esc(S.picked[0])}">Edit list</a>` : ''}${edits().length ? '' : ' · <span class="o-idle" title="Change amounts below first. Then this writes them into your want list on Cardmarket.">Apply on Cardmarket</span>'}</span></div>${apply()}`);
    const { pay, low } = payOf(), whole = new Map(active().map(c => [c.key, c.need]));
    keyed(el, S.cards.map(c => {
      const k = wanted(c).key, p = pay.get(k), l = low.get(k), want = whole.get(k) || 0, each = p && p.cost / p.q, base = l && l.cost / l.q, up = p && l && dear(each, base), skip = onlyOff(c), here = c.on !== false && !skip;
      const line = skip ? `only ${CM.words(c.langs.map(l => CM.LANGS[l][0]))}, skipped` : !here ? '' : p ? `<b>${eur(each)}</b> each${p.q < want ? `, ${p.q} of ${want} found` : ''}` : mem.cart ? 'none found yet' : '';
      return [c.key, `<div class="o-card${here ? '' : ' off'}" data-key="${esc(c.key)}">
        <button type="button" class="o-face" data-act="toggle" aria-pressed="${here}" aria-label="${here ? 'Leave out' : 'Buy'} ${esc(plain(c))}" ${off || (skip ? 'disabled' : '')}>${picture(c)}<i>${here ? 'Leave out' : 'Left out'}</i></button>
        <a class="o-name" href="${esc(c.url)}" target="_blank" rel="noopener" title="${esc(c.name)}: open on Cardmarket">${esc(plain(c))} <span class="o-dim">${esc(c.code)}</span></a>
        <div class="o-step"><button type="button" data-act="less" aria-label="One copy less" ${off || (c.need < 1 ? 'disabled' : '')}>−</button><input type="number" min="0" max="99" value="${c.need}" data-need aria-label="Copies of ${esc(plain(c))}" inputmode="numeric" enterkeyhint="done" ${off}><button type="button" data-act="more" aria-label="One copy more" ${off}>+</button></div>
        <div class="o-pay${up ? ' up' : ''}"${up ? ` title="The cheapest copies cost ${eur(base)} each. These ride in a package that is sent anyway, which beats paying for another letter."` : ''}>${line}</div></div>`];
    }));
  }

  // the price against the pages opened: shows when looking further stops paying off
  function chart() {
    const t = mem.trail.filter(x => !x.missing && isFinite(x.total));
    if (t.length < 2 || t[0].total - t[t.length - 1].total < 0.05) return '';
    const W = 300, y0 = 22, y1 = 62, hi = Math.max(...t.map(x => x.total)), lo = Math.min(...t.map(x => x.total)), a = t[0].pages, b = Math.max(a + 1, t[t.length - 1].pages);
    const x = p => 6 + (W - 14) * (p - a) / (b - a), y = v => y0 + (y1 - y0) * (hi - v) / (hi - lo || 1), last = t[t.length - 1];
    let d = `M${x(a).toFixed(1)} ${y(t[0].total).toFixed(1)}`;
    t.slice(1).forEach(q => { d += `H${x(q.pages).toFixed(1)}V${y(q.total).toFixed(1)}`; });
    return `<svg class="o-chart" viewBox="0 0 ${W} 80" role="img" aria-label="From ${eur(t[0].total)} to ${eur(last.total)} while looking"><path d="${d}" fill="none" stroke="#20232a" stroke-width="2"/><circle cx="${x(last.pages).toFixed(1)}" cy="${y(last.total).toFixed(1)}" r="3.6" fill="#c2443b"/><text x="4" y="13">first cart ${eur(t[0].total)}</text><text x="${W - 4}" y="77" text-anchor="end">page ${last.pages}</text></svg>`;
  }
  function pagesLine() {
    const t = mem.trail.filter(x => !x.missing), last = mem.trail[mem.trail.length - 1];
    if (!last) return '';
    let low = Infinity, at = 0;
    t.forEach(x => { if (x.total < low - 0.004) { low = x.total; at = x.pages; } });
    return `, ${plural(last.pages, 'page')} opened${t.length && last.pages - at >= 5 ? `, the last ${last.pages - at} brought nothing cheaper` : ''}`;
  }
  function stepText() {
    const s = mem.step, w = s && s.what;
    if (!s) return '';
    if (s.rest) return 'Taking a 45 second break, so Cardmarket is not flooded.';
    if (s.slow) return 'Cardmarket asked to slow down. Waiting a minute.';
    if (mem.busy === 'add') return `Putting ${esc(s.seller)}'s package in your cart`;
    if (!w) return 'Getting ready';
    if (w.what === 'last') return 'Working the cart out to the last cent';
    if (w.what === 'shop') return `Looking in ${esc(w.seller.name)}'s shop${w.seller.country ? ` (${esc(w.seller.country)})` : ''}`;
    const l = w.names || []; return w.deeper ? `Looking for ${esc(plain(w.card))} in ${esc(l.length < 4 ? CM.words(l) : `${l.slice(0, 2).join(', ')} and ${l.length - 2} more countries`)}` : `Reading the offers for ${esc(plain(w.card))}`;
  }
  function renderStep() {
    const s = mem.step;
    if (!s || !part('say')) return;
    const n = mem.busy === 'add' ? s.n : Math.max(s.expect, s.pages + 3), i = mem.busy === 'add' ? s.i - 1 : s.pages, left = mem.busy === 'add' ? CMC.seconds((s.n - s.i + 1) * 2) : CMC.seconds(Math.max(3, n - i));
    put(part('say'), `<b>${stepText()}</b> <span class="o-dim">· ${mem.busy === 'add' ? `${s.i} of ${s.n}` : `page ${s.pages} of about ${n}`}, ${about(left)} left</span>`);
    if (mem.busy === 'search') document.title = `${mem.cart ? `${eur(mem.cart.total)} so far` : 'Looking for prices'} | Optimizer v2`;
    const bar = part('bar'); if (bar) bar.style.width = `${Math.min(100, Math.round(100 * i / n))}%`;
  }

  function renderCart() { renderPaper(); renderFewer(); renderPacks(); renderDeck(); }

  function renderPaper() {
    const el = part('paper');
    if (!el) return;
    const cards = active(), n = copies(cards), r = shown(), busy = mem.busy, ctx = mem.ctx;
    const help = { check: 'Open the check', login: 'Open Cardmarket to log in' }[mem.code];
    const err = mem.error ? `<div class="o-note" role="alert">${esc(mem.error)}${mem.cut ? ' Then press Go on.' : WAIT.includes(mem.code) ? ' Then try again.' : ''}${help ? `<br><a class="o-btn ink small o-help" href="${CMC.HERE}/Wants" target="_blank" rel="noopener"><b>${help}</b></a>` : ''}</div>` : '', note = mem.note ? `<div class="o-note plain">${esc(mem.note.text)}</div>` : '';
    if (busy === 'search' || (busy === 'add' && r)) {
      put(el, `<div class="o-slip"><div><div class="o-total${r ? '' : ' none'}">${r ? eur(r.total) : '0,00 €'}</div><p class="o-sub">${r ? `${plural(r.shipments.length, 'package')}: ${eur(r.cardsCost)} cards + ${eur(r.shipCost)} post` : 'The first cart shows up here in a moment.'}</p></div>${busy === 'search' ? chart() : ''}</div>
        <div class="o-bar" style="margin-bottom:10px"><i data-part="bar"></i></div><p class="o-say" data-part="say" style="margin:0"></p>
        <div class="o-row o-act"><button type="button" class="o-btn ink" data-act="stop"><b>${busy === 'add' ? 'Stop after this package' : r ? 'Good enough, stop here' : 'Stop'}</b></button></div>`);
      renderStep();
      return;
    }
    const pages = d => d.expect(cards.length || 12, listCount()), secs = CMC.seconds(pages(depthNow()));
    const depth = `<fieldset class="o-depth"><legend>How long should it look?</legend>${Object.entries(DEPTH).map(([k, d]) => `<label><input type="radio" name="o-depth" data-depth="${k}" ${S.settings.depth === k ? 'checked' : ''}>${d.name}, ${about(CMC.seconds(pages(d))).replace('about ', '')}</label>`).join('')}</fieldset>`;
    if (!r) {
      const other = [...new Set([...added.values()].filter(v => !ours(v)).flatMap(v => v.lists))].map(id => (mem.lists || []).find(l => l.id === id)).filter(Boolean).map(l => l.name);
      const last = mem.saved && S.cards.length && mem.saved.deck === S.picked.join() && Date.now() - mem.saved.at < 24 * HOUR ? mem.saved : null;
      put(el, S.cards.length ? `<h2>Find the cheapest cart</h2>
        <p class="o-sub">${n ? `For ${plural(n, 'copy', 'copies')} of ${plural(cards.length, 'card')}. The first cart is there after ${about(CMC.seconds(Math.round(cards.length * 1.4) + 1)).replace('about ', '')}, then it keeps getting cheaper. Stop whenever you like it.` : 'All cards are left out. Click a card to buy it.'}</p>
        ${other.length ? `<div class="o-note plain">Your cart already holds cards for ${esc(other.join(' and '))}. Press "+ Add too" on ${other.length === 1 ? 'that list' : 'those lists'} above, then both decks share packages and post. <button type="button" class="o-link" data-act="checkcart" title="Opens your cart once and corrects this" ${busy ? 'disabled' : ''}>Check my cart</button></div>` : ''}${depth}${err}${note}
        <div class="o-row o-act"><button type="button" class="o-btn ink big" data-act="${mem.cut ? 'resume' : 'find'}" ${n && !busy ? '' : 'disabled'}><b>${mem.cut ? 'Go on' : 'Find the cheapest cart'}</b><small>${mem.cut ? 'Continues where it stopped' : `Reads prices from Cardmarket, ${about(secs)}`}. Buys nothing.</small></button>
        ${last ? `<button type="button" class="o-btn line" data-act="last" ${busy ? 'disabled' : ''}><b>Show the last cart</b><small>${eur(last.total)} in ${plural(last.packages, 'package')}, found ${ago(last.at)}</small></button>` : ''}</div>`
        : `<h2>${busy === 'load' ? 'Loading your list…' : 'Pick a wants list to start'}</h2><p class="o-sub">It finds the sellers that sell your cards for the least money, post included, and can put their packages in your cart.</p>${err}${note}`);
      return;
    }
    // the finished cart
    const missing = r.missing.filter(m => m.missing > 0), left = r.shipments.filter(canAdd), all = r.shipments.every(inCart), bad = r.shipments.flatMap(linesOf).filter(isBad), some = left.length < r.shipments.length, open2 = tried.size;
    const dests = ctx && ctx.dest2 ? [...new Set(r.shipments.map(destOf))].filter(Boolean) : [], two = dests.length > 1, old = Date.now() - mem.at > 30 * 60e3;
    const used = new Map(r.shipments.flatMap(linesOf).map(l => [l.id, l.qty])), lost = sum([...new Set([...added.values()].filter(ours).map(v => v.id))], id => Math.max(0, held(id) - (used.get(id) || 0)));
    // what is still to be paid for on top of the cart: whole packages, or only the cards that are missing from one
    const rest = ps => sum(ps, p => (linesOf(p).some(l => held(l.id)) ? sum(open(p), l => todo(l) * l.price) : p.value + (p.tier ? p.tier.price : 0)));
    const goText = d => { const ps = left.filter(p => !d || destOf(p) === d); return ps.length ? `<button type="button" class="o-btn go big" data-act="fill" data-dest="${esc(d || '')}" ${busy ? 'disabled' : ''}><b>${d ? `Add the ${plural(ps.length, 'package')} to ${esc(d)}` : some ? `Add the other ${plural(ps.length, 'package')}` : `Add ${ps.length === 1 ? 'the package' : `all ${ps.length} packages`} to my cart`}</b><small>${eur(rest(ps))}, ${about(CMC.seconds(ps.length * 2))}. Does not pay.</small></button>` : ''; };
    const confirm = mem.confirm ? `<div class="o-note plain"><p>Put ${plural(sum(left.filter(p => mem.confirm === '*' || destOf(p) === mem.confirm).flatMap(open), todo), 'card')} in your Cardmarket cart? They are reserved for you there, and Cardmarket only wants cards in a cart that you really buy. So do this when you are ready to order.</p><div class="o-row" style="margin-top:9px"><button type="button" class="o-btn go small" data-act="fillyes"><b>Yes, fill my cart</b></button><button type="button" class="o-btn line small" data-act="fillno"><b>Not yet</b></button></div></div>` : '';
    put(el, `<div class="o-slip"><div><div class="o-total">${eur(r.total)}</div>
        <p class="o-sub">${plural(r.shipments.length, 'package')}: ${eur(r.cardsCost)} cards + ${eur(r.shipCost)} post${two ? ` (${dests.map(d => `${r.shipments.filter(p => destOf(p) === d).length} to ${esc(d)}`).join(', ')})` : ''}</p>
        ${mem.alone && mem.alone - r.total > 0.004 ? `<p class="o-dim" style="margin-top:4px">Sent to ${esc(ctx.dest)} only it would cost ${eur(mem.alone)}.</p>` : ''}</div>${chart()}</div>
      ${missing.length ? `<div class="o-note">Not enough copies yet: ${missing.map(m => `${esc(plain(m.card))} (${m.missing} short)`).join(', ')}. Look further, or allow a worse condition in the rules.</div>` : ''}
      ${open2 && !busy ? `<div class="o-note">It is not clear yet whether ${plural(open2, 'offer')} went into your cart. Press the green button again: your cart is looked at first, so nothing goes in twice.</div>` : ''}
      ${bad.length ? `<div class="o-note">${plural(bad.length, 'offer was', 'offers were')} sold or got dearer in the meantime, so ${bad.length === 1 ? 'it was' : 'they were'} not added. Everything else is safe in your cart.</div>` : ''}
      ${all ? `<div class="o-note ok"><b>Everything is in your Cardmarket cart${mem.total ? ` (${eur(mem.total)} with post)` : ''}.</b> For each seller pick the shipping shown on the stamp: Cardmarket sometimes preselects a dearer tracked one.${two ? ` Check out the ${esc(dests[0])} packages with that address first, then the others.` : ''}</div>` : ''}
      ${lost && !busy ? `<div class="o-note plain">${plural(lost, 'copy', 'copies')} you added earlier ${lost === 1 ? 'is' : 'are'} not needed for this cart. Remove ${lost === 1 ? 'it' : 'them'} on Cardmarket if you do not want ${lost === 1 ? 'it' : 'them'}.</div>` : ''}
      ${err}${note}${confirm}
      <div class="o-row o-act">${mem.cut && !confirm ? `<button type="button" class="o-btn ink big" data-act="resume" ${busy ? 'disabled' : ''}><b>Go on</b><small>Continues where it stopped, ${about(CMC.seconds(Math.max(8, pages(depthNow()) - (mem.trail.length ? mem.trail[mem.trail.length - 1].pages : 0))))}</small></button>` : ''}${bad.length && !confirm ? `<button type="button" class="o-btn ink big" data-act="replace" ${busy ? 'disabled' : ''}><b>Find replacements</b><small>Keeps what is in your cart, takes a second</small></button>` : ''}${confirm ? '' : all ? `<a class="o-btn go big" href="${CMC.HERE}/ShoppingCart" target="_blank" rel="noopener" style="color:#fff;text-decoration:none"><b>Open my Cardmarket cart</b></a>` : two ? dests.map(goText).join('') : goText('')}
        ${mem.cut ? '' : `<button type="button" class="o-btn line" data-act="further" ${busy ? 'disabled' : ''}><b>Look further</b><small>30 more pages, ${about(CMC.seconds(30))}</small></button>`}</div>
      <p class="o-dim" style="margin-top:13px;font-size:13px;max-width:none">Prices from ${ago(mem.at)}${pagesLine()}. <button type="button" class="o-link" data-act="fresh" ${busy ? 'disabled' : ''}>${old ? 'Prices are getting old: start again' : 'Start again with fresh prices'}</button>${added.size ? ` · <button type="button" class="o-link" data-act="checkcart" ${busy ? 'disabled' : ''} title="After buying, or after taking something out on Cardmarket: opens your cart once and corrects the marks here">Check my cart</button>` : ''}</p>`);
  }

  function renderFewer() {
    const el = part('fewer');
    if (!el) return;
    const best = mem.cart, L = mem.fewer, ok = best && !mem.busy && L && L.length;
    el.hidden = !ok;
    if (!ok) return;
    const alt = (k, r) => `<button type="button" class="o-alt" data-act="view" data-n="${k || ''}" aria-pressed="${(mem.view || null) === k}"><b>${plural(r.shipments.length, 'package')}</b>${eur(r.total)} <small>${k ? `+${eur(r.total - best.total)}` : 'cheapest'}</small></button>`;
    put(el, `<span>Fewer packages?</span>${alt(null, best)}${L.map(x => alt(x.k, x.r)).join('')}`);
  }

  const MARK = '<div class="o-mark"><svg viewBox="0 0 92 66" fill="none" stroke="#20232a"><circle cx="8" cy="54" r="27" stroke-width="2"/><circle cx="8" cy="54" r="20" stroke-width="1"/><path d="M34 47c10-6 17 6 27 0s17 6 31 0M36 54c10-6 16 6 25 0s17 6 31 0M36 61c10-6 16 6 25 0s17 6 31 0" stroke-width="1.7"/></svg></div>';
  function renderPacks() {
    const el = part('packs');
    if (!el) return;
    const r = shown();
    if (!r) { keyed(el, []); return; }
    const { low } = payOf(), off = mem.busy ? 'disabled' : '', two = mem.ctx && mem.ctx.dest2, maybe = new Set(mem.busy ? [] : [...tried.values()].map(v => v.id));
    const WHY = { gone: 'sold', fewer: x => `only ${x.qty} left`, price: x => `now ${eur(x.price)}`, part: x => `only ${x.has} in cart`, unsure: 'in your cart?', failed: 'not added' };
    keyed(el, r.shipments.map(p => {
      const [word, ink] = STAMPS[p.country] || [p.country.toUpperCase(), '#444'], done = inCart(p), t = p.tier, list = p.items[0].card.list, shop = CMC.shopUrl(p.seller, list, 1, CMC.HERE), marked = S.tracked.includes(p.seller), ls = linesOf(p), part2 = ls.filter(l => !todo(l)).length, least = ls.reduce((a, l) => (l.ref.min > a.min ? l.ref : a), { min: 0 });
      const tiles = p.items.flatMap(it => it.lines.map(l => {
        const l0 = low.get(it.card.key), base = l0 ? l0.cost / l0.q : l.price, up = dear(l.price, base), x = l.qty > held(l.ref.id) && (maybe.has(l.ref.id) ? { kind: 'unsure' } : mem.pack.get(l.ref.id)), why = x && WHY[x.kind], v = CAT.loaded && l.ref.pid && CAT.product(l.ref.pid), lab = v ? CAT.label(v) : null;
        return `<div class="o-item${x ? ' bad' : ''}" title="${esc([it.card.name, lab ? `${lab.kind} (${lab.set}${lab.v ? ` ${lab.v}` : ''})` : '', l.ref.cond, l.ref.lang, lab ? '' : l.ref.exp].filter(Boolean).join(', '))}${up ? `. The cheapest copies cost ${eur(base)}, but this one rides along in a package that is sent anyway.` : ''}"><span>${picture(it.card, l.ref.pid)}<b>${l.qty}×</b>${lab && !lab.plain ? `<i style="--v:${lab.colour}">${esc(lab.kind)}</i>` : ''}</span><strong class="${up ? 'up' : ''}">${eur(l.price)}</strong><div>${x ? `<em>${typeof why === 'function' ? why(x) : why}</em> ` : ''}${esc(plain(it.card)).replace(/\.(?=[A-Z])/g, '.<wbr>')}</div></div>`;
      })).join('');
      return [p.seller, `<article class="o-pack${done ? ' in' : ''}${mem.adding === p.seller ? ' now' : ''}">
        <div class="o-who"><h3><a href="${esc(shop)}" target="_blank" rel="noopener">${esc(p.seller)}</a></h3><p>${esc(p.country)}, ${esc(p.sales || '0')} sales${p.pro ? ', shop' : ''}</p>${two && destOf(p) && destOf(p) !== mem.ctx.dest ? `<span class="o-tag">send to ${esc(destOf(p))}</span> ` : ''}${p.trackedOnly ? `<span class="o-tag">${marked ? 'tracked only (your mark)' : 'ships tracked only'}</span>` : ''}${least.min > p.value + 0.004 ? `<span class="o-tag" title="${esc(least.note)}">asks for ${eur(least.min)} at least</span>` : ''}</div>
        <div class="o-stamp" style="--c:${ink}" title="${t ? `${esc(t.name)}: ${eur(t.price)} for ${plural(p.count, 'card')}, ${t.tracked ? 'tracked' : 'not tracked'}. ${t.maxCards > p.count ? `${plural(t.maxCards - p.count, 'more card')} would fit at this price` : 'It is full: one more card costs more post'}` : 'No shipping method found'}"><span>${esc(word)}</span><b>${t ? num(t.price) : '-'}</b><em>${t && t.tracked ? 'tracked' : 'letter'}</em>${done ? MARK : ''}</div>
        <div class="o-items">${tiles}</div>
        <div class="o-foot"><p><b>${eur(p.value + (t ? t.price : 0))}</b>${num(p.value)} cards + ${t ? num(t.price) : '-'} post</p><div class="o-row">${done ? '<span class="o-in">in your cart</span>' : `${part2 ? `<span class="o-in">${part2} of ${ls.length} in your cart</span>` : ''}${canAdd(p) ? `<button type="button" class="o-btn small" data-act="addone" data-seller="${esc(p.seller)}" ${off}><b>${mem.adding === p.seller ? 'Adding…' : part2 ? 'Add the rest' : 'Add to cart'}</b></button>` : ''}`}
          <details class="o-menu"><summary aria-label="More for ${esc(p.seller)}">More</summary><div>
            <a href="${esc(shop)}" target="_blank" rel="noopener">Open this shop<small>with your wants list as filter</small></a>
            <button type="button" data-act="ban" data-seller="${esc(p.seller)}" ${off}>Leave this seller out<small>and work the cart out without them</small></button>
            ${p.trackedOnly && !marked ? '' : `<button type="button" data-act="${marked ? 'untrack' : 'track'}" data-seller="${esc(p.seller)}" ${off}>${marked ? 'Remove the tracked-only mark' : 'They only offer tracked post'}<small>${marked ? 'price them with normal letters again' : 'use this when Cardmarket\'s cart shows only tracked shipping for them'}</small></button>`}
          </div></details></div></div></article>`];
    }));
  }

  /* ---------- clicks and typing ---------- */
  const toggleIn = (list, x, on) => { const i = list.indexOf(x); if (on && i < 0) list.push(x); if (!on && i >= 0) list.splice(i, 1); };
  function rulesChanged() { persist(); mem.ctx = null; mem.fewer = null; renderRules(); renderPaper(); if (mem.cart) again(); }
  function cardChanged(c) { persist(); mem.note = null; if (mem.cart) { mem.fewer = null; mem.view = null; again(); } renderDeck(); renderPaper(); renderFewer(); return c; }
  const ACT = {
    rules: () => { mem.rules = !mem.rules; renderRules(); },
    pick: b => (S.picked.length === 1 && S.picked[0] === b.dataset.id ? pick(b.dataset.id, 'reload') : pick(b.dataset.id)),
    add: b => pick(b.dataset.id, 'add'), drop: b => pick(b.dataset.id, 'drop'),
    reload: async () => { for (const id of S.picked.slice()) await pick(id, 'reload'); },
    paste: () => { mem.paste = !mem.paste; renderLists(); renderPaste(); if (mem.paste) $('#o-text')?.focus(); },
    savedeck: () => saveDeck(),
    toggle: (b, c) => { c.on = c.on === false; cardChanged(c); },
    less: (b, c) => { c.need = Math.max(0, c.need - 1); cardChanged(c); }, more: (b, c) => { c.need = Math.min(99, c.need + 1); cardChanged(c); },
    find: () => search('find'), resume: () => search('resume'), fresh: () => search('fresh'), further: () => search('more'), last: () => showLast(),
    stop: () => { CMC.stop(); if (mem.engine) mem.engine.stop(); },
    view: b => { mem.view = b.dataset.n ? +b.dataset.n : null; mem.confirm = ''; renderCart(); },
    fill: b => { mem.confirm = b.dataset.dest || '*'; renderPaper(); $('#cmo-root [data-act="fillno"]')?.focus(); },
    fillno: () => { mem.confirm = ''; renderPaper(); },
    fillyes: () => { const d = mem.confirm; fill(shown().shipments.filter(p => d === '*' || destOf(p) === d)); },
    addone: b => fill(shown().shipments.filter(p => p.seller === b.dataset.seller)),
    replace: () => resolve(),
    checkcart: () => checkCart(),
    apply: () => { mem.applying = true; renderDeck(); $('#cmo-root [data-act="applyno"]')?.focus(); }, applyno: () => { mem.applying = false; renderDeck(); }, applyyes: () => applyDeck(),
    ban: b => { toggleIn(S.out, b.dataset.seller, true); rulesChanged(); }, unban: b => { toggleIn(S.out, b.dataset.seller, false); rulesChanged(); },
    track: b => { toggleIn(S.tracked, b.dataset.seller, true); rulesChanged(); },
    untrack: b => { const n = b.dataset.seller, s = mem.store.sellers.get(n); toggleIn(S.tracked, n, false); if (s) s.trackedOnly = false; for (const x of mem.store.offers.values()) if (x.seller === n) x.trackedOnly = false; rulesChanged(); },
  };
  document.addEventListener('click', e => {
    if (!e.target.closest) return;
    document.querySelectorAll('#cmo-root .o-menu[open]').forEach(m => { if (!m.contains(e.target) || e.target.closest('.o-menu>div')) m.open = false; });
    const b = e.target.closest('#cmo-root [data-act]');
    if (!b || b.disabled) return;
    const key = b.closest('[data-key]')?.dataset.key, c = key && S.cards.find(x => x.key === key);
    const run = ACT[b.dataset.act];
    if (run) Promise.resolve().then(() => run(b, c)).catch(err => { mem.error = `Something went wrong: ${err.message}`; console.warn('optimizer', err); render(); });
  });
  document.addEventListener('change', e => {
    const t = e.target;
    if (!t.closest || !t.closest('#cmo-root')) return;
    if (t.dataset.depth) { S.settings.depth = t.dataset.depth; persist(); renderPaper(); $(`#cmo-root [data-depth="${t.dataset.depth}"]`)?.focus(); return; }
    if (t.dataset.set) {
      const k = t.dataset.set, v = t.type === 'checkbox' ? t.checked : t.type === 'number' ? Math.max(0, +String(t.value).replace(',', '.') || 0) : t.value;
      S.settings[k] = k === 'cond' ? +v : v;
      rulesChanged();
      if (k === 'cond' || k === 'anyLang' || k === 'customs') { if (mem.cart) { mem.note = { text: 'The rules changed. This cart is worked out from the offers already read; Look further also reads the ones the new rules allow.' }; renderPaper(); } }
      shipping().catch(() => {});
      return;
    }
    if ('need' in t.dataset) { const c = S.cards.find(x => x.key === t.closest('[data-key]').dataset.key); if (c) { c.need = Math.max(0, Math.min(99, parseInt(t.value, 10) || 0)); cardChanged(c); } }
  });
  document.addEventListener('input', e => { const k = e.target.dataset && e.target.dataset.deck; if (k && e.target.closest('#cmo-root')) { mem.deck[k] = e.target.value; if (k === 'text') renderRead(); } });
  document.addEventListener('keydown', e => {
    if (!e.target.closest || !e.target.closest('#cmo-root')) return;
    if (e.key === 'Escape') { const m = $('#cmo-root .o-menu[open]'); if (m) { m.open = false; $('summary', m).focus(); } else if (mem.confirm) { mem.confirm = ''; renderPaper(); } }
    // Enter in a field finishes that field, it never starts anything
    if (e.key === 'Enter' && !e.isComposing && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); e.target.blur(); }
  });

  /* ---------- header button and page ---------- */
  const ICON = '<svg viewBox="0 0 32 32" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3.5 8.5h25v16h-25z"/><path d="m3.5 9 12.500 9 12.500-9"/><path d="M22 4.500h6.500v6.500" stroke-width="0"/></svg>';
  function addButton() {
    if (document.getElementById('cmo-nav')) return;
    const li = document.createElement('li');
    li.id = 'cmo-nav'; li.className = cartLink.parentElement.className;
    li.innerHTML = `<a class="${esc(cartLink.className)}" href="${CMC.HERE}/Wants${ROUTE}" title="Find the cheapest way to buy a wants list">${ICON}<div class="line-height115 ms-md-2"><span class="d-none d-xl-block">Optimizer</span><span class="text-nowrap d-none d-sm-block small text-muted">v2</span></div></a>`;
    cartLink.parentElement.after(li);
    li.addEventListener('click', e => { if (/\/Wants\/?$/.test(location.pathname)) { e.preventDefault(); location.hash = ROUTE; } });
  }
  function mount(r) {
    r.innerHTML = SKELETON;
    render(); loadLists(true);
    countries().then(() => { renderRules(); return shipping(); }).catch(e => { mem.error = e.message; renderPaper(); });
    CAT.ready().then(render, () => {}); LISTS.recall().then(render);
    if (!mem.saved && !mem.cart) CM.big.get('last').then(v => { if (v && !mem.saved && !mem.cart) { mem.saved = v; renderPaper(); } }).catch(() => {});
    solverP = solverP || freshSolver().catch(e => { solverP = null; console.warn('optimizer: solver', e); return null; });
    solverP.then(h => { if (!h) solverP = null; });
    const o = load('cmo3:open', null); if (o) { save('cmo3:open', null); if (Date.now() - o.at < 90e3) pick(o.id); } // sent here from a want list
  }
  // what older versions saved for every page to carry around is not needed any more
  try { if (!load('cm:clean4', 0)) { GM_listValues().filter(k => /^cmo:(offers:|ship:|lists$|countries$|pending$)|^cmo3:(last|catalog)$/.test(k)).forEach(k => GM_deleteValue(k)); save('cm:clean4', 1); } } catch (e) { /* nothing to clean */ }
  CM.css(CMO_CSS);
  addButton();
  PAGES.add({ name: 'optimizer', id: 'cmo-root', title: 'Optimizer v2', when: () => location.hash === ROUTE && HOME.test(location.pathname), mount });
  CM.on(['hide'], () => { if (root()) { renderRules(); if (mem.cart) rulesChanged(); else render(); } });
  window.addEventListener('beforeunload', e => { if (mem.busy === 'add') e.preventDefault(); });
  // leaving in the middle of a search: the cart found so far can be shown again later
  window.addEventListener('pagehide', () => { if (mem.busy === 'search' && mem.cart) keepLast(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !mem.busy && root()) document.title = TITLE; });
  return { open: id => { if (HOME.test(location.pathname)) { location.hash = ROUTE; setTimeout(() => pick(id), 0); } else { save('cmo3:open', { id, at: Date.now() }); location.href = `${CMC.HERE}/Wants${ROUTE}`; } } };
};
CM.ready(() => { if (CM.game() === 'OnePiece') OPT = optimizer() || null; });
