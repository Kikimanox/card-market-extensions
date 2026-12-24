/* Optimizer v2 search: finds the cheapest cart while opening few Cardmarket pages.

   v2 read every offer of every card (200 to 700 pages) and solved once at the end. Almost all of that was
   wasted: pricey cards are always bought near the top of their list, and cheap commons are bought from whoever
   already sends a package. So this search works the other way round:
   1. one page per card (the 50 cheapest offers from countries where one letter carries many cards), plus the
      other countries for pricey cards: enough for a first cart;
   2. open the shops in that cart with the wants list filter: one page shows every deck card they have;
   3. solve again, then spend each next page where it can save the most: another shop, or 50 more offers of one
      card. The solver's marginal prices say what one more copy of each card is worth right now.
   The best cart so far is always ready, so it can be stopped at any time.
   On a fully read market (6,118 offers) this lands within about 0.3 % of the proven best cart in 60 pages.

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
    const groupOf = new Map([...groups.bundle.map(n => [n, 'bundle']), ...groups.quick.map(n => [n, 'quick'])]);
    const banned = new Set(rules.excludeSellers), tracked = new Set(rules.tracked || []); // tracked: the buyer's own marks
    const S = { best: null, model: null, trail: [], pages: 0, lastGain: 0, stopped: false, solves: 0, reason: '' };

    // a list is only the same list with the same card, filters and countries (other rules or another address change them)
    const hash = names => names.join().split('').reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7).toString(36);
    const scope = { bundle: hash(groups.bundle), quick: hash(groups.quick) };
    const listKey = (c, g) => `${c.key}|${c.filter || ''}|${g}|${scope[g]}`;
    const shopKey = (seller, list) => `${seller}|${list}`;
    const ok = x => !x.cannotBuy && !(x.customs && rules.excludeCustoms) && tiers[x.country] && !banned.has(x.seller) && CMO.salesNum(x.sales) >= rules.minSales;
    const allowed = x => at.has(x.key) && ok(x) && (!o.accept || o.accept(x, cards[at.get(x.key)]));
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
    async function readList(card, group) {
      const key = listKey(card, group), L = store.lists.get(key) || { read: 0, cut: 0, done: false };
      on({ type: 'step', what: 'list', card, deeper: L.read > 0 });
      const res = await io.list(card, groups[group], L.read);
      S.pages += res.cost || 1;
      res.rows.forEach(r => keepRow(Object.assign(r, { key: card.key })));
      // read, last: how far the page itself goes (rows left out, like French ones, still count)
      const read = res.read !== undefined ? res.read : L.read + res.rows.length;
      L.done = !res.more || read <= L.read; L.read = read; L.at = Date.now();
      L.cut = L.done ? Infinity : res.last !== undefined ? res.last : res.rows[res.rows.length - 1].price;
      store.lists.set(key, L);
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
    // the price above which offers of a card from a country are still unseen (Infinity = all seen)
    function cutFor(card, country) {
      const g = groupOf.get(country), L = store.lists.get(listKey(card, g));
      if (L) return L.cut;
      const other = store.lists.get(listKey(card, g === 'bundle' ? 'quick' : 'bundle'));
      return other && isFinite(other.low) ? other.low : 0.02;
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
      // unseen sellers: if one with every card at the cut prices would help, the lists that matter most go deeper
      const deeper = new Map();
      for (const country of groupOf.keys()) {
        const cuts = cards.map(c => cutFor(c, country)), units = [];
        cuts.forEach((cut, i) => { const g = lam[i] - cut; if (cut !== Infinity && g > 0) for (let q = 0; q < needs[i]; q++) units.push([g, cut]); });
        if (pack(units, tiers[country].all) <= 0) continue;
        cuts.forEach((cut, i) => {
          const g = (lam[i] - cut) * needs[i], k = i + '|' + groupOf.get(country);
          if (cut !== Infinity && g > (deeper.get(k) || 0)) deeper.set(k, g);
        });
      }
      for (const [k, g] of deeper) { const [i, group] = k.split('|'); out.push({ kind: 'list', card: cards[+i], group, score: g * 0.6 - 0.3 }); }
      return out.sort((a, b) => b.score - a.score);
    }

    /* ---------- the search ---------- */
    const cheap = card => {
      const p = [...store.offers.values()].filter(x => x.key === card.key && allowed(x)).map(x => x.price).sort((a, b) => a - b);
      return p.length >= 10 && p[9] < 0.3;
    };
    const lowest = () => { for (const c of cards) for (const g of ['bundle', 'quick']) { const L = store.lists.get(listKey(c, g)); if (L && L.low === undefined) { let low = Infinity; for (const x of store.offers.values()) if (x.key === c.key && x.price < low) low = x.price; L.low = low; } } };
    const over = limit => S.stopped || S.pages >= limit;

    /* limit: pages to open at most. patience: pages without a better cart before it settles. */
    async function run({ limit = 60, patience = 22 } = {}) {
      const first = groups.bundle.length ? 'bundle' : 'quick', second = first === 'bundle' ? 'quick' : null;
      S.reason = '';
      for (const c of cards) { if (over(limit)) break; if (!store.lists.has(listKey(c, first))) await readList(c, first); }
      lowest();
      if (!over(limit) && second && groups.quick.length) {
        const pricey = cards.filter(c => !cheap(c) && !store.lists.has(listKey(c, second)));
        if (pricey.length) { const f = await solve(); report(f.model, f.r); }
        for (const c of pricey) { if (over(limit)) break; await readList(c, second); }
        lowest();
      }
      for (;;) {
        const { model, r } = await solve();
        report(model, r);
        if (S.stopped) { S.reason = 'stopped'; break; }
        if (S.pages >= limit) { S.reason = 'limit'; break; }
        // shops already in the cart first: their package is paid for, so anything else they have rides along free
        // (big lists: the cart still changes a lot in between, there they compete by score like all others)
        const open = [];
        for (const p of S.best.shipments) for (const list of new Set(p.items.map(i => i.card.list))) { const H = store.shops.get(shopKey(p.seller, list)); if (!H) open.push([p.seller, list]); }
        if (open.length && !S.heavy) { for (const [s, l] of open) { if (over(limit)) break; await readShop(s, l); } continue; }
        const next = candidates(model.lam || await marginals(model));
        if (!next.length || next[0].score < -1.6 || (S.pages - S.lastGain >= patience && next[0].score < 0.4)) { S.reason = 'settled'; break; }
        for (const c of next.slice(0, 2)) { if (over(limit)) break; if (c.kind === 'shop') await readShop(c.name, c.list); else await readList(c.card, c.group); }
      }
      if (S.heavy) { on({ type: 'step', what: 'last' }); const f = await solve({ exact: true }); report(f.model, f.r); }
      return S;
    }
    return { run, solve, likely, state: S, groups, stop() { S.stopped = true; }, candidates, marginals };
  }
  const newStore = () => ({ offers: new Map(), sellers: new Map(), lists: new Map(), shops: new Map() });
  return { create, newStore, countryGroups, PER_LIST };
})();
if (typeof module !== 'undefined') module.exports = CMS;
