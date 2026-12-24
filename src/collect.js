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
      if (loggedOut(d) && CM.loggedIn()) throw fail('login', MSG.login); // offers can be read without a login, too; but not when it got lost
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
