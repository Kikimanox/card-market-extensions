# Changelog

## 4.7.0
- **Cardmarket Optimizer v2 is locked until you log in to Cardmarket.** Without an account Cardmarket does not say who ships to
  you, and there is no cart and no want list, so half of it never worked well. Logged out, every page now looks exactly like
  Cardmarket made it and the script loads nothing. A small "Log in to use Optimizer v2" in the header is all you see.
- After logging in everything is there at once, with your settings as they were.
- Export for Cardmarket on OPlayTCG stays as it is. To open a list as a new want list you have to be logged in to Cardmarket.

## 4.6.0
- **New button "Vanilla"** next to "card + post" and "card price": the list of offers just like Cardmarket shows it, in its own
  order, without gold, post and version names, and with the amount boxes back on 1. "+50 offers" and "Load all" stay. The choice
  is remembered until you press one of the other two.
- Filters of the script for condition, sellers and single versions do not count in Vanilla. Card languages you switched off stay
  hidden, they have their own switch in the navigation bar.
- New versions are on GitHub's [releases page](https://github.com/Kikimanox/card-market-extensions/releases) now.

## 4.5.2
- "I want" on a card page goes up to 10 cards now (was 8), enough for a full set of DON!! cards.

## 4.5.1
- Fixed: after installing, a page could wait forever for the script when the very first one was left too early. Versions, post
  and best buy only came with a reload.
- A seller's page says "with 2,10 € post" now. The total always had the post in it, but "+ 2,10 €" read as if it came on top.
- In windows narrower than 1200 pixels the mark "buy 4" hid behind the cart button, and on a seller's page the sums stuck out of
  the frame.
- Long names no longer lose their end in the packages of the optimizer.
- The README shows it all in pictures.

## 4.5.0
- **New script: OPlayTCG: Export for Cardmarket 1.0.0.** Adds "Export for CM" next to "Proxies" in OPlayTCG's deck builder. Set
  how many of each card you are missing, then copy the list or open it on Cardmarket.
- *New list* on the want list page takes over a list from that script: name and cards are filled in, creating it stays a click.
- Fixed: "Create it on Cardmarket", pressed before the card catalog had loaded, made an empty list.

## 4.4.0
- **A seller's page: what you see is what you get.** Every card has a checkbox, and the cart gets exactly what is shown and
  ticked. A want list picked on top now leaves out all other cards, in the total too. Ticks and amounts survive a reload.
- **Alt arts are not chosen by themselves** when a list takes any version and the plain card usually costs far less. They stand
  in a group of their own, with the price of the plain card, and can be ticked.
- All offers of a card stand together. When one is unticked, the next one offers the copies that are still missing.
- The total and the button stay in view while scrolling. New: what the ticked cards usually cost, and whether the number of
  cards or their worth makes the letter dear.
- The last change is never lost when a page is left right after it, on a seller's page and in the want list editor.

## 4.3.1
- Without a login "Find the cheapest" works too, and the gold box says to log in instead of offering a cart button that cannot
  work.

## 4.3.0
- **What sellers write counts.** "Playsets only" means four at once: the best buy, the optimizer and the seller view only take
  fours from them, and the gold box says so when you would get more than you want. Reserved offers are never chosen. A
  minimum order is pointed out.
- **A cheaper letter.** A seller's page says when fewer cards would travel for much less, and picks the best bargains that
  fit into that letter.
- Fixed: copies that one deck had put in the cart were still counted as available when the optimizer looked for the next one.
- The total on a seller's profile page waits for the post prices instead of jumping.

## 4.2.0
- **Find the cheapest**: one click in the gold box looks on all of Cardmarket, not only at the offers on the page. It asks the
  countries that could still beat the best buy, usually one or two more pages, and says when nothing can beat it any more.
  What it finds joins the list and can be bought from there. A switch does it by itself on every card you open.
- **"+50 offers" and "Load all"** stand on top of the list now, with the number of offers loaded.
- **What does this seller have for you?** On a seller's page all want lists are checked at once: every card you want with
  version, price, usual price, how many are missing for which list, and the total with post. Into the cart with one click.
  In the seller's own list, cards you want carry a mark.
- **Optimizer v2 finds a good cart much earlier.** Small countries are asked apart from the big ones, where a seller with half
  the deck used to drown among hundreds of offers. After 30 pages a cart is as good as it was after 45 to 50, and "Quick" is
  worth using now.
- Fixed: the gold box said nothing about how far it had looked when Cardmarket's order was off by a cent.
- Several chosen versions of a card are recognised in a want list ("Base +1"), kept when a list is saved as a new one, and the
  optimizer only buys those.

## 4.1.1
- Fixed: card colours, costs and types did not load, so filters and stats in want lists stayed empty.
- Fixed: the gold offers are really gold now, and "buy 2" no longer covers the price or squeezes the amount box.
- "Keep looking" goes on by itself until no further offer can beat the best buy, and says how many it has looked at.
- Plans with fewer packages are only offered when they do not cost much more.
- Fixed: cards with brackets in their name and DON!! cards were added, but the save stopped there. If a save breaks off for
  any reason, what is done counts as done and the rest can be saved again.

## 4.1.0
- **Best buy in gold**: the cheapest way to get 1 to 8 copies of a card, post included, from one seller or a mix. Shows the
  alternatives with fewer packages, the total for a second country, and whether something further down could be cheaper.
  Follows every change of number, country, version, language and condition. Can press the cart buttons for you.
- Condition can be chosen in the bar above the offers.
- The home country is read from Cardmarket's pages, its neighbours are offered first.
- Card colours, costs and types are loaded when they are needed, the script is a third smaller.
- Updates come from GitHub.
- Fixed: on a game's start page the banner covered the special settings.
- Fixed: the chosen number of copies was not set for offers that came in with "Show more results".

## 4.0.1
- Fixed: Cardmarket's form for many wants remembers the language and condition used last. Saving a list could carry them over
  to other cards. Every field is now cleared first, and the list is compared after saving.
- Fixed: cards with brackets in their name and DON!! cards were left out of new lists without a word.
- Version numbers (V.1, V.2...) are the same as on Cardmarket.

## 4.0.0
- One script instead of three.
- Real version, picture and usual price on every offer, post for several copies and countries, three ways to sort.
- Card languages on and off, with a switch in the navigation bar.
- Special settings page, quick search, want lists as a deck builder, "Apply on Cardmarket" in the optimizer.

## 3.0.0
- The optimizer was rewritten: about 65 pages instead of 210 for a deck, and it no longer stops in a background tab.
