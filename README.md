<p align="center">
  <img src="docs/images/banner.png" width="100%" alt="Card market extensions: two userscripts that find the cheapest way to buy One Piece cards, post included">
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#cardmarket-optimizer-v2">Cardmarket Optimizer v2</a> ·
  <a href="#from-oplaytcg-to-cardmarket">Export for Cardmarket</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#disclaimer">Disclaimer</a> ·
  <a href="https://github.com/Kikimanox/card-market-extensions/releases">Releases</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://ko-fi.com/kikimanox"><b>Buy me a coffee</b></a>
</p>

On [Cardmarket](https://www.cardmarket.com/en/OnePiece) the cheapest card is rarely the cheapest buy. The list is sorted by
card price, the post comes on top later, and alt arts, reprints and Japanese prints hide behind one picture. These two
userscripts sort that out:

- **[Cardmarket Optimizer v2](#cardmarket-optimizer-v2)** shows what you really pay and which version you really get, and finds
  the cheapest way to buy one card or a whole deck.
- **[Export for Cardmarket](#from-oplaytcg-to-cardmarket)** turns a deck from OPlayTCG into a want list, with only the cards
  you are missing.

> [!NOTE]
> Everything runs locally in your own browser, with your own login. No server, no tracking. It is an unofficial hobby project,
> so use it at your own risk: please read the [disclaimer](#disclaimer).

## The difference

![Above, Cardmarket's own list: five offers for 0,02 €, none in English and no word about the post. Below, the same card with the script: four English copies for 2,05 € with post, marked in gold](docs/images/before-after.png)

<sub>All pictures on this page show example data. Sellers, offers and prices are made up, and the cards were drawn for it.</sub>

## Cardmarket Optimizer v2

### The best buy, in gold

Say how many copies you want. Every offer gets its post added, and the cheapest way to buy them is worked out exactly, from one
seller or a mix of several. Those offers come first, with the number to take from each, and one button puts them in your cart.

Cardmarket shows the 50 cheapest cards at first. One that costs a bit more but travels for much less hides far down the list.
**Find the cheapest** asks the countries that could still win, usually one or two more pages, until nothing can beat it any more:

![A click on "Find the cheapest": four cards for 2,65 € become four cards for 2,09 €](docs/images/find-the-cheapest.gif)

### Which version is it really?

Cardmarket's "all offers" page mixes every version of a card. Here all of them stand on top with the price they usually go for,
and every offer carries the picture, name and colour of its real version.

![Four versions of one card: base 0,52 €, alt art 100,88 €, reprint 0,45 €, another alt art 53,03 €](docs/images/versions.png)

- **Post under every price**, for 1 to 10 copies and one or more countries. A small "up to 4" shows where the letter gets dearer.
- **Just Cardmarket's list, please?** The button *Vanilla* next to the sorting shows the offers the way Cardmarket does, without
  anything added. One click brings it all back.
- **What sellers write is read.** "Playsets only" means four at once, reserved offers are never chosen, and a minimum order is
  pointed out before you buy.

### What does this seller have for you?

One button on a seller's page checks **all your want lists at once**: every card you want, the price next to the usual price, how
many you still need for which list, and the total with post. The cart gets exactly what is shown and ticked.

![A seller has 10 cards from four want lists, each with a checkbox, price, usual price and the number that is missing](docs/images/seller.png)

Dear alt arts are shown but not ticked when your list takes any version. When fewer cards would travel for much less, it says so
and picks the best bargains for that letter.

### A whole deck for the lowest price

Pick one or more want lists. The optimizer reads the offers calmly and works out the cheapest cart after every page, post
included. In this example the first cart cost 42,56 €. After 83 pages it was down to 22,02 €.

![The optimizer page: four want lists, the cards of the chosen deck, and the cheapest cart for 22,02 € in 5 packages](docs/images/optimizer.png)

Every package shows what is in it and what its letter costs. Rather have fewer letters to open? It tells you what that costs.

![Five packages with their cards, prices and a stamp with the post](docs/images/packages.png)

Replayed on real markets, a normal search ended 0,2 to 0,3 % above the cheapest cart possible. How that works is in
[docs/how-it-works.md](docs/how-it-works.md). It can fill your cart, but it never pays or checks out.

### Want lists like a deck builder

Card search with filters on the left, your list on the right, with cost curve, versions, languages, conditions, undo, import and
export. Alt arts that cost hardly more than the plain card are pointed out. Nothing is sent before you press *Save on Cardmarket*.

![The want list editor: card search on the left, the deck with cost curve and prices on the right](docs/images/editor.png)

![All want lists as decks, with leader, number of cards and price](docs/images/lists.png)

### Everywhere on the site

<p>
  <img align="top" src="docs/images/search.png" width="66%" alt="Quick search: typing 'zoro op0' shows cards with all their versions and prices">
  <img align="top" src="docs/images/languages.png" width="32%" alt="Card languages with switches: English and Korean shown, French, Japanese and Chinese hidden">
</p>

- **Quick search** under Cardmarket's own search box: cards with all versions and prices while you type, without loading a page.
  Press `/` to jump into the box.
- **Card languages on and off.** What is off is hidden in every list, never bought, and warned about in the cart.
- **Special settings**: one page for all of it, next to the cart.

## From OPlayTCG to Cardmarket

**Export for Cardmarket** adds a button next to *Proxies* in [OPlayTCG's deck builder](https://oplaytcg.com/en/deck-builder). Take
off the cards you already have, and the rest becomes a want list:

![In the deck builder a click on "Export for CM", two cards unticked, then "Open as new want list": Cardmarket opens with the list filled in and creates it](docs/images/deck-to-want-list.gif)

- **Copy the list** and paste it wherever you make a want list, one card per line, like `4 Nami EB05-055`.
- **Open as new want list** opens Cardmarket in a new tab with name and list filled in. This needs *Cardmarket Optimizer v2*,
  4.5.0 or newer, and you have to be logged in to Cardmarket. Nothing is created before you press the button there.
- Your numbers are remembered for each deck. When the deck changes, what you own stays the same.

The deck is only read, never changed.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser.
2. Open the script you want and press *Install*:
   - **[Cardmarket Optimizer v2](https://raw.githubusercontent.com/Kikimanox/card-market-extensions/main/cardmarket-optimizer-v2.user.js)**
   - **[OPlayTCG: Export for Cardmarket](https://raw.githubusercontent.com/Kikimanox/card-market-extensions/main/oplaytcg-cardmarket-export.user.js)**
3. **Log in to Cardmarket.** Without an account Cardmarket does not say who ships to you, and there is no cart and no want list,
   so *Cardmarket Optimizer v2* stays locked until you are logged in.
4. Reload Cardmarket or OPlayTCG.

**Updates** come by themselves: Tampermonkey looks here for a newer version from time to time. To get one right away, open the
link above again, or use *Check for userscript updates* in Tampermonkey's menu. What is new in each version, and older ones from
4.5.2 on, are on the [releases page](https://github.com/Kikimanox/card-market-extensions/releases).

## Buy me a coffee

<a href="https://ko-fi.com/kikimanox"><img src="docs/images/coffee.png" width="600" alt="Buy me a coffee on Ko-fi, if these extensions saved you money on postage or card prices"></a>

Both scripts are free and stay free. If these extensions saved you money on postage or card prices, consider
[giving me a tip](https://ko-fi.com/kikimanox).

## Good to know

- Pages are opened one after the other, slowly, and at most 200 an hour. If Cardmarket asks for a human check, the optimizer
  stops and shows you the link. It never clicks such a check.
- Cardmarket only wants cards in a cart that you are going to buy.
- Prices called "usually" are Cardmarket's price trend from the night before.
- It is made for the English site and One Piece. Post, languages and best buy work for the other games too.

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

## Disclaimer

- **Everything runs locally**, in your own browser and with your own login. There is no server and no tracking. Nothing about
  you is collected, and no prices or offers are published or passed on anywhere.
- **Cardmarket's rules.** Their [General Terms and Conditions](https://www.cardmarket.com/en/OnePiece/Policies/GeneralTermsAndConditions)
  (as of December 2026) do not mention userscripts or automation. They do let Cardmarket limit or close accounts whose use
  harms the marketplace. That is why the optimizer reads pages slowly and only so many an hour, stops at every human check, and
  never pays or checks out. What is fine is still Cardmarket's decision, and rules can change, so **use it at your own risk**.
- **Not official.** This is a private hobby project. It is not made by, connected with or approved by Cardmarket, OPlayTCG or
  Bandai. If something here is a problem, please [open an issue](https://github.com/Kikimanox/card-market-extensions/issues).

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

One Piece and its cards belong to their owners. No official card pictures or card texts are stored here, the cards in the
screenshots are drawings made for them.
