// ==UserScript==
// @name         OPlayTCG: Export for Cardmarket
// @namespace    https://github.com/Kikimanox/card-market-extensions
// @version      1.0.0
// @description  "Export for CM" in the OPlayTCG deck builder: choose which cards of a deck you are missing, then copy the list or open it on Cardmarket as a new want list.
// @homepageURL  https://github.com/Kikimanox/card-market-extensions
// @supportURL   https://github.com/Kikimanox/card-market-extensions/issues
// @updateURL    https://raw.githubusercontent.com/Kikimanox/card-market-extensions/main/oplaytcg-cardmarket-export.user.js
// @downloadURL  https://raw.githubusercontent.com/Kikimanox/card-market-extensions/main/oplaytcg-cardmarket-export.user.js
// @match        https://oplaytcg.com/*
// @match        https://www.oplaytcg.com/*
// @noframes
// @run-at       document-idle
// @grant        none
// ==/UserScript==
/* A button next to "Proxies" in the deck builder. It opens a window like the one for proxies: the deck on the left, and
   instead of the pages to print the list for Cardmarket on the right.
   The deck is only read, never changed, and nothing is sent anywhere. "Open as new want list" puts the list behind the # of
   Cardmarket's address, a part that never leaves the browser. There "Cardmarket Optimizer v2" (4.5.0 or newer) fills it into
   its window for a new want list. Without that script the text can be copied and pasted.
   Colours, fonts and the big buttons are the site's own, so the window follows its light and dark look. */
