# Card market extensions

Two userscripts for buying **One Piece** singles on [Cardmarket](https://www.cardmarket.com/en/OnePiece):

- **Cardmarket Optimizer v2** shows what an offer really costs with post, which version of a card it really is, and finds the
  cheapest way to buy one card or a whole deck.
- **OPlayTCG: Export for Cardmarket** turns a deck from [OPlayTCG's deck builder](https://oplaytcg.com/en/deck-builder) into a
  want list, with only the cards you are missing.

## Disclaimer

- **Everything runs locally**, in your own browser and with your own login. There is no server and no tracking. Nothing about
  you is collected, and no prices or offers are published or passed on anywhere.
- **Cardmarket's rules.** Their [General Terms and Conditions](https://www.cardmarket.com/en/OnePiece/Policies/GeneralTermsAndConditions)
  (as of December 2026) do not mention userscripts or automation. They do let Cardmarket limit or close accounts whose use
  harms the marketplace. That is why the optimizer reads pages slowly and only so many an hour, stops at every human check, and
  never pays or checks out. What is fine is still Cardmarket's decision, and rules can change, so **use it at your own risk**.
- **Not official.** This is a private hobby project. It is not made by, connected with or approved by Cardmarket, OPlayTCG or
  Bandai. If something here is a problem, please [open an issue](https://github.com/Kikimanox/card-market-extensions/issues).

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser.
2. Open the script you want and press *Install*:
   - **[cardmarket-optimizer-v2.user.js](https://raw.githubusercontent.com/Kikimanox/card-market-extensions/main/cardmarket-optimizer-v2.user.js)**
   - **[oplaytcg-cardmarket-export.user.js](https://raw.githubusercontent.com/Kikimanox/card-market-extensions/main/oplaytcg-cardmarket-export.user.js)**
3. Reload Cardmarket or OPlayTCG.

**Updates** come by themselves: Tampermonkey looks here for a newer version from time to time. To get one right away, open the
link above again, or use *Check for userscript updates* in Tampermonkey's menu.

## Cardmarket Optimizer v2

### On every card page
- **The real version of each offer.** Cardmarket's "all offers" page mixes base cards, alt arts, promos and Asian prints under
  one picture. Here every offer carries the picture, name and colour of its real version, and all versions stand on top with
  the price they usually go for.
- **Post under every price**, for 1 to 8 copies and one or more countries. A small "up to 4" shows where the letter gets
  dearer, and the list can be sorted by the real total.
- **The best buy in gold.** Say how many copies you want, and the cheapest way to get them is worked out exactly, post
  included, from one seller or a mix of several. Those offers come first, with the number to take from each. It also shows
  what fewer packages would cost, and can press the cart buttons for you.
- **Find the cheapest.** Cardmarket shows 50 offers at a time and 300 at most, sorted by card price, so a card with cheaper
  post can hide far down. One click asks the countries that could still beat the best buy, usually one or two more pages,
  until nothing can beat it any more. It can do that by itself on every card. "+50 offers" and "Load all" are there too.
- **What sellers write is read.** "Playsets only" means four at once, reserved offers are never chosen, and a minimum order
  is pointed out before you buy.

### On a seller's page
- **What does this seller have for you?** One button checks all your want lists at once and shows every card you want, with
  its version, the price next to the usual price, how many you still need for which list, and the total with post. Every card
  has a checkbox: the cart gets exactly what is shown and ticked. Dear alt arts are shown but not ticked when your list takes
  any version. When fewer cards would travel for much less, it says so and picks the best bargains for that letter.
  Cardmarket's own filter takes one list at a time.

### Everywhere
- **Card languages on and off.** What is off is hidden in every list, never bought, and warned about in the cart. The switch
  is at the right end of the navigation bar. French, Japanese and Chinese are off at first.
- **Quick search** under Cardmarket's own search box: cards with all versions and prices while you type, without loading a
  page. Press `/` to jump into the box.
- **Special settings**: one page for all of it, next to the cart.

### Want lists
- **A deck builder for want lists**: card search with filters on the left, the list on the right, with cost curve, versions,
  languages, conditions, undo, import and export of deck lists. Nothing is sent before you press *Save on Cardmarket*.
- **Optimizer v2**: the cheapest cart for a whole want list, or for several together, post included. It reads the offers
  calmly, keeps improving the cart, and can put the packages in your Cardmarket cart. It never pays or checks out.

## OPlayTCG: Export for Cardmarket

Next to *Proxies* in the deck builder there is a new button, **Export for CM**. Its window works like the one for proxies: set
how many of each card you are missing, take off what you have with one click, and the list on the right follows.

- **Copy the list** and paste it wherever you make a want list, one card per line, like `4 Nami EB05-055`.
- **Open as new want list** opens Cardmarket in a new tab with name and list filled in. This needs *Cardmarket Optimizer v2*,
  4.5.0 or newer. Nothing is created before you press the button there.
- Your numbers are remembered for each deck. When the deck changes, what you own stays the same.

The deck is only read, never changed.

## Privacy

Everything runs in your browser. There is no server and no tracking, and the scripts never see your password. The export script
talks to nobody: a list handed over to Cardmarket stands behind the `#` of the address, and that part never leaves the browser.
Cardmarket Optimizer v2 talks to:

| Address | What for |
|---|---|
| `www.cardmarket.com` | the pages you use, read with your own login |
| `help.cardmarket.com` | Cardmarket's public table of shipping prices |
| `downloads.s3.cardmarket.com` | Cardmarket's public product list and price guide |
| `cdn.jsdelivr.net` | the solver of the optimizer |
| `raw.githubusercontent.com` | the official card list, and updates of this script |

Settings stay in Tampermonkey, the card catalog and drafts of want lists in your browser's database, the numbers of an export
in the browser's storage for OPlayTCG.

## Good to know

- Pages are opened one after the other, slowly, and at most 200 an hour. If Cardmarket asks for a human check, the optimizer
  stops and shows you the link. It never clicks such a check.
- Cardmarket only wants cards in a cart that you are going to buy.
- Prices called "usually" are Cardmarket's price trend from the night before.
- It is made for the English site and One Piece. Post, languages and best buy work for the other games too.

## Build it yourself

The export script is one file, written by hand. The optimizer is put together from `src/`. You need Python 3, there are no
packages to install.

```
python build.py            # writes cardmarket-optimizer-v2.user.js
node test/test_best.js     # checks the best buy against trying every combination
```

How the parts work together is in [docs/how-it-works.md](docs/how-it-works.md), what changed in [CHANGELOG.md](CHANGELOG.md).

## Thanks

- [HiGHS](https://highs.dev/) (MIT), the solver behind the optimizer, in the WebAssembly build
  [highs-js](https://github.com/lovasoa/highs-js)
- [punk-records](https://github.com/buhbbl/punk-records) (AGPL-3.0), the official card list as data. It is loaded from there
  and not part of this repository.

One Piece and its cards belong to their owners. No pictures or card texts are stored here.
