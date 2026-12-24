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
  CM.ready(() => { if (CM.loggedIn()) { original(); addEventListener('hashchange', original); } });
  CM.on(['lists'], () => PAGES.go());
  CM.on(['hide', 'asiaSets', 'near'], () => { if ($('#cm-list') && CAT.loaded) { seek(); draw(); } if ($('#cm-lists')) drawHome(); });
  return { remember, recall, make, fresh, get dirty() { return !!(E && plan().pages); }, _test: { get E() { return E; }, plan } };
})();
