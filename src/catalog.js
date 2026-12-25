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
