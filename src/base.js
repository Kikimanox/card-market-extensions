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
