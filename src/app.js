/* Optimizer v2 page: header button, the #optimizer-v2 view on the Wants page, the search, the cart, rendering. */
let OPT = null;
const optimizer = () => {
  const ROUTE = '#optimizer-v2', TITLE = 'Optimizer v2 | Cardmarket', HOME = /\/OnePiece\/Wants\/?$/;
  // the cart link is in the header only when logged in; logged out there is no button and no page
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
