# How it works

One userscript, put together from `src/` by `build.py`. Every file is one part that only uses the parts loaded before it.

| File | Part |
|---|---|
| `core.js` | post steps, the shopping model and its exact solution (pure logic) |
| `base.js` | settings, storage, languages, small tools |
| `catalog.js` | all versions of all cards with their prices, card details, search |
| `post.js` | Cardmarket's public post prices |
| `collect.js` | reading Cardmarket pages at a calm pace, changing want lists, filling the cart |
| `search.js` | which page the optimizer reads next (pure logic) |
| `best.js` | the best buy of one card (pure logic) |
| `offers.js` | everything on Cardmarket's own offer lists, search results and the cart |
| `pages.js` | own pages inside Cardmarket's frame, buttons in the bar, language menu, special settings |
| `find.js` | quick search |
| `editor.js` | want lists |
| `app.js` | the optimizer page |
| `cm.css`, `ui.css` | styles (`ui.css` is only for the optimizer page) |

## Post
A letter goes by weight: 20 g hold 4 cards, 50 g 17, 100 g 40. Untracked letters are only allowed up to 25 € of cards, some
sellers only send tracked. The prices come from the table in Cardmarket's help centre, one small request per pair of
countries, kept for a week. Not every country has every step, so the fifth card can cost 3 € more in one country and
nothing in another. That is what "up to 4" under a price is about.

## Versions
Cardmarket numbers the versions of a card within a set: the plain card is V.1, the others follow by product number. It does
not say what they are, so the names come from the prices: the plain card is the cheapest one in its own set, the rest are alt
arts, and an old card in a later booster is a special print (SP). Which version an offer is comes from the picture behind the
camera icon of its row. Sets, versions and usual prices are read from the files Cardmarket publishes every night.

## The best buy of one card (`best.js`)
For every seller the cost of 1, 2... n copies is worked out: their cheapest copies plus the letter that fits. The best mix is
then found by going through the sellers one by one and keeping, for every number of copies and packages, the cheapest way so
far. That is exact, and takes a few milliseconds. Offers that are not on the page yet cost at least as much as the last one
loaded, so with the cheapest letter from anywhere one can tell whether something further down could still win.

## The optimizer (`search.js`, `core.js`)
A deck of 14 different cards has thousands of offers. Reading them all takes hundreds of pages, and nearly all of it is of
no use: dear cards are bought near the top of their list, cheap ones from sellers who already send a package.

1. One page per card with the 50 cheapest offers from countries with a cheap letter for many cards, for dearer cards a second
   one with the other countries.
2. The cheapest cart is worked out exactly (a mixed-integer model, solved by HiGHS in a worker). Then the shops in that cart
   are opened, each on one page with Cardmarket's own want list filter, because a cheap common rides along for free in a
   package that is paid for anyway.
3. Every next page goes where it can save most. The solver's marginal prices tell what each card is worth, so a shop is
   rated by what it probably has, and a list is read deeper only when an unseen seller could still help.
4. It ends when the last pages brought nothing. The best cart so far can be used at any time.

Replayed on two fully read decks, a normal search ended 0,2 to 0,3 % above the cheapest cart possible, after about 65 pages.

## Filling the cart
Cardmarket's own buttons are pressed, one seller after the other. Before each click the offers are checked again (sold, fewer
left, dearer). Afterwards the little number on the cart must have grown by the right amount. If it did not, the cart page
decides, so nothing goes in twice and nothing is called sold while it lies in the cart.

## Changing want lists
Only through Cardmarket's own forms, filled in and pressed in a hidden frame. Two things are worth knowing about them:

- The form for many wants opens with the language, condition and marks that were used last anywhere on the site. Empty fields
  change nothing, so every field is cleared before each use.
- *Add Deck List* does not understand names with brackets, and cards without a code. Those go through *Add Cards*, one by one.

Before anything is saved the list must look exactly like when it was opened. If it was changed in another tab, nothing is
sent, and the newer list can be loaded with one's own changes on top. After saving the list is read again and compared.

## Being a good guest
Pages are opened one after the other with a pause of about two seconds and a longer rest now and then, never more than 200 in
an hour. When Cardmarket asks for a human check or a login, everything stops, the page says so and what was found is kept.
Such a check is never clicked or worked around.

## Storage
Settings are in Tampermonkey's storage and reach every open tab at once. The card catalog, post prices, the last search and
drafts of want lists are in the browser's own database (`cm-special`), because Tampermonkey hands its storage to every page.
