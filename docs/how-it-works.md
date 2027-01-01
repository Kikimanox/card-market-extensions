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
| `shop.js` | on a seller's page: what they have from all want lists |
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
far. That is exact, and takes a few milliseconds.

**Is there something cheaper that is not on the page?** The list goes by card price, 50 at a time and 300 at most. A card for
0,40 € with 1 € post beats one for 0,10 € with 2,55 €, but it stands far down. Every offer that is not loaded yet costs at
least as much as the list has reached, plus the post from its country. That gives, for every country, the least a purchase
with an unseen offer from there could cost, be it from a new seller or as an extra card in the letter of a known one. When
that is not below the best buy for any country, the best buy is proven.

Otherwise these countries are asked, with Cardmarket's own filter for the seller's country: a few at a time, together at most
40 % of all offers, because an answer has the 50 cheapest. A country that could still win after that is asked again in a
smaller group, at last alone. For 26 cards whose whole market was read, 4 copies took 1.5 more pages on average and 5 at
most. The best buy was found every time, for 12 of the cards it was cheaper than the one from the first page, by 1,30 € on
average. The order of the list is off by a cent now and then, so the largest slip seen is taken off the limit.

The rows that come in are the ones of Cardmarket's page, prepared by Cardmarket's own functions like after "Show more
results", so their cart buttons work like all others.

## What sellers write (`noteOf` in `core.js`)
Next to an offer sellers can write what they like, and most of it is advertising. Three things change what one can buy, and
are recognised in several languages: "Playsets only" (four at once), "reserved" (not for sale), and a minimum order. The
phrases are tested in `test/test_best.js`. An offer that is only sold in fours counts as fours: for one card that can still
be the cheapest way, with three copies too many, and then the gold box says so. The optimizer never takes more than a deck
needs, so there a four has to fit.

## What a seller has for you (`shop.js`)
Cardmarket can filter a shop by one want list. That is asked for every list, one page each, and the answers are put together:
every offer once, with the lists that want it. How many copies are missing comes from the lists themselves, which are read
once and again when their numbers have changed. Copies that lie in the cart already are taken off. For every want the
cheapest fitting offers are chosen first. The results of a shop are kept for half an hour. From many countries the fifth card
makes the letter much dearer; when a smaller letter saves at least 1 €, the copies with the biggest advantage over the usual
price that fit into it are offered as a choice.

What goes into the cart is what is shown and ticked, nothing else: the picked list, the ticks and the numbers decide, and the
total, the letter and the button are worked out from exactly that. A want without a version means the plain card, so another
version is only ticked by itself when it costs at most as much more as the setting for alt arts allows. Ticks and numbers
are kept with the result. A change right before the page is left goes through the tab's own storage, because the database may
not finish in that moment.

## The optimizer (`search.js`, `core.js`)
A deck of 14 different cards has thousands of offers. Reading them all takes hundreds of pages, and nearly all of it is of
no use: dear cards are bought near the top of their list, cheap ones from sellers who already send a package.

1. One page per card with the 50 cheapest offers from countries with a cheap letter for many cards, for dearer cards a second
   one with the countries that are cheap for a few cards. Countries with very many offers are left out of the first page:
   they would hide the small ones, and a seller in a small country with half the deck saves more than ten cents per card.
2. The cheapest cart is worked out exactly (a mixed-integer model, solved by HiGHS in a worker). Then the shops in that cart
   are opened, each on one page with Cardmarket's own want list filter, because a cheap common rides along for free in a
   package that is paid for anyway.
3. Every next page goes where it can save most. The solver's marginal prices tell what each card is worth, so a shop is
   rated by what it probably has. A card is asked for again only in those countries where an unseen seller could still help,
   a tenth of all offers at most per page, so the answer reaches far up in price.
4. It ends when the last pages brought nothing. The best cart so far can be used at any time.

Replayed on two fully read decks and 26 random variations of them, a normal search ended 0,2 to 0,3 % above the cheapest cart
possible, after about 67 pages. After 30 pages it was 0,8 to 2,4 % above, before the countries were asked apart 3 to 6 %.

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

## From OPlayTCG to a want list
`oplaytcg-cardmarket-export.user.js` reads the deck from the piles in the deck builder: the number and name from their labels,
the card code from the picture's address. It opens `/en/OnePiece/Wants#new-list=` followed by the name and the lines as JSON.
The part behind the `#` is never sent to a server. The want list page fills its window for a new list from it, cuts odd signs
and very long texts, and creates nothing by itself. Any other page could open such an address too, so it stays that way. The
export window is laid out by the script's own styles and only takes colours, fonts and the big buttons from the site.

## Only for members
All parts start through one gate (`CM.ready` in `base.js`), and it only opens when somebody is logged in to Cardmarket. Logged out,
no page is changed and nothing is loaded; `pages.js` only puts a hint into the header.

## Being a good guest
Pages are opened one after the other with a pause of about two seconds and a longer rest now and then, never more than 200 in
an hour. When Cardmarket asks for a human check or a login, everything stops, the page says so and what was found is kept.
Such a check is never clicked or worked around.

## Storage
Settings are in Tampermonkey's storage and reach every open tab at once. The card catalog, post prices, the last search and
drafts of want lists are in the browser's own database (`cm-special`), because Tampermonkey hands its storage to every page. If
that database does not answer within three seconds, the files are loaded again and the script works without it.