(() => {
  'use strict';
  const PRINTER = 'M6 9V3h12v6'; // the icon on the Proxies button, the same in every language of the site
  const WANTS = 'https://www.cardmarket.com/en/OnePiece/Wants';
  const $ = (s, e = document) => e.querySelector(s), $$ = (s, e = document) => [...e.querySelectorAll(s)];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sum = a => a.reduce((x, y) => x + y, 0), plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const icon = (paths, size = 24, w = 1.5) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const LIST = '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3"/>', OUT = '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>', CROSS = '<path d="M18 6 6 18M6 6l12 12"/>';

  /* ---------- the deck as it stands in the builder right now, saved or not ---------- */
  const clean = name => name.replace(/[\p{So}\ufe0f\u200d]/gu, '').replace(/\s+/g, ' ').trim(); // Cardmarket writes no signs like ♡
  function readDeck(button) {
    let panel = button.parentElement; while (panel && !$('[data-deck-pile]', panel)) panel = panel.parentElement;
    const leader = new Map(), main = new Map(), field = $('input', button.parentElement);
    const piles = panel ? $$('[data-deck-pile][aria-label]', panel) : [], seen = piles.filter(p => p.getClientRects().length);
    for (const pile of seen.length ? seen : piles) { // "Atlas ×3", and without a number the leader
      const label = pile.getAttribute('aria-label').trim(), m = label.match(/^(.*?)\s*[×x]\s*(\d+)$/), img = $('img', pile), src = img ? img.getAttribute('src') || '' : '';
      const code = (src.match(/\/([A-Z]{1,4}\d{0,2}-\d{2,3})/) || [])[1], to = m ? main : leader, old = to.get(code);
      if (!code) continue;
      if (!old) to.set(code, { code, name: clean(m ? m[1] : label), n: m ? +m[2] : 1, src }); else if (m) old.n += +m[2]; // one card in two artworks
    }
    return { id: new URLSearchParams(location.search).get('deck') || '', title: field ? field.value.trim() : '', groups: [['Leader', [...leader.values()]], ['Main Deck', [...main.values()]]].filter(g => g[1].length) };
  }
  const cardsOf = deck => deck.groups.flatMap(g => g[1]);

  /* ---------- the numbers from last time ----------
     Kept per deck, for a deck that was never saved only until the page is closed. When the deck was changed since, what one
     owns stays the same: 3 of 4 missing means one is there, so with only 3 in the deck now 2 are missing. */
  const kept = new Map(), keyOf = deck => `cm-export:${deck.id || `new ${(cardsOf(deck)[0] || {}).code}`}`;
  function remember(deck, want) {
    const v = JSON.stringify({ deck: Object.fromEntries(cardsOf(deck).map(c => [c.code, c.n])), want: Object.fromEntries(want) }); kept.set(keyOf(deck), v);
    if (deck.id) try { localStorage.setItem(keyOf(deck), v); } catch (e) { /* then only until the page is closed */ }
  }
  function lastTime(deck) {
    let old = null; try { old = JSON.parse((deck.id && localStorage.getItem(keyOf(deck))) || kept.get(keyOf(deck)) || 'null'); } catch (e) { /* the whole deck then */ }
    return new Map(cardsOf(deck).map(c => [c.code, old && old.deck && c.code in old.deck ? Math.max(0, (old.want[c.code] || 0) + c.n - old.deck[c.code]) : c.n]));
  }

  /* ---------- the window ---------- */
  const CSS = `
#cm-export{--l:var(--line,#aac8f029);--s:var(--surface,#0c1a2d);--t:var(--text,#f3f6fa);--m:var(--text-muted,#c5cdd8);--a:var(--accent,#5ccbf2);--b:var(--bg,#050b16);
  position:fixed;inset:0;z-index:50;display:grid;grid-template-rows:minmax(0,1fr);place-items:center;padding:8px;padding-top:max(8px,var(--nav-safe,0px));background:rgb(0 0 0/.5);color:var(--t);font-size:14px;line-height:20px;text-align:left}
#cm-export .x-box{display:flex;flex-direction:column;width:100%;max-width:900px;max-height:100%;overflow:hidden;border:1px solid var(--l);border-radius:16px;background:var(--s);outline:none}
#cm-export header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:12px 16px;border-bottom:1px solid var(--l)}
#cm-export header>div{min-width:0}
#cm-export h2{display:flex;align-items:center;gap:8px;margin:0;font-size:20px;line-height:28px;font-weight:800}
#cm-export h2 svg{color:var(--a)}
#cm-export header p{margin:2px 0 0;color:var(--m);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#cm-export .x-close{flex:none;padding:0;color:var(--m);cursor:pointer}
#cm-export .x-close:hover{color:var(--t)}
#cm-export .x-body{display:grid;flex:1 1 0%;min-height:0;align-content:start;gap:20px;padding:16px;overflow-y:auto;overscroll-behavior:contain}
#cm-export section{display:flex;flex-direction:column;gap:12px;min-width:0}
#cm-export .x-tools{display:flex;flex-wrap:wrap;gap:8px}
#cm-export .btn-secondary{height:36px;padding:0 10px;font-size:13px;line-height:1.15;white-space:nowrap;cursor:pointer}
#cm-export .x-list{max-height:42dvh;overflow-y:auto;overscroll-behavior:contain;padding-right:4px}
#cm-export .x-group+.x-group{margin-top:12px}
#cm-export input[type=checkbox]{flex:none;width:16px;height:16px;margin:0;accent-color:var(--a);cursor:inherit}
#cm-export .x-all{display:flex;align-items:center;gap:10px;padding-bottom:8px;border-bottom:1px solid var(--l);font-size:16px;line-height:24px;cursor:pointer;user-select:none}
#cm-export .x-all b{font-weight:600}
#cm-export .x-all span{font-size:14px;line-height:20px;color:var(--m)}
#cm-export ul{list-style:none;margin:0;padding:0}
#cm-export li{display:flex;align-items:center;gap:12px;padding:6px 0;border-bottom:1px solid var(--l)}
#cm-export li label{display:flex;flex:1 1 0%;align-items:center;gap:10px;min-width:0;cursor:pointer;user-select:none}
#cm-export li img{flex:none;width:32px;height:44px;margin-right:2px;border-radius:3px;object-fit:cover}
#cm-export li label span{display:block;min-width:0}
#cm-export li b,#cm-export li small{display:block;font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#cm-export li small{font-size:12px;line-height:16px;color:var(--m)}
#cm-export li small i{font-style:normal;color:var(--a)}
#cm-export li label:hover b{color:var(--a)}
#cm-export li.x-none :is(img,span),#cm-export li.x-none output{opacity:.45}
#cm-export .x-steps{display:flex;flex:none;align-items:center;gap:4px}
#cm-export .x-steps button{display:grid;place-items:center;width:36px;height:36px;padding:0;border:1px solid var(--l);border-radius:8px;background:none;color:var(--a);font-size:18px;line-height:1;cursor:pointer;transition:border-color .15s}
#cm-export .x-steps button:hover:enabled{border-color:var(--a)}
#cm-export .x-steps button:disabled{opacity:.4;cursor:not-allowed}
#cm-export output{width:28px;text-align:center;font-variant-numeric:tabular-nums}
#cm-export .x-top{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:36px}
#cm-export .x-top label{color:var(--m)}
#cm-export .x-top .btn-secondary{min-width:116px}
#cm-export textarea{flex:1 1 auto;width:100%;min-height:200px;padding:14px 16px;resize:none;border:1px solid var(--l);border-radius:12px;background:var(--b);color:var(--t);font:14px/1.75 Consolas,ui-monospace,"SF Mono",Menlo,monospace;overscroll-behavior:contain}
#cm-export textarea::placeholder{color:var(--m)}
#cm-export footer{padding:12px 16px;border-top:1px solid var(--l)}
#cm-export footer p{margin:0;font-size:13px;line-height:1.375;color:var(--m)}
#cm-export .x-go{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;margin-top:8px;color:var(--m)}
#cm-export .btn-action{flex-grow:1;height:48px;padding:0 16px;font-size:15px;line-height:1.15;white-space:nowrap;cursor:pointer}
#cm-export .btn-action span{text-align:left}
#cm-export .btn-action small{display:block;margin-top:2px;font:500 11.5px/1.2 var(--font-sans,sans-serif);font-stretch:100%;opacity:.75}
#cm-export :is(button,textarea,input):focus-visible{outline:2px solid var(--a);outline-offset:2px}
@media (min-width:640px){#cm-export{padding:16px;padding-top:max(16px,var(--nav-safe,0px))}#cm-export :is(header,footer){padding:12px 20px}#cm-export .x-body{padding:16px 20px}#cm-export .x-go{justify-content:flex-end}#cm-export .btn-action{flex-grow:0;padding:0 20px}}
@media (min-width:768px){#cm-export .x-box{height:100%;max-height:860px}#cm-export .x-body{grid-template-columns:1fr 1fr;align-content:stretch;overflow:hidden}#cm-export section{min-height:0}#cm-export .x-list{flex:1 1 0%;max-height:none;min-height:0}}`;
  const row = c => `<li data-code="${c.code}"><label><input type="checkbox"><img alt="" loading="lazy" draggable="false" src="${esc(c.src)}"><span><b>${esc(c.name)}</b><small>${c.code}<i></i></small></span></label>
    <div class="x-steps"><button type="button" data-step="-1" aria-label="One ${esc(c.name)} less">−</button><output></output><button type="button" data-step="1" aria-label="One ${esc(c.name)} more">+</button></div></li>`;
  const page = deck => `<div class="x-box" role="dialog" aria-modal="true" aria-labelledby="cm-export-title" tabindex="-1">
    <header><div><h2 id="cm-export-title" class="font-display">${icon(LIST)} Export for Cardmarket</h2><p>${esc(deck.title || 'Untitled deck')}</p></div><button type="button" class="x-close" data-do="close" aria-label="Close">${icon(CROSS, 18, 2)}</button></header>
    <div class="x-body"><section><div class="x-tools"><button type="button" class="btn-secondary" data-do="one">1 of each</button><button type="button" class="btn-secondary" data-do="deck">Reset to deck</button><button type="button" class="btn-secondary" data-do="none">Clear</button></div>
      <div class="x-list">${deck.groups.map(([name, list], i) => `<div class="x-group"><label class="x-all"><input type="checkbox" data-group="${i}"><b>${name}</b><span></span></label><ul>${list.map(row).join('')}</ul></div>`).join('')}</div></section>
      <section><div class="x-top"><label class="brand-label" for="cm-export-text">Deck list for Cardmarket</label><button type="button" class="btn-secondary" data-do="copy">Copy the list</button></div><textarea id="cm-export-text" readonly spellcheck="false" placeholder="Choose at least one card."></textarea></section></div>
    <footer><p></p><div class="x-go"><span></span><button type="button" class="btn-action" data-do="open">${icon(OUT)}<span>Open as new want list<small>on Cardmarket, nothing is saved yet</small></span></button></div></footer></div>`;
  const ABOUT = 'Set how many you are missing, a click on a card takes it off the list. The text fits into "Deck list, if you have one" on Cardmarket.';
  const AGAIN = 'These are your numbers from last time. "Reset to deck" starts over.', THERE = 'Opened in a new tab. Look it over there, then press "Create it on Cardmarket".';
  const LOST = 'The deck could not be read, OPlayTCG must have changed its page. The list from its own "Import / Export" works for a new want list too.';

  let shown = null; // { close }
  function open(button) {
    if (shown) return;
    const deck = readDeck(button), all = cardsOf(deck), want = lastTime(deck), root = document.createElement('div');
    root.id = 'cm-export'; root.innerHTML = page(deck); document.body.append(root);
    const text = $('textarea', root), say = t => { $('footer p', root).textContent = t; };
    function draw() {
      for (const c of all) {
        const li = $(`[data-code="${c.code}"]`, root), n = want.get(c.code);
        li.classList.toggle('x-none', !n); $('input', li).checked = n > 0; $('output', li).textContent = n; $('button', li).disabled = !n; $('i', li).textContent = n === c.n ? '' : `, ${c.n} in the deck`;
      }
      deck.groups.forEach(([, list], i) => {
        const n = list.map(c => want.get(c.code)), box = $(`[data-group="${i}"]`, root);
        box.checked = n.some(x => x); box.indeterminate = box.checked && !n.every(x => x); $('span', box.parentElement).textContent = `${sum(n)} / ${sum(list.map(c => c.n))}`;
      });
      const on = all.filter(c => want.get(c.code)); text.value = on.map(c => `${want.get(c.code)} ${c.name} ${c.code}`).join('\n');
      $('.x-go span', root).textContent = `${plural(sum([...want.values()]), 'card')} · ${on.length} different`; $$('[data-do="copy"],[data-do="open"]', root).forEach(b => { b.disabled = !on.length; });
    }
    const set = (list, f) => { list.forEach(c => want.set(c.code, f(c))); remember(deck, want); say(ABOUT); draw(); };
    const acts = {
      one: () => set(all, () => 1), deck: () => set(all, c => c.n), none: () => set(all, () => 0), close,
      async copy(b) {
        let done = false; try { await navigator.clipboard.writeText(text.value); done = true; } catch (e) { text.focus(); text.select(); done = document.execCommand('copy'); }
        b.textContent = done ? 'Copied' : 'Press Ctrl+C'; setTimeout(() => { b.textContent = 'Copy the list'; }, 1800);
      },
      open() { window.open(`${WANTS}#new-list=${encodeURIComponent(JSON.stringify({ name: deck.title, text: text.value }))}`, '_blank', 'noopener'); say(THERE); },
    };
    function close() { document.removeEventListener('keydown', keys, true); root.remove(); shown = null; if (button.isConnected) button.focus({ preventScroll: true }); }
    function keys(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      if (e.key !== 'Tab') return;
      const l = $$('button:enabled,input,textarea', root), i = l.indexOf(document.activeElement); // the focus stays in the window
      if (e.shiftKey ? i < 1 : i === l.length - 1) { e.preventDefault(); l[e.shiftKey ? l.length - 1 : 0].focus(); }
    }
    root.addEventListener('mousedown', e => { if (e.target === root) close(); });
    root.addEventListener('click', e => {
      const b = e.target.closest('button'), li = b && b.closest('li');
      if (li) set(all.filter(c => c.code === li.dataset.code), c => Math.max(0, want.get(c.code) + +b.dataset.step)); else if (b) acts[b.dataset.do](b);
    });
    root.addEventListener('change', e => { const li = e.target.closest('li'), i = e.target.dataset.group; if (li || i) set(li ? all.filter(c => c.code === li.dataset.code) : deck.groups[i][1], c => (e.target.checked ? c.n : 0)); });
    for (const kind of ['focus', 'click']) text.addEventListener(kind, () => { if (text.selectionStart === text.selectionEnd) text.select(); }); // ready for Ctrl+C
    document.addEventListener('keydown', keys, true);
    draw(); say(!all.length ? LOST : all.some(c => want.get(c.code) !== c.n) ? AGAIN : ABOUT);
    shown = { close }; $('.x-box', root).focus({ preventScroll: true });
  }

  /* ---------- the button ---------- */
  const style = document.createElement('style'); style.textContent = CSS; document.head.append(style);
  const awake = el => performance.now() > 8000 || Object.keys(el).some(k => k.startsWith('__react')); // a button that is there before the site is ready would confuse it
  let soon = 0; const look = (ms = 100) => { if (!soon) soon = setTimeout(() => { soon = 0; place(); }, ms); };
  function place() {
    const all = $$(`button > svg > path[d^="${PRINTER}"]`).map(p => p.closest('button'));
    for (const proxies of all) {
      if (!awake(proxies)) { look(250); continue; }
      let mine = $(':scope > [data-cm-export]', proxies.parentElement);
      if (!mine) {
        mine = document.createElement('button'); mine.type = 'button'; mine.dataset.cmExport = ''; mine.title = 'Choose which cards you are missing, for a want list on Cardmarket';
        mine.innerHTML = `${icon(LIST)} Export for CM`; mine.addEventListener('click', () => open(mine));
      }
      if (proxies.nextElementSibling !== mine) proxies.after(mine);
      if (mine.className !== proxies.className) mine.className = proxies.className;
      if (mine.disabled !== proxies.disabled) mine.disabled = proxies.disabled;
    }
    if (shown && !all.length) shown.close(); // another page of the site
  }
  // the site changes pages without loading them, and draws its bar anew now and then
  new MutationObserver(() => look()).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  place();
})();
