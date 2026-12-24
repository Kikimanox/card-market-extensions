/* Everything about offers on Cardmarket's own pages:
   - card languages that are switched off never show, on any page of any game
   - every offer says which version it really is, with its picture and colour (the "all versions" page mixes them all
     under one picture); on top all versions with their usual price
   - post under the price like on boosters, for 1 to 8 cards and one or more countries, and sorted by the real total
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
    const off = PRIVATE || EVERY ? [] : S.hide.filter(id => NAMES[id]), sel = off.length ? flagIs(off) : '';
    const text = sel ? `.article-row:has(${sel}){display:none!important}` : '';
    if (!rule) rule = CM.css(text); else rule.textContent = text;
  }
  languageRule();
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
    return {
      seller: ($('a[href*="/Users/"]', row) || { textContent: '' }).textContent.trim(), from: loc ? country.get(loc.slice(loc.lastIndexOf(':') + 1).trim()) : 0, to: est ? lastCountry(est) : 0, lang: langOf(row), product: productOf(row),
      sales: parseInt((($('.sell-count', row) ? tip($('.sell-count', row)) || $('.sell-count', row).textContent : '').match(/\d[\d.,]*/) || [])[0]?.replace(/[.,]/g, ''), 10), cond: ['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'].indexOf(($('.article-condition .badge', row) || $('.article-condition', row) || row).textContent.trim()) + 1,
      price: $$('.price-container .color-primary, .mobile-offer-container .color-primary', row).map(e => money(e.textContent)).find(isFinite), qty: parseInt(($('.item-count', row) || {}).textContent, 10) || 1,
      vat: vat ? (parseFloat((tip(vat).match(/(\d+(?:[.,]\d+)?)\s*%/) || [])[1]) || 0) / 100 : 0,
      // the orange triangle: this seller may only ship with tracking (Cardmarket's booster pages ignore that)
      trackedOnly: tips.some(t => /Untracked shipping is not eligible|nur Versand mit Sendungsverfolgung|envoi suivi est obligatoire/i.test(t)),
      customs: tips.some(t => /customs territory|Zollgebiet|territoire douanier|territorio aduanero|territorio doganale/i.test(t)),
      noPost: tips.some(t => /cannot buy|does not ship to your country|nicht kaufen|liefert nicht/i.test(t)),
    };
  }

  const WORST = ['', 'Mint', 'Near Mint', 'Excellent', 'Good', 'Light Played', 'Played', 'Poor'];

  /* ---------- the page ---------- */
  const KIND = /^Cards\/[^/]+$/.test(PATH) ? 'card' : /^Products\/Singles\/[^/]+\/[^/]+$/.test(PATH) ? 'product' : /^Users\/[^/]+\/Offers\/Singles/.test(PATH) ? 'shop' : '';
  let body = null, home = 0, only = 0, seq = 0, watch = null; // home: the country Cardmarket ships to for this account
  const info = new WeakMap();
  const rows = () => (body ? $$(':scope > .article-row', body) : []);
  const visible = r => !hidden(info.get(r)?.lang || 0);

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
    if (!info.has(row)) { info.set(row, readRow(row)); if (!row.dataset.cmOrder) row.dataset.cmOrder = String(seq++); if (S.cards > 1) setTimeout(() => amount(row), 60); }
    const r = info.get(row);
    if (r.to && r.to !== home) { home = r.to; CM.save('cm:home', home); }
    mark(row, r);
    if (!S.ship || KIND === 'shop' || !r.from || !isFinite(r.price) || showsPost(row)) { $$('.cm-post', row).forEach(b => b.remove()); return; }
    const want = +row.dataset.cmAmount || gold.get(row) || S.cards, n = Math.min(want, r.qty), value = r.price * n, many = dests().length > 1;
    r.per = {}; // cost of one card with its share of the post, per country
    const lines = await Promise.all(dests().map(async to => {
      const c = POST.COUNTRIES[to], name = POST.SHORT[to];
      let t; try { t = await POST.tiers(r.from, to); } catch (e) { return [to, name, '?', `Post from ${POST.COUNTRIES[r.from]} to ${c} did not load. Reload the page to try again.`, 'q']; }
      const m = CMO.shipFor(r.trackedOnly ? t.tracked : t.all, n, value);
      if (!m) { r.per[to] = Infinity; return [to, name, '-', `Cardmarket lists no ${r.trackedOnly ? 'tracked ' : ''}post from ${POST.COUNTRIES[r.from]} to ${c} for ${eur(value)}.`, 'no']; }
      const step = POST.steps(r.trackedOnly ? t.tracked : t.all, value).find(x => x[0] >= n), cap = step ? step[0] : m.maxCards, next = CMO.shipFor(r.trackedOnly ? t.tracked : t.all, cap + 1, value);
      const total = value * (1 + r.vat) + m.price, no = r.noPost && to === home, maybe = r.noPost && to !== home;
      r.per[to] = no ? Infinity : total / n;
      const why = r.trackedOnly ? ' (this seller only ships with tracking)' : m.tracked && value > 25 ? ' (over 25 € only tracked post is allowed)' : '', vat = r.vat ? ` + ${eur(value * r.vat)} VAT` : '';
      return [to, name, num(m.price), no ? `This seller does not ship to ${c}.` : `Post to ${c} for ${plural(n, 'card')}: ${m.name}, ${m.tracked ? 'tracked' : 'not tracked'}${why}. Together ${eur(total)} (${eur(value)}${vat} + ${eur(m.price)})${n > 1 ? `, ${eur(total / n)} per card` : ''}.${n < want ? ` This seller has only ${n}.` : ''}`
        + (next && !no ? ` ${cap === n ? `This letter is full: with ${plural(cap + 1, 'card')} the post is ${eur(next.price)}.` : POST.explain(t, r.trackedOnly)}` : '')
        + (maybe ? ` Not sure yet: Cardmarket only checks your own country (${POST.COUNTRIES[home]}). It may need your ${c} address as the main one.` : '') + (r.customs && !r.vat ? ' From outside the EU: import VAT and a handling fee can come on top.' : ''), no ? 'no' : maybe ? 'maybe' : '', no || cap > 99 ? 0 : cap, cap === n];
    }));
    boxes(row).forEach(b => {
      CM.keyed(b, lines.map(([to, name, text, t, cls, cap, full]) => [to, `<div class="cm-line ${many ? 'cm-t' + tone(to) : ''} ${cls}" data-tip="${esc(t)}">${many ? `<i>${name}</i>` : '<span class="fonticon-shipping-methods" aria-hidden="true"></span>'} <span>${text}${/\d/.test(text) ? ' €' : ''}${cls === 'maybe' ? '?' : ''}</span>${cap ? `<small class="${full ? 'full' : ''}">up to ${cap}</small>` : ''}</div>`]));
      $$('.cm-line', b).forEach(l => { if (l._tip !== l.dataset.tip) { l._tip = l.dataset.tip; tooltip(l, l.dataset.tip); } });
    });
    row.classList.toggle('cm-few', n < want);
    const count = $('.col-offer .item-count', row); if (count) count.title = n < want ? `Only ${n}, you want ${want}` : '';
  }

  /* ---------- versions ---------- */
  function mark(row, r) {
    const away = r.noPost && dests().every(d => d === home);
    r.why = away && S.noPost === 'hide' ? 'post' : S.minSales && r.sales < S.minSales ? 'sales' : S.minCond < 7 && r.cond > S.minCond ? 'cond' : ''; // hidden by the special settings
    row.classList.toggle('cm-nopost', away && S.noPost === 'dim'); row.classList.toggle('cm-gone', !!r.why || (only && r.product !== only));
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
        ${p.id === here ? '<span>this page</span>' : KIND === 'card' && n ? `<button type="button" data-only="${p.id}" aria-pressed="${only === p.id}">${only === p.id ? 'Show all again' : `Only these ${n}`}</button>` : ''}</div></div>`];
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
    const plain = !S.ship || (!S.sort && S.cards === 1), k = plain ? r => +r.dataset.cmOrder : key;
    const top = [...gold.keys()], first = r => { const i = top.indexOf(r); return i < 0 ? 99 : i; };
    const want = list.map(r => [first(r), k(r), +r.dataset.cmOrder, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).map(x => x[3]);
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
    if (!el) { el = document.createElement('div'); el.id = 'cm-bar'; table.prepend(el); }
    const D = dests(), many = D.length > 1, now = S.sort && D.includes(S.sort) ? S.sort : S.sort ? D[0] : 0, open = !!$('details[open]', el);
    const box = (id, name) => `<label><input type="checkbox" data-dest="${id}" ${D.includes(id) ? 'checked' : ''}>${CM.flag(POST.SHORT[id] === 'SLO' ? 'SI' : POST.SHORT[id])}${name}</label>`;
    const top = [...new Set([home || D[0], ...(POST.NEAR[home] || []), ...D])], back = document.activeElement && el.contains(document.activeElement) && document.activeElement.matches('[data-cards]');
    CM.put(el, `<span>I want</span><select data-cards aria-label="How many copies">${[1, 2, 3, 4, 5, 6, 7, 8].map(n => `<option value="${n}" ${S.cards === n ? 'selected' : ''}>${plural(n, 'card')}</option>`).join('')}</select><span>in</span><select data-cond aria-label="Worst condition">${WORST.map((n, i) => (i ? `<option value="${i}" ${S.minCond === i ? 'selected' : ''}>${i === 7 ? 'any condition' : i === 1 ? 'Mint' : `${n} or better`}</option>` : '')).reverse().join('')}</select><span>sent to</span>
      <details class="cm-drop" ${open ? 'open' : ''}><summary>${esc(words(D.map(d => POST.COUNTRIES[d])) || 'nowhere')}</summary><div>${top.map(id => box(id, POST.COUNTRIES[id])).join('')}<select data-more aria-label="Another country"><option value="">Another country…</option>${Object.entries(POST.COUNTRIES).filter(([id]) => !top.includes(+id)).sort((a, b) => (a[1] < b[1] ? -1 : 1)).map(([id, n]) => `<option value="${id}">${n}</option>`).join('')}</select></div></details>
      <span class="cm-by">Cheapest first by</span><span class="cm-sort" role="group" aria-label="Sort offers">${D.map(id => `<button type="button" data-sort="${id}" aria-pressed="${now === id}" class="${many ? 'cm-t' + tone(id) : ''}">card + post${many ? ` <i>${POST.SHORT[id]}</i>` : ''}</button>`).join('')}<button type="button" data-sort="0" aria-pressed="${!now}">card price</button></span>`);
    if (back) $('[data-cards]', el).focus();
  }
  /* ---------- the best buy: as many copies as the bar says for the least money, post included ----------
     Worked out exactly (best.js) from the offers on the page, so sellers, languages, versions and conditions that are hidden
     never count, and it follows every change. Left out are sellers who do not ship there and those outside the EU whose import costs nobody can tell. */
  let digging = null, gold = new Map(), packs = 0, deal = null; // gold: row -> copies to buy there; packs: number of packages picked by hand
  const inCart = new Map(), lowest = new Map(); // offers put in the cart from here; cheapest post from anywhere, per country
  const goal = () => (dests().includes(S.sort) ? S.sort : dests()[0]);
  const moreButton = () => { const b = $('#loadMoreButton'); return b && !b.disabled && b.offsetParent !== null ? b : null; };
  function thaw() { if (deal && !deal.busy) deal = null; } // something was changed: work it out anew, also after filling the cart
  async function plansTo(to) {
    const by = new Map();
    for (const r of rows()) {
      const x = info.get(r), left = x.qty - (inCart.get(r.id) || 0);
      if (!x.from || !isFinite(x.price) || !visible(r) || r.classList.contains('cm-gone') || x.noPost || (x.customs && !x.vat) || left < 1) continue;
      const k = `${x.seller}|${x.from}`; if (!by.has(k)) by.set(k, { name: x.seller, from: x.from, offers: [] });
      const s = by.get(k); s.tracked = s.tracked || x.trackedOnly; s.offers.push({ id: r.id, price: x.price, qty: left, vat: x.vat });
    }
    await Promise.all([...by.values()].map(async s => { try { const t = await POST.tiers(s.from, to); s.tiers = s.tracked ? t.tracked : t.all; } catch (e) { /* no post known, no offer */ } }));
    const list = [...by.values()].filter(s => s.tiers && s.tiers.length), out = BEST.plans(list, S.cards);
    out.copies = CM.sum(list, s => CM.sum(s.offers, o => o.qty));
    return out;
  }
  async function bestBuy() { // -> row -> copies
    if (deal && (deal.busy || deal.done)) return gold;
    if (!S.best || !S.ship || !['card', 'product'].includes(KIND) || !rows().length || showsPost(rows()[0])) { deal = null; return new Map(); }
    const to = goal(), [list, ...others] = await Promise.all([to, ...dests().filter(d => d !== to)].map(async d => Object.assign(await plansTo(d), { to: d }))), now = { to, list, others, n: S.cards, sure: null, count: rows().length };
    deal = now;
    const plan = list.find(p => p.packages === packs) || list[list.length - 1]; if (!plan) return new Map();
    now.plan = plan;
    // could an offer that is not loaded yet beat it? The list goes by price, so every further card costs at least the last one
    const line = rows().map(r => [+r.dataset.cmOrder, info.get(r).price]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    if (!moreButton()) now.sure = rows().length < 300;
    else if (line.every((x, i) => !i || x >= line[i - 1] - 0.005)) {
      if (!lowest.has(to)) lowest.set(to, POST.table(to).then(t => Object.values(t), () => { lowest.delete(to); return null; }));
      lowest.get(to).then(t => { if (!t || deal !== now) return; now.sure = BEST.certain(list, S.cards, line[line.length - 1], (k, v) => Math.min(...t.map(x => { const m = CMO.shipFor(x.all, k, v); return m ? m.price : Infinity; }))); panel(); });
    }
    return new Map(plan.parts.flatMap(p => [...p.take].map(([id, n]) => [document.getElementById(id), n])).filter(x => x[0]));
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
  function panel() {
    const at = $('#cm-bar'); let el = $('#cm-best');
    if (!deal || !at || !S.best) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('section'); el.id = 'cm-best'; el.setAttribute('aria-label', 'Best buy'); at.after(el); }
    const { to, list, others, plan, n, sure } = deal, where = esc(POST.COUNTRIES[to]), more = moreButton(), seen = `${rows().length} offers`,
      deeper = digging ? `<span class="cm-bbn" role="status"><i class="cm-spin"></i>${seen} looked at, going on…</span><button type="button" class="cm-bbd" data-enough>${digging.stop ? 'Stopping…' : 'Stop'}</button>` : `<button type="button" class="cm-bbd" data-deeper title="Loads more offers until none of them could be cheaper any more">Keep looking</button>`;
    if (!plan) { CM.put(el, `<p><b>These offers have only ${plural(list.copies, 'copy', 'copies')} for ${where}, you want ${n}.</b> ${more ? deeper : ''}</p>`); return; }
    const from = plural(plan.packages, 'seller'), cost = p => eur(p.cost), last = list[list.length - 1];
    const cards = plan.parts.flatMap(p => [...p.take].map(([id, k], i) => { const x = info.get(document.getElementById(id)) || {}; return `<button type="button" data-row="${esc(id)}" title="${esc(`${k} × ${eur(x.price)}${i ? '' : ` + ${eur(p.post)} post (${p.method.name})`}. Click to see the offer.`)}"><b>${k} ×</b> ${esc(p.seller.name)}${x.cond > 2 ? ` <em>${WORST[x.cond]}</em>` : ''} ${i ? '' : `<i>${eur(p.cost)}</i>`}</button>`; })).join('');
    const button = deal.done ? `<a class="cm-bbgo" href="${CM.site()}/ShoppingCart"><b>Open my cart</b><small>${plural(n, 'card')} from ${from} added</small></a>` : deal.busy ? `<p class="cm-bbgo wait" role="status"><b>${esc(deal.busy)}</b><small>Please wait a moment</small></p>` : `<button type="button" class="cm-bbgo" data-fill><b>Put ${n === 1 ? 'it' : `these ${n}`} in my cart</b><small>from ${from}. Does not pay.</small></button>`;
    const near = list.filter(p => p === plan || p === last || p.cost <= Math.max(last.cost * 1.35, last.cost + 1.5)); // twice the price for one letter less is no choice
    const fewer = near.length > 1 && !deal.done && !deal.busy ? `<span>Fewer packages?</span>${near.slice().reverse().map(p => `<button type="button" class="cm-bbp" data-packs="${p.packages}" aria-pressed="${p === plan}">${plural(p.packages, 'package')} <b>${cost(p)}</b>${p === last ? '' : ` <small>+${eur(p.cost - last.cost)}</small>`}</button>`).join('')}` : '';
    const else1 = !deal.done && !deal.busy ? others.filter(o => o.length).map(o => `<button type="button" class="cm-bbp cm-t${tone(o.to)}" data-sort="${o.to}">sent to ${esc(POST.COUNTRIES[o.to])} <b>${cost(o[o.length - 1])}</b></button>`).join('') : '';
    CM.put(el, `<div><p>Best buy for ${plural(n, 'card')} <strong>${cost(plan)}</strong> <span>with post to ${where}, from ${from}</span></p>${button}</div><div class="cm-bbs">${cards}</div>
      ${deal.said ? `<p class="cm-bbx" role="alert">${esc(deal.said)}</p>` : ''}<div class="cm-bbf">${fewer}${else1}${deal.done || deal.busy ? '' : digging ? deeper : sure === null ? '' : sure ? `<span class="cm-bbk">${more ? `${seen} looked at, no offer further down can beat this.` : `All ${seen} looked at.`}</span>` : `<span class="cm-bbn">${seen} looked at. ${more ? 'Something cheaper could still come.' : 'Cardmarket does not show more than these.'}</span>${more ? deeper : ''}`}</div>`);
  }
  /* "Keep looking": presses Cardmarket's own "Show more" button, one step after the other and calmly, until no further offer
     can beat the best buy, the list ends, or Stop. */
  async function deeper() {
    if (digging) return;
    const me = digging = { stop: false, note: '' }, until = async (f, ms) => { for (let t = 0; t < ms && !me.stop; t += 200) { if (f()) return true; await CMC.sleep(200); } return !!f(); };
    panel();
    for (let b; !me.stop && (b = moreButton());) {
      const had = rows().length; b.click();
      if (!await until(() => rows().length > had, 20000)) { if (!me.stop) me.note = 'Cardmarket sent no more offers. Try again in a minute.'; break; }
      await until(() => deal && deal.count === rows().length && (deal.sure !== null || !moreButton()), 6000); // worked out with the new ones
      if (deal && deal.sure) break;
      await until(() => false, 1300 + Math.random() * 1200);
    }
    digging = null; if (deal && me.note) deal.said = me.note; panel();
  }
  /* Puts the gold offers in the Cardmarket cart: the amount box is set and the row's own cart button pressed, one after the
     other. The little number on the cart has to grow each time, otherwise it stops and says so. */
  async function fill() {
    const d = deal; if (!d || d.busy || d.done) return;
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
    d.busy = ''; d.done = true; panel();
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
    const a = S.askMine && S.hide.length && CM.game() === 'OnePiece' && e.target.closest && e.target.closest('a[href]');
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
    const run = ++runs;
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
      const b = e.target.closest && e.target.closest('#cm-bar [data-sort],#cm-strip [data-only],#cm-note [data-mine],#cm-best button');
      $$('.cm-drop[open]').forEach(d => { if (!e.composedPath().includes(d)) d.open = false; });
      if (!b) return;
      if (b.dataset.sort !== undefined) CM.set({ sort: +b.dataset.sort });
      else if (b.dataset.packs) { packs = +b.dataset.packs; thaw(); refresh(); }
      else if (b.dataset.row) { const r = document.getElementById(b.dataset.row); if (r) { r.scrollIntoView({ block: 'center', behavior: 'smooth' }); r.classList.add('cm-flash'); setTimeout(() => r.classList.remove('cm-flash'), 1300); } }
      else if (b.dataset.fill !== undefined) fill();
      else if (b.dataset.deeper !== undefined) deeper();
      else if (b.dataset.enough !== undefined) { if (digging) digging.stop = true; panel(); }
      else if (b.dataset.only) { only = only === +b.dataset.only ? 0 : +b.dataset.only; thaw(); refresh(); }
      else location.href = mine(location.href);
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') $$('.cm-drop[open]').forEach(d => { d.open = false; }); });
  }
  // the cart button should take as many cards as the bar says
  function amount(r) { const s = $('select[name^="amount["]', r), n = gold.get(r) || Math.min(S.cards, info.get(r)?.qty || 1); if (s && !r.dataset.cmAmount && +s.value !== n && [...s.options].some(o => +o.value === n)) { s._byUs = true; s.value = String(n); s.dispatchEvent(new Event('change', { bubbles: true })); s._byUs = false; } }
  const amounts = () => rows().forEach(amount);
  CM.on(['ship', 'best', 'cards', 'dests', 'sort', 'versions', 'strip', 'near', 'noPost', 'minSales', 'minCond', 'asiaSets'], ch => { if (ch.includes('cards') || ch.includes('dests')) packs = 0; thaw(); if (ch.includes('cards')) amounts(); refresh(); });
  CM.on(['hide'], () => { if (missing()) setTimeout(() => { if (missing()) location.replace(mine(location.href)); }, 900); });
  CM.ready(start);
  return { mine, langOf, refresh };
})();
