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
    if (!CM.loggedIn() || !$('main') || $('header a[href*="/Account"]')?.textContent.trim() === seller) return;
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
