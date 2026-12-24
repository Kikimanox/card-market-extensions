"""Packs src/ into the one userscript that Tampermonkey installs.
usage: python build.py [output folder]     (no folder = next to this file, the released script)

For a release: raise VERSION, add a line to CHANGELOG.md, run this, commit, push. Installed scripts look at the address in
UPDATE and update themselves."""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT
VERSION = "4.4.0"
NAME = "cardmarket-optimizer-v2.user.js"
REPO = "https://github.com/Kikimanox/card-market-extensions"
UPDATE = f"https://raw.githubusercontent.com/Kikimanox/card-market-extensions/main/{NAME}"
# the order matters: every part only uses the ones above it while it loads
PARTS = ["core.js", "base.js", "catalog.js", "post.js", "collect.js", "search.js", "STYLES", "best.js", "offers.js", "pages.js", "find.js", "editor.js", "shop.js", "app.js"]
HEAD = {
    "name": "Cardmarket Optimizer v2",
    "namespace": "kiki.cardmarket.optimizer",  # with the name this is the script's identity: change it and updates stop
    "version": VERSION,
    "description": "One Piece cards on Cardmarket: cheapest cart for a want list, real version and post on every offer, best buy for several copies, card languages on and off, want lists as a deck builder.",
    "homepageURL": REPO,
    "supportURL": f"{REPO}/issues",
    "updateURL": UPDATE,
    "downloadURL": UPDATE,
    "match": "https://www.cardmarket.com/*",
    "noframes": "",
    "run-at": "document-start",
    "grant": ["GM_xmlhttpRequest", "GM_getValue", "GM_setValue", "GM_listValues", "GM_deleteValue", "GM_addValueChangeListener", "unsafeWindow"],
    "connect": ["help.cardmarket.com", "downloads.s3.cardmarket.com", "cdn.jsdelivr.net", "raw.githubusercontent.com"],
}


def src(name):
    return (ROOT / "src" / name).read_text(encoding="utf-8")


def css(name):
    return json.dumps(re.sub(r"\n\s*", "\n", re.sub(r"/\*.*?\*/", "", src(name), flags=re.S)).strip(), ensure_ascii=False)


lines = ["// ==UserScript=="]
for key, value in HEAD.items():
    for v in value if isinstance(value, list) else [value]:
        lines.append(f"// @{key.ljust(12)} {v}".rstrip())
lines += ["// ==/UserScript==", f"/* Built from src/, see {REPO}. Loaded when needed: the solver HiGHS (MIT, University of", "   Edinburgh; WebAssembly build by lovasoa/highs-js) from jsDelivr, checked against its fingerprint, and card details from",
          "   github.com/buhbbl/punk-records. */"]
body = []
for part in PARTS:
    if part == "STYLES":
        body.append(f"CM.css({css('cm.css')});\nconst CMO_CSS = {css('ui.css')};")
    else:  # the Node export guards are not needed in the browser
        body.append(re.sub(r"\nif \(typeof module !== 'undefined'\) module\.exports = \w+;\n?", "\n", src(part)).strip())
text = "\n".join(lines + body) + "\n"
OUT.mkdir(exist_ok=True)
(OUT / NAME).write_text(text, encoding="utf-8", newline="\n")
print(f"{NAME} {VERSION}: {len(text.encode('utf-8')) // 1024} KB")
