/* Quick search under Cardmarket's own search box: type, and see the cards with all their versions, pictures and usual
   prices at once. Nothing is loaded from Cardmarket while typing (their search page also likes to ask for a human
   check). Enter still starts Cardmarket's own search. */
const FIND = (() => {
  const { $, $$, S, esc, eur, plural } = CM;
  let box = null, input = null, at = -1, quiet = false;
  const on = () => S.find && CM.game() === 'OnePiece' && CM.loggedIn();
  const cardUrl = c => `${CM.site()}/Cards/${CAT.slug(c.code ? `${c.name} ${c.code}` : c.name)}`;
  function hide() { if (box) box.hidden = true; document.documentElement.classList.remove('cm-finding'); at = -1; }
  function place() { const r = input.getBoundingClientRect(), w = Math.min(Math.max(r.width, 860), innerWidth - 24); box.style.top = `${r.bottom + 4}px`; box.style.width = `${w}px`; box.style.left = `${Math.max(12, Math.min(r.left, innerWidth - w - 12))}px`; }
  function draw() {
    const q = input.value.trim();
    if (!on() || q.length < 2) { hide(); return; }
    if (!box) {
      box = document.createElement('div'); box.id = 'cm-find'; box.className = 'cm-ui'; document.body.append(box);
      box.addEventListener('mousedown', e => { if (!e.target.closest('a')) e.preventDefault(); }); // the search box keeps the focus
    }
    place(); box.hidden = false; document.documentElement.classList.add('cm-finding');
    if (!CAT.loaded) { box.innerHTML = '<p class="cm-dim cm-wait">Loading all cards and prices, only this once…</p>'; CAT.ready().then(draw, e => { box.innerHTML = `<p class="cm-wait">${esc(e.message)}</p>`; }); return; }
    const all = CAT.search(q, c => CAT.versions(c).length), list = all.slice(0, 7);
    at = -1;
    box.innerHTML = list.map(c => {
      const v = CAT.versions(c), low = CAT.cheapest(c), base = CAT.price(low), face = CAT.face(c), text = [c.colours && [...c.colours].map(x => CAT.COLOURS[x][0]).join('/'), CAT.KINDS[c.kind], c.cost !== null && c.kind !== 'L' ? `cost ${c.cost}` : '', c.power ? c.power : ''].filter(Boolean).join(', ');
      return `<div class="cm-fr"><a class="cm-fn" href="${esc(cardUrl(c))}" data-peek="${face.id}" title="All offers of every version"><img class="cm-pic" src="${CAT.picture(face)}" alt=""><span><b>${esc(c.name)}</b> <i>${c.code}</i><small>${text}</small></span></a>
        <div class="cm-fv">${v.slice(0, 7).map(p => { const l = CAT.label(p), cost = CAT.price(p), more = cost - base, close = p !== low && !p.plain && cost && base && more <= S.near; return `<a href="${esc(CAT.link(p))}" data-peek="${p.id}" class="${close ? 'near' : ''}" style="--cm-v:${l.colour}" title="${esc(l.setName)}"><b>${esc(l.kind)}</b><small>${esc(l.set)}</small><strong>${cost ? eur(cost) : '-'}</strong></a>`; }).join('')}${v.length > 7 ? `<a class="more" href="${esc(cardUrl(c))}">${v.length - 7} more</a>` : ''}</div></div>`;
    }).join('') + (list.length ? `<p class="cm-ff">${all.length > list.length ? `${plural(all.length, 'card')} fit, keep typing to narrow it down. ` : ''}Colored names are versions, prices are what they usually go for. Enter: Cardmarket's own search. <a href="#special-settings">Settings</a></p>` : `<p class="cm-dim cm-wait">No card fits "${esc(q)}". Press Enter for Cardmarket's own search.</p>`);
  }
  CM.ready(() => {
    input = $('#ProductSearchInput') || $('header input[name="searchString"]');
    if (!input) return;
    let t = 0;
    // while the quick search is on, Cardmarket's own suggestions are not asked for, so nothing is loaded per key
    for (const type of ['keyup', 'input']) document.addEventListener(type, e => { if (e.target === input && on()) { e.stopPropagation(); if (type === 'input') { clearTimeout(t); t = setTimeout(draw, 40); } } }, true);
    input.addEventListener('focus', () => { if (on() && !quiet) { CAT.details().catch(() => {}); if (input.value.trim().length > 1) draw(); } });
    document.addEventListener('keydown', e => {
      if (!box || box.hidden) return;
      if (e.key === 'Escape') { hide(); quiet = true; input.focus(); quiet = false; return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (e.target !== input && !box.contains(e.target)) return;
      e.preventDefault(); const l = $$('.cm-fn', box); at = Math.max(-1, Math.min(l.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))); (at < 0 ? input : l[at]).focus();
    });
    document.addEventListener('keydown', e => { // "/" jumps into the search box, from anywhere (a want list has its own)
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || !on() || $('#cm-list') || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.isContentEditable) return;
      e.preventDefault(); input.focus(); input.select();
    });
    document.addEventListener('pointerdown', e => { if (box && !box.hidden && !box.contains(e.target) && e.target !== input) hide(); });
    addEventListener('resize', () => { if (box && !box.hidden) place(); });
    addEventListener('hashchange', hide);
  });
  CM.on(['find'], () => { if (!S.find) hide(); });
  CM.on(['hide', 'asiaSets', 'near'], () => { if (box && !box.hidden) draw(); });
  CAT.onRenew(() => { if (box && !box.hidden) draw(); });
  return { cardUrl };
})();
