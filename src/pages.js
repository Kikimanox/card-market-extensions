/* Own pages inside Cardmarket's frame (optimizer, want lists, special settings), the buttons in the header, and the
   quick language menu on its right side. */
const PAGES = (() => {
  const { $, $$, S, esc, plural, words } = CM;

  /* ---------- router: a page is shown instead of the content of <main>, which stays as it is underneath ---------- */
  const routes = []; let now = null;
  // route: { name, when(): is it this page?, title, mount(box), unmount() }
  function add(route) { routes.push(route); }
  function go() {
    const main = $('main'), next = main ? routes.find(r => r.when()) || null : null;
    if (next === now) return;
    if (now) { if (now.unmount) now.unmount(); $('.cm-root', main)?.remove(); main.classList.remove('cm-taken'); if (now.was) document.title = now.was; }
    document.documentElement.classList.toggle('cm-own', !!next); if (now && !next) setTimeout(() => dispatchEvent(new Event('resize')), 0); // banners and carousels measure themselves again
    now = next;
    if (!now) return;
    const box = document.createElement('div'); box.className = 'cm-root'; box.id = now.id || 'cm-page';
    now.was = document.title; main.classList.add('cm-taken'); main.prepend(box);
    document.title = `${now.title} | Cardmarket`;
    now.mount(box);
    scrollTo(0, 0);
  }

  /* ---------- buttons in the header ---------- */
  const ICONS = {
    lists: '<path d="M7 9.500h14v18H7z"/><path d="M11 9.500v-4h14v18h-4"/><path d="M10.500 15h7M10.500 19h7M10.500 23h4"/>',
    settings: '<path d="M4 9h10M20 9h8M4 16h4M14 16h14M4 23h13M23 23h5"/><circle cx="17" cy="9" r="2.800"/><circle cx="11" cy="16" r="2.800"/><circle cx="20" cy="23" r="2.800"/>',
  };
  function button(id, icon, top, below, href, title, click) {
    const cart = $('header a[href*="ShoppingCart"]'), li = document.createElement('li');
    if (!cart || document.getElementById(id)) return;
    li.id = id; li.className = cart.parentElement.className;
    li.innerHTML = `<a class="${esc(cart.className)}" href="${esc(href)}" title="${esc(title)}"><svg viewBox="0 0 32 32" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${ICONS[icon]}</svg><div class="line-height115 ms-md-2"><span class="d-none d-xl-block">${top}</span><span class="text-nowrap d-none d-sm-block small text-muted">${below}</span></div></a>`;
    li.addEventListener('click', e => { if (click && !e.ctrlKey && !e.metaKey && e.button === 0) { e.preventDefault(); click(); } });
    [cart.parentElement, $('#cmo-nav'), $('#cm-nav-lists')].filter(Boolean).pop().after(li);
  }

  /* ---------- not logged in: all of it is locked, this is the only thing one sees ---------- */
  function locked() {
    const at = $('#HamburgerMenu') || $('header nav.navbar'); if (!at || $('#cm-lock')) return;
    const el = document.createElement('button'); el.id = 'cm-lock'; el.type = 'button'; el.title = 'Cardmarket Optimizer v2 is locked until you log in to Cardmarket. Nothing on this page was changed.';
    el.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M5 11h14v9H5z"/><path d="M8 11V8a4 4 0 0 1 8 0v3M12 14.500v2"/></svg><b>Log in to use Optimizer v2</b>';
    el.addEventListener('click', () => { // to Cardmarket's own login, whichever this page has
      const seen = e => e.getClientRects().length > 0, pass = $$('input[type="password"]').find(seen), name = pass && pass.form && [...pass.form.elements].find(e => /^(text|email)$/.test(e.type) && seen(e)), link = $$('a[href*="/Login"]').find(seen);
      if (pass) (name || pass).focus(); else if (link) link.click(); else scrollTo(0, 0);
    });
    at.prepend(el);
  }

  /* ---------- quick language menu ---------- */
  const EYE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 12s3.500-6 9-6 9 6 9 6-3.500 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.600"/><path class="cut" d="M4 20 20 4"/></svg>';
  let more = false;
  const toggle = (attr, on, text) => `<button type="button" class="cm-switch" role="switch" aria-checked="${on}" ${attr}><i></i><span>${text}</span></button>`;
  function quick() {
    const at = $('#HamburgerMenu') || $('header nav.navbar');
    if (!at) return;
    let el = $('#cm-quick');
    if (!el) {
      el = document.createElement('div'); el.id = 'cm-quick';
      el.innerHTML = '<button type="button" class="cm-qbtn" aria-expanded="false" aria-haspopup="true"></button><div class="cm-qmenu" hidden></div>';
      at.prepend(el);
      el.firstElementChild.addEventListener('click', () => open(el.lastElementChild.hidden));
      el.lastElementChild.addEventListener('click', e => {
        const s = e.target.closest('[data-lang]');
        if (s) { const sw = CM.SWITCHES[+s.dataset.lang]; CM.flip(sw[0], !CM.isOff(sw)); }
        else if (e.target.closest('[data-more]')) { more = !more; quick(); }
        else if (e.target.closest('[data-all]')) { e.preventDefault(); open(false); location.hash = '#special-settings'; }
      });
      document.addEventListener('click', e => { if (!e.composedPath().includes(el)) open(false); }); // a clicked switch is drawn anew and no longer inside
      document.addEventListener('keydown', e => { if (e.key === 'Escape' && !el.lastElementChild.hidden) { open(false); el.firstElementChild.focus(); } });
    }
    const off = CM.SWITCHES.filter(CM.isOff), btn = el.firstElementChild;
    CM.put(btn, `${EYE}${off.length ? off.slice(0, 5).map(s => CM.flag(s[0][0], 'off')).join('') : ''}<b>${off.length ? `${off.length > 5 ? `+${off.length - 5} ` : ''}hidden` : 'All languages'}</b>`);
    btn.classList.toggle('none', !off.length); btn.title = off.length ? `${words(off.map(s => s[1]))} cards are hidden everywhere. Click to change.` : 'Cards in every language are shown. Click to change.';
    const row = (s, i) => `<li>${CM.flag(s[0][0])}<b>${s[1]}</b>${toggle(`data-lang="${i}" aria-label="Show ${s[1]} cards"`, !CM.isOff(s), CM.isOff(s) ? 'hidden' : 'shown')}</li>`;
    CM.put(el.lastElementChild, `<h3>Card languages</h3><p>Hidden ones never show up, on any Cardmarket page. It stays like this until you change it.</p>
      <ul>${CM.SWITCHES.slice(0, CM.MAIN).map(row).join('')}</ul>
      <button type="button" class="cm-link" data-more aria-expanded="${more}">${more ? 'Fewer languages' : 'Languages of other games'}</button>${more ? `<ul>${CM.SWITCHES.slice(CM.MAIN).map((s, i) => row(s, i + CM.MAIN)).join('')}</ul>` : ''}
      <a href="#special-settings" class="cm-all" data-all>All special settings</a>`);
  }
  function open(on) { const el = $('#cm-quick'); if (!el) return; el.lastElementChild.hidden = !on; el.firstElementChild.setAttribute('aria-expanded', String(!!on)); }

  /* ---------- special settings ---------- */
  const COND = ['', 'Mint', 'Near Mint', 'Excellent', 'Good', 'Light Played', 'Played', 'Poor'];
  const sw = (key, title, text) => `<div class="cm-set"><div><b id="cm-l-${key}">${title}</b><p>${text}</p></div>${toggle(`data-key="${key}" aria-labelledby="cm-l-${key}"`, !!S[key], S[key] ? 'on' : 'off')}</div>`;
  const pick = (key, title, text, list) => `<div class="cm-set"><div><label for="cm-s-${key}"><b>${title}</b></label><p>${text}</p></div><select id="cm-s-${key}" data-key="${key}">${list.map(([v, n]) => `<option value="${esc(v)}" ${String(S[key]) === String(v) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>`;
  const SECTIONS = {
    languages: ['Card languages', () => `<p class="cm-lead">What is off never shows up: not in offer lists, not in the optimizer, not when you add cards to a want list. In your cart such cards get a warning.</p>
      <div class="cm-langs">${CM.SWITCHES.map((s, i) => `<div>${CM.flag(s[0][0])}<b>${s[1]}</b>${toggle(`data-lang="${i}" aria-label="Show ${s[1]} cards"`, !CM.isOff(s), CM.isOff(s) ? 'hidden' : 'shown')}</div>`).join('')}</div>
      ${sw('asiaSets', 'Leave out whole Asian sets', 'While Japanese is off, sets like "OP14-JP" and "(Asia Region Legal)" also vanish from search results, set pages and version lists.')}
      ${sw('askMine', 'Ask Cardmarket for my languages', 'Opens card pages with your languages already chosen, so all 50 offers of the first page are useful. Without it the others are only hidden and a list can look short.')}`],
    post: ['Offers and post', () => `${sw('ship', 'Show post under every price', 'Like Cardmarket does on boosters. The bar above the offers sets for how many cards, to which countries, and what the list is sorted by. "Vanilla" there shows the list just like Cardmarket does.')}
      ${sw('best', 'Mark the best buy in gold', 'Works out the cheapest way to get as many copies as the bar says, post included, from one seller or several. Those offers come first in the list.')}
      ${sw('auto', 'Find the cheapest by itself', 'A list only shows the 50 cheapest cards, but a dearer card with cheaper post can win. "Find the cheapest" in the gold box asks every country that could still beat the best buy. With this on it does so on every card page you look at. Costs 1 or 2 more Cardmarket pages per card, sometimes up to 5.')}
      ${pick('noPost', 'Sellers who do not ship to you', 'Cardmarket marks them with a grey cart. With a second country in the bar they always stay, because they might ship there.', [['show', 'Show them like all others'], ['dim', 'Show them faded'], ['hide', 'Hide them']])}
      ${pick('minSales', 'Sellers without much history', 'Hides offers of sellers with fewer sales than this. New sellers are not bad, only harder to judge.', [[0, 'Show all sellers'], ...[5, 10, 25, 50, 100, 500].map(n => [n, `At least ${n} sales`])])}
      ${pick('minCond', 'Worst condition to show', 'Offers below it are hidden in every list. Your want lists and the optimizer keep their own condition.', COND.map((n, i) => [i, i === 7 ? 'Show every condition' : n]).slice(1).reverse())}`],
    versions: ['Versions of a card', () => `${sw('versions', 'Show which version an offer really is', 'Cardmarket\'s "all offers" page mixes every version of a card under one picture. This puts the right picture, name and colour on each offer.')}
      ${sw('strip', 'All versions on top of a card page', 'With the price each one usually goes for. English ones first.')}
      ${pick('near', 'Point out alt arts that cost at most', 'more than the plain card. They get a mark in the version list, in the search and in your want lists.', [[0.2, '0,20 €'], [0.5, '0,50 €'], [1, '1 €'], [2, '2 €'], [5, '5 €'], [10, '10 €']])}`],
    search: ['Search', () => `${sw('find', 'Quick card search', 'Type in Cardmarket\'s search box and see cards, all their versions and prices at once, without loading a page. Press / to jump into the box, and Enter for Cardmarket\'s own search.')}`],
    lists: ['Want lists', () => `${sw('lists', 'Want lists in the new look', 'Your lists as decks, with card search on the left and the list on the right. Off: Cardmarket\'s own pages.')}
      ${pick('wantCond', 'New cards need at least this condition', 'For every card you add to a list. You can change it per card.', COND.map((n, i) => [i, n]).slice(1).reverse())}
      ${sw('shop', 'What does this seller have for me?', 'On every seller\'s page one button checks all your want lists at once and shows every card you want, how many are missing, and the total with post. Instead of Cardmarket\'s filter that takes one list at a time.')}
      ${sw('shopAuto', 'Check every seller by itself', 'As soon as you open a seller\'s page. Opens one more Cardmarket page per want list, so about 10 seconds.')}
      <div class="cm-set"><div><b>Language of new cards</b><p>Normally English only. A card that only exists in Asian sets gets those languages.</p></div><span class="cm-fix">${CM.flag(1)} English</span></div>
      ${sw('wide', 'Use the whole screen', 'The want list editor and the optimizer get wider on big screens.')}`],
    data: ['Prices and data', () => `<p class="cm-lead">Card pictures, versions and usual prices come from files Cardmarket publishes every night, card details from the official card list. Nothing about you is sent anywhere.</p>
      <div class="cm-set"><div><b>Card catalog</b><p>${CAT.loaded ? `${CAT.cards.length.toLocaleString('de-DE')} cards, prices read ${new Date(CAT.at).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}.` : 'Loads the first time it is needed.'} Renewed by itself once a day.</p></div><button type="button" class="cm-btn" data-renew>Renew now</button></div>
      <div class="cm-set"><div><b>Start over</b><p>All special settings back to how they came. Your want lists and the optimizer keep everything.</p></div><button type="button" class="cm-btn" data-reset>Reset the settings</button></div>`],
  };
  let section = 'languages', asked = false;
  function settings(box) {
    if (!box) return;
    if (!box.firstChild) box.innerHTML = '<div class="cm-top"><div><h1>Special settings</h1><p>Every change counts at once, in all open Cardmarket tabs, and stays until you change it.</p></div><button type="button" class="cm-btn" data-close>Close</button></div><div class="cm-two"><nav aria-label="Special settings"></nav><section></section></div>';
    CM.put($('nav', box), Object.entries(SECTIONS).map(([k, [n]]) => `<button type="button" data-sec="${k}" aria-current="${k === section}">${n}</button>`).join(''));
    CM.put($('section', box), `<h2>${SECTIONS[section][0]}</h2>${SECTIONS[section][1]()}`);
  }
  const page = () => $('#cm-settings');
  // Close: back to what was open before the settings (the optimizer, a list, any Cardmarket page)
  let from = '';
  addEventListener('hashchange', e => { const old = e.oldURL ? new URL(e.oldURL).hash : ''; if (location.hash === '#special-settings' && old !== '#special-settings') from = old; });
  function back() { history.replaceState(history.state, '', location.pathname + location.search + from); dispatchEvent(new HashChangeEvent('hashchange')); }
  add({
    name: 'settings', id: 'cm-settings', title: 'Special settings', when: () => location.hash === '#special-settings',
    mount(box) {
      settings(box);
      box.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.sec) { section = b.dataset.sec; asked = false; settings(box); }
        else if (b.dataset.lang !== undefined) { const s = CM.SWITCHES[+b.dataset.lang]; CM.flip(s[0], !CM.isOff(s)); }
        else if (b.dataset.key) CM.set({ [b.dataset.key]: !S[b.dataset.key] });
        else if (b.dataset.close !== undefined) back();
        else if (b.dataset.renew !== undefined) { b.disabled = true; b.textContent = 'Loading…'; CAT.renew().then(() => settings(box), err => { b.disabled = false; b.textContent = 'Try again'; b.title = err.message; }); }
        else if (b.dataset.reset !== undefined) { if (!asked) { asked = true; b.textContent = 'Really reset? Click again'; setTimeout(() => { asked = false; if (b.isConnected) b.textContent = 'Reset the settings'; }, 5000); } else { asked = false; CM.set(Object.assign({}, CM.DEFAULTS)); } }
      });
      box.addEventListener('change', e => { const k = e.target.dataset.key; if (k) CM.set({ [k]: isNaN(+e.target.value) ? e.target.value : +e.target.value }); });
      CAT.ready().then(() => settings(page()), () => {});
    },
  });
  CM.on('*', () => { quick(); if (page()) settings(page()); wide(); });
  const wide = () => document.documentElement.classList.toggle('cm-wide', !!S.wide);

  /* The two small scripts from before 4.0.0 do the same as this one now. Their marks are hidden by cm.css; French cards
     would stay hidden by the old one even when French is switched on. */
  function oldOnes() {
    const styles = $$('style').filter(s => s.textContent.includes('.cnf-note{') && !s.textContent.includes('--cm-text')), ship = $('.cms-bar,.cms-ship');
    if (!CM.hidden(2)) styles.forEach(s => s.remove());
    if ((!styles.length && !ship) || $('#cm-old') || CM.load('cm:oldSeen', 0) > Date.now() - CM.DAY) return;
    const names = [ship && '"Cardmarket: shipping on singles"', styles.length && '"Cardmarket: no French cards"'].filter(Boolean), el = document.createElement('div'); el.id = 'cm-old';
    el.innerHTML = `<p><b>One script does it all now.</b> Please delete ${words(names)} in Tampermonkey (click its icon, Dashboard, bin on the right). Everything they did is in here.</p><button type="button">OK</button>`;
    el.lastElementChild.addEventListener('click', () => { CM.save('cm:oldSeen', Date.now()); el.remove(); });
    document.body.append(el);
  }

  CM.ready(() => {
    wide();
    const list = `${location.origin}/${location.pathname.split('/')[1] || 'en'}/OnePiece/Wants`;
    if (CM.game() === 'OnePiece') button('cm-nav-lists', 'lists', 'Want', 'lists', list, 'Your want lists');
    button('cm-nav-settings', 'settings', 'Special', 'settings', '#special-settings', 'Languages, post, versions and more', () => { location.hash = '#special-settings'; });
    quick(); setTimeout(oldOnes, 2500);
    addEventListener('hashchange', go);
    setTimeout(go, 0); // after all pages have signed up
  });
  CM.there(() => { if (!CM.member) locked(); });
  return { add, go, toggle, get current() { return now ? now.name : ''; } };
})();
