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
