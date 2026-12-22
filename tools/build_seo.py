"""Build the public Texas bid pages under /texas/ plus sitemap.xml and robots.txt.

Run daily by .github/workflows/seo-pages.yml after the morning data jobs. It reads open
Texas bids from the Supabase RPC public_open_bids (public fields only, anon key) and
rewrites everything under texas/. Nothing else in the site is touched.

Pages
  /texas/                         hub: every open bid, links to trades, places, agencies
  /texas/<trade>/                 e.g. /texas/janitorial/
  /texas/<place>/                 cities and counties with 2+ open bids, e.g. /texas/austin/
  /texas/<place>/<trade>/         place + trade with 2+ open bids
  /texas/region/<region>/         the digest's 7 regions, plus /<trade>/ under each
  /texas/agency/<agency>/         agencies with 2+ open bids
  /texas/bid/<id>/                one page per bid. When a bid closes its page says so
                                  (noindex) for 45 days, then it is removed.

Usage: python tools/build_seo.py [--bids-json FILE] [--out .]
"""
from __future__ import annotations

import argparse
import html
import json
import os
import pathlib
import re
import shutil
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import requests

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import tx_match as m  # noqa: E402

BASE = "https://bids.turasadventure.com"
SUPABASE_URL = "https://vqdkpgkyxgvosmlwnwjd.supabase.co"
# public_open_bids is locked to the service role (visitors may not pull the full bid list),
# so the build needs the service key from the repo secret SUPABASE_SERVICE_KEY.
SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")
# Visitors who aren't signed in see at most this many bids in any list (Stuart, 2026-12-17).
# Each bid page keeps its title, agency and due date for search, but details and the link
# to the documents are for signed-in subscribers only.
TEASER = 3
CT = ZoneInfo("America/Chicago")
MIN_PLACE = 2          # bids needed before a place, agency or combo gets its own page
CLOSED_KEEP_DAYS = 45

TRADE_SLUG = {"grounds": "mowing-landscaping", "construction_remodel": "construction",
              "concrete_paving": "concrete-paving-masonry", "mep": "hvac-plumbing-electrical", "janitorial": "janitorial",
              "litter_debris": "litter-hauling", "supplies_equipment": "supplies-equipment",
              "it_professional": "it-professional-services"}
TRADE_NOUN = {"grounds": "mowing, landscaping and tree", "construction_remodel": "construction and remodel",
              "concrete_paving": "concrete, paving and masonry", "mep": "HVAC, plumbing and electrical",
              "janitorial": "janitorial and cleaning", "litter_debris": "litter, hauling and recycling",
              "supplies_equipment": "supplies and equipment", "it_professional": "IT and professional services"}
# Old public trade pages that were merged away (2026-12-19). Their addresses forward to the new page.
OLD_TRADE_SLUG = {"tree-trimming": "mowing-landscaping"}
REGION_SLUG = {"dfw": "dallas-fort-worth", "houston": "houston", "central": "austin-central-texas",
               "san_antonio": "san-antonio", "south": "south-texas-rgv", "east": "east-texas",
               "west": "west-texas-panhandle"}
RESERVED = set(TRADE_SLUG.values()) | set(OLD_TRADE_SLUG) | {"region", "agency", "bid"}


# ---- data ----------------------------------------------------------------------------------
def load_bids(path: str | None) -> list[dict]:
    if path:
        return json.loads(pathlib.Path(path).read_text())
    if not SERVICE_KEY:
        sys.exit("SUPABASE_SERVICE_KEY is not set (Settings > Secrets and variables > Actions)")
    r = requests.post(f"{SUPABASE_URL}/rest/v1/rpc/public_open_bids", json={}, timeout=60,
                      # new-style sb_secret_ keys go in apikey only; legacy service_role JWTs also as Bearer
                      headers={"apikey": SERVICE_KEY, **({"Authorization": f"Bearer {SERVICE_KEY}"} if SERVICE_KEY.startswith("eyJ") else {})})
    r.raise_for_status()
    return r.json()


def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower().replace("&", " and ")).strip("-")[:70]


def agency_name(a: str | None) -> str:
    a = m.clean_agency(a)
    if ">" in a:                                   # SAM.gov "DEPT > SUB > OFFICE (CODE)"
        a = a.split(">")[-1]
        a = re.sub(r"\([^)]*\)", "", a)
        a = re.sub(r"^\s*[\w-]*\d[\w-]*\s*[-–]\s*", "", a).strip()
        a = m.nice_title(a) if a.isupper() else a
    return a.strip() or "Agency not listed"


# bids.regions holds the signup taxonomy's tokens (region:x, county:x, city:x; see taxonomy.json).
# The pages still use the 7 areas in tx_match.REGIONS, so map the tokens onto those.
TAXONOMY_REGION = {"metroplex": "dfw", "gulf_coast": "houston", "capital": "central", "central": "central",
                   "alamo": "san_antonio", "south": "south", "southeast": "east", "upper_east": "east",
                   "high_plains": "west", "northwest": "west", "west": "west", "upper_rio_grande": "west"}


def page_regions(tokens: list[str]) -> set[str]:
    out, broad = set(), set()
    for t in tokens:
        kind, _, key = t.partition(":")
        name = key.replace("_", " ")
        if not key and kind in m.REGIONS:            # rows tagged before the taxonomy: plain area keys
            out.add(kind)
        elif kind == "county" and name in m.COUNTY_REGION:
            out.add(m.COUNTY_REGION[name])
        elif kind == "city" and name in m.CITY_REGION:
            out.add(m.CITY_REGION[name])
        elif kind == "region" and key in TAXONOMY_REGION:
            broad.add(TAXONOMY_REGION[key])
    return out or broad


def enrich(b: dict) -> dict:
    trades = m.bid_trades(b)
    label, regions = m.bid_location(b)
    if b.get("location_label"):
        label = b["location_label"]
    if b.get("regions"):
        regions = page_regions(b["regions"]) or regions
    if label and (label.strip().isdigit() or len(label.strip()) < 3):
        label = None
    if not label:   # ESBD rows have no city, but "City of Waco" or "Hays County" says where the work is
        a = agency_name(b.get("agency"))
        if mt := re.match(r"(?:City|Town) of ([A-Z][A-Za-z .'-]+?)(?:\s+-.*)?$", a, re.I):
            label = mt.group(1).strip().title()
            if r := m.CITY_REGION.get(label.lower()):
                regions = regions | {r}
        elif mt := re.match(r"([A-Z][A-Za-z ]+?) County$", a):
            label = f"{mt.group(1)} County"
            if r := m.COUNTY_REGION.get(mt.group(1).lower()):
                regions = regions | {r}
    due = datetime.fromisoformat(b["due_at"]).astimezone(CT)
    return {**b, "_trades": trades, "_place": label, "_regions": sorted(regions), "_agency": agency_name(b.get("agency")),
            "_title": m.nice_title(b.get("title") or "Untitled bid"), "_due": due,
            "_source": m.source_label(b.get("source") or "")}


# ---- html ----------------------------------------------------------------------------------
E = html.escape
# Styles live in /assets/site.css (shared with the home page). The top bar and footer below match index.html.
LOGO = ('<a class="logo" href="/" aria-label="Turas home"><svg width="30" height="20" viewBox="0 0 30 20" aria-hidden="true">'
        '<path d="M3 17 15 5l12 12" fill="none" stroke="#F2A900" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>TURAS</a>')
NAV_LINKS = '<a href="/texas/">Texas bids</a><a href="/bid-help/">Bid help</a><a href="/post-a-job/">Post a job</a><a href="/app/">Subscriber login</a>'
HEAD = """<meta name="theme-color" content="#0b2239"><link rel="icon" href="/assets/favicon.png"><link rel="apple-touch-icon" href="/assets/icon-192.png">
<link rel="preload" href="/assets/fonts/inter-latin-wght.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/assets/site.css">"""
TOP = f"""<header class="nav"><div class="wrap nav-in">{LOGO}<nav class="nav-links" aria-label="Main">{NAV_LINKS}</nav><a class="btn btn-sm" href="/#join">First month free</a>
<details class="nav-menu"><summary aria-label="Menu"><svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="M3 6h16M3 11h16M3 16h16" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg></summary><div>{NAV_LINKS}</div></details></div></header>"""
SEARCH_BOX = """<form class="bidsearch" data-bidsearch role="search"><label for="bs-q">Search open bids for your scope</label>
<input id="bs-q" type="search" placeholder="e.g. carpet, striping, backflow" autocomplete="off"><div class="bidsearch-out" aria-live="polite"></div></form>
<script src="/assets/bidsearch.js" defer></script>"""
FOOT_TRADES = " · ".join(f'<a href="/texas/{s}/">{n}</a>' for s, n in [
    ("mowing-landscaping", "Mowing, landscaping and trees"), ("construction", "Construction and remodel"),
    ("concrete-paving-masonry", "Concrete, paving and masonry"), ("hvac-plumbing-electrical", "HVAC, plumbing, electrical"),
    ("janitorial", "Janitorial"), ("litter-hauling", "Litter and hauling"),
    ("supplies-equipment", "Supplies"), ("it-professional-services", "IT and professional services")])
FOOT = f"""<footer class="foot"><div class="wrap"><div class="foot-top">{LOGO}<div class="foot-links"><a href="/">Home</a><a href="/texas/">All Texas bids</a><a href="/bid-help/">Bid help</a><a href="/post-a-job/">Post a job</a><a href="/app/">Subscriber login</a><a href="mailto:digest@turasadventure.com">digest@turasadventure.com</a></div></div>
<p class="foot-trades">Texas bids by trade: {FOOT_TRADES}</p>
<p class="foot-ask">Please provide feedback and new ideas at <a href="mailto:turassupport@turasadventure.com">turassupport@turasadventure.com</a></p>
<div class="foot-legal"><div>Turas, Austin, Texas. Bid details come from the agencies' own public postings and can change. Always check the official solicitation before you bid.</div></div></div></footer>"""



def clip(s: str, n: int) -> str:
    """Shorten to n characters at a word break, for titles and descriptions."""
    s = " ".join(s.split())
    if len(s) <= n:
        return s
    return s[:n - 1].rsplit(" ", 1)[0].rstrip(" ,;:-–(&") + "…"


def page(path: str, title: str, desc: str, crumbs: list[tuple[str, str]], body: str, noindex: bool = False,
         main_ld: dict | None = None) -> str:
    url = f"{BASE}{path}"
    crumb_html = " › ".join(f'<a href="{u}">{E(n)}</a>' for n, u in crumbs)
    webpage = {"@type": "WebPage" if noindex or main_ld else "CollectionPage", "@id": f"{url}#page", "url": url,
               "name": title, "description": desc, "inLanguage": "en-US",
               "isPartOf": {"@id": f"{BASE}/#website"}, "publisher": {"@id": f"{BASE}/#org"},
               "breadcrumb": {"@type": "BreadcrumbList", "itemListElement": [
                   {"@type": "ListItem", "position": i + 1, "name": n, "item": f"{BASE}{u}"} for i, (n, u) in enumerate(crumbs)]}}
    if main_ld:
        webpage["mainEntity"] = main_ld
    ld = {"@context": "https://schema.org", "@graph": [webpage]}
    robots = '<meta name="robots" content="noindex,follow">' if noindex else ""
    head, layout, rest = body.partition('<div class="layout">')   # heading goes in the navy band, the rest below it
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{E(title)}</title><meta name="description" content="{E(desc)}">{robots}
<link rel="canonical" href="{url}"><meta property="og:title" content="{E(title)}"><meta property="og:description" content="{E(desc)}">
<meta property="og:url" content="{url}"><meta property="og:type" content="website"><meta property="og:site_name" content="Turas">
<meta property="og:locale" content="en_US"><meta property="og:image" content="{BASE}/assets/og.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">{json.dumps(ld, ensure_ascii=False).replace("</", "<\\/")}</script>
{HEAD}</head><body>
{TOP}
<div class="pagehead"><div class="wrap"><div class="crumbs">{crumb_html}</div>
{head}</div></div>
<div class="page"><div class="wrap">
{layout}{rest}
</div></div>
{FOOT}
<script>window.goatcounter={{path:function(){{return location.pathname}}}}</script>
<script data-goatcounter="https://turas.goatcounter.com/count" async src="//gc.zgo.at/count.js"></script>
</body></html>
"""


def fmt_due(d: datetime, now: datetime) -> str:
    days = (d - now).days
    s = d.strftime("%b %-d, %Y")
    if days <= 3:
        return f'<span class="due soon">Due {s}</span>'
    return f'<span class="due">Due {s} ({days} days)</span>'


def bid_list(bids: list[dict], now: datetime, limit: int = TEASER) -> str:
    if not bids:
        return '<p class="lead">Nothing open in this list right now. New bids are added every morning, so check back, or start your free month and we\'ll email you the next one.</p>'
    items = []
    for b in bids[:limit]:
        meta = [E(b["_agency"])]
        if b["_place"]:
            meta.append(E(b["_place"]))
        meta.append(fmt_due(b["_due"], now))
        items.append(f'<li><a class="t" href="/texas/bid/{b["id"]}/">{E(b["_title"])}</a>'
                     f'<div class="m">{" · ".join(meta)}</div></li>')
    more = ""
    if len(bids) > limit:
        rest = len(bids) - limit
        more = (f'<div class="box box-cta"><h3>{rest} more open bid{"s" if rest != 1 else ""} in this list</h3>'
                f'<p>Subscribers see every bid with full details and links to the documents, plus a Monday email of the new ones. '
                f'First month free.</p><a class="btn" href="/#join">Start your free month</a> '
                f'<a class="arrow" href="/app/">Subscriber sign in</a></div>')
    return f'<ul class="bids">{"".join(items)}</ul>{more}'


def side(trade: str | None = None) -> str:
    noun = TRADE_NOUN[trade] if trade else "your trade"
    return f"""<aside>
<div class="box box-cta"><h3>Get these every Monday</h3><p>One email a week with the new Texas bids for {E(noun)}, from the state bid board and the big city and county portals. First month free, then $29 a month. Cancel any time.</p><a class="btn" href="/#join">Start your free month</a></div>
<div class="box"><h3>Cheaper than a radio ad</h3><p>A week of radio spots can cost more than a year of Turas, and most of those calls are homeowners who are maybe thinking about it. Every buyer here already has the budget and a deadline.</p></div>
<div class="box"><h3>Need help bidding?</h3><p>Found a bid but don't have time for the paperwork? We'll put the response together for you to review and sign.</p><a class="arrow" href="/bid-help/">See how it works</a></div>
</aside>"""


def link_list(links: list[tuple[str, str, int]]) -> str:
    if not links:
        return ""
    return '<ul class="links">' + "".join(f'<li><a href="{u}">{E(n)} <span>{c}</span></a></li>' for n, u, c in links) + "</ul>"


# Date the hand-written pages (bid help, samples) last changed. Bump it when you edit them.
STATIC_MOD = "2026-12-17"


def llms_txt(total: int, today: str, by_trade, by_region, places, place_names) -> str:
    """/llms.txt: a plain summary of the site for AI assistants (llmstxt.org format)."""
    trades = "\n".join(f"- [{m.TRADES[t][0]} bids]({BASE}/texas/{TRADE_SLUG[t]}/): {len(by_trade[t])} open {TRADE_NOUN[t]} bids"
                       for t in m.TRADES)
    regions = "\n".join(f"- [{m.REGIONS[r][0]}]({BASE}/texas/region/{REGION_SLUG[r]}/): {len(by_region[r])} open bids"
                        for r in m.REGIONS)
    top = sorted(places.items(), key=lambda kv: -len(kv[1]))[:15]
    cities = "\n".join(f"- [{place_names[s]}]({BASE}/texas/{s}/): {len(v)} open bids" for s, v in top)
    return f"""# Turas

> Turas (Turas Adventure) lists open Texas government bids, RFPs and RFQs from the state bid board (ESBD), TxDOT, universities and the larger city and county portals, and emails subscribers the new ones for their trade and area every Monday. {total} bids were open on {today}. The pages are rebuilt every morning.

Turas is a small Texas business. It is not a government agency and does not accept bids. The agency's own posting is always the authority, so check the official solicitation before bidding.

Public pages show each open bid's title, agency, location and due date, and up to 3 bids per list. The description, contacts and the link to the bid documents are for subscribers, who sign in at {BASE}/app/.

## Services and prices

- Texas Bid Digest: $29 a month, first month free. A Monday email of open bids that match your trades and service areas, plus search on the website.
- Turas HVAC: $29 a month, first month free. Federal HVAC, boiler and chiller bids nationwide from SAM.gov, plus Texas HVAC bids.
- Surplus Deal Alerts: $19 a month, first month free. The best-margin Texas government surplus lots each morning, for resellers.
- Turas Early Warning: $19 a month, first month free. Public contracts ending in the next 15 months, so you can get ready before they are rebid.
- Bid help, done for you: bid response package $450, HUB Subcontracting Plan $250, capability statement $150, bid desk $299 a month. You review, sign and submit.

Signup (first month free, card at checkout): {BASE}/#join
Feedback and questions: turassupport@turasadventure.com

## Main pages

- [Home]({BASE}/): what Turas does, prices and signup
- [All open Texas bids]({BASE}/texas/): by trade, area, city, county and agency
- [Bid help]({BASE}/bid-help/): done-for-you bid responses, HUB plans and capability statements
- [Post a job]({BASE}/post-a-job/): free for anyone in Texas who needs work done; contractors signed up with Turas see it
- [Sample Monday digest]({BASE}/sample.html): what the weekly email looks like
- [Sample Early Warning report]({BASE}/early-warning-sample.html): contracts coming up for rebid

## Texas bids by trade

{trades}

## Texas bids by area

{regions}

## Cities and counties with the most open bids

{cities}

## Optional

- [Sitemap]({BASE}/sitemap.xml): every public page, including one page per open bid at /texas/bid/<id>/
"""


# ---- build ---------------------------------------------------------------------------------
def build(bids: list[dict], out: pathlib.Path, now: datetime) -> dict:
    bids = sorted((enrich(b) for b in bids), key=lambda b: b["_due"])
    root = out / "texas"
    manifest_path = root / "_bids.json"
    old_manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    # Pages of merged-away trades (e.g. /texas/austin/tree-trimming/) get a forwarding page, so old links keep working.
    old_paths = {f"/texas/{o}/" for o in OLD_TRADE_SLUG}
    if root.exists():
        old_paths |= {"/" + str(d.relative_to(out)) + "/" for o in OLD_TRADE_SLUG for d in root.rglob(o) if d.is_dir()}
    if root.exists():
        shutil.rmtree(root)
    root.mkdir(parents=True)
    pages: list[tuple[str, int, str]] = []   # (path, priority*10, lastmod) for the sitemap
    today = now.strftime("%B %-d, %Y")

    lastmod = now.astimezone(CT).strftime("%Y-%m-%d")

    def write(path: str, content: str, pri: int = 5, mod: str | None = None):
        f = out / path.lstrip("/") / "index.html"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(content)
        if 'content="noindex' not in content:
            pages.append((path, pri, mod or lastmod))

    by_trade = defaultdict(list)
    by_place = defaultdict(list)
    by_region = defaultdict(list)
    by_agency = defaultdict(list)
    place_names = {}
    agency_names = {}
    for b in bids:
        for t in b["_trades"]:
            by_trade[t].append(b)
        if b["_place"]:
            s = slugify(b["_place"])
            if s and s not in RESERVED:
                by_place[s].append(b)
                place_names[s] = b["_place"]
        for r in b["_regions"]:
            by_region[r].append(b)
        s = slugify(b["_agency"])
        by_agency[s].append(b)
        agency_names[s] = b["_agency"]
    places = {s: v for s, v in by_place.items() if len(v) >= MIN_PLACE}
    agencies = {s: v for s, v in by_agency.items() if len(v) >= MIN_PLACE and s != "agency-not-listed"}

    def trade_links(subset: list[dict], prefix: str) -> list[tuple[str, str, int]]:
        c = Counter(t for b in subset for t in b["_trades"])
        return [(m.TRADES[t][0], f"{prefix}{TRADE_SLUG[t]}/", n) for t, n in c.most_common()]

    # homepage map (assets/hero.js): open bids per place, with map coordinates from tx_places.json
    coords = json.loads((pathlib.Path(__file__).resolve().parent / "tx_places.json").read_text())
    hero = sorted(({"n": place_names[s], "s": s, "c": len(v), "x": coords[s][0], "y": coords[s][1], "p": int(s in places)}
                   for s, v in by_place.items() if s in coords), key=lambda h: (-h["c"], h["s"]))
    (root / "_hero.json").write_text(json.dumps({"updated": now.astimezone(CT).strftime("%Y-%m-%d"), "total": len(bids), "places": hero},
                                                separators=(",", ":")))

    # public keyword search (assets/bidsearch.js): titles, agencies and due dates only, like the bid pages
    (root / "_search.json").write_text(json.dumps(
        {"n": len(bids), "b": [[b["id"], b["_title"], b["_agency"], b["_due"].strftime("%Y-%m-%d")] for b in bids]},
        separators=(",", ":"), ensure_ascii=False))

    # hub
    body = f"""<h1>Open Texas government bids</h1>
<p class="lead">{len(bids)} open bids from Texas state agencies, cities and counties, updated {today}. Search for your scope, pick your trade or your area, or browse everything closing soonest.</p>
<div class="layout"><main>{SEARCH_BOX}
<h2>By trade</h2>{link_list([(m.TRADES[t][0], f"/texas/{TRADE_SLUG[t]}/", len(by_trade[t])) for t in m.TRADES])}
<h2>By area</h2>{link_list([(m.REGIONS[r][0], f"/texas/region/{REGION_SLUG[r]}/", len(by_region[r])) for r in m.REGIONS])}
<h2>By city and county</h2>{link_list(sorted(((place_names[s], f"/texas/{s}/", len(v)) for s, v in places.items()), key=lambda x: -x[2]))}
<h2>Closing soonest</h2>{bid_list(bids, now)}
<h2>By agency</h2>{link_list(sorted(((agency_names[s], f"/texas/agency/{s}/", len(v)) for s, v in agencies.items()), key=lambda x: -x[2]))}
</main>{side()}</div>"""
    write("/texas/", page("/texas/", f"Open Texas Government Bids and RFPs ({len(bids)} open) | Turas",
                          f"Browse {len(bids)} open Texas government bids, RFPs and RFQs from state agencies, cities and counties. Updated daily. Filter by trade or area.",
                          [("Home", "/"), ("Texas bids", "/texas/")], body), 10)

    # trades
    for t, (label, _) in m.TRADES.items():
        tb = by_trade[t]
        slug = TRADE_SLUG[t]
        area_links = []
        for r in m.REGIONS:
            n = sum(1 for b in tb if r in b["_regions"])
            if n:
                area_links.append((m.REGIONS[r][0], f"/texas/region/{REGION_SLUG[r]}/{slug}/", n))
        for s in places:
            n = sum(1 for b in places[s] if t in b["_trades"])
            if n >= MIN_PLACE:
                area_links.append((place_names[s], f"/texas/{s}/{slug}/", n))
        body = f"""<h1>Texas {E(TRADE_NOUN[t])} bids</h1>
<p class="lead">{len(tb)} open {E(TRADE_NOUN[t])} bids and RFPs from Texas government agencies, updated {today}.</p>
<div class="layout"><main>{bid_list(tb, now)}
{"<h2>By area</h2>" + link_list(area_links) if area_links else ""}
<h2>Other trades</h2>{link_list([(m.TRADES[o][0], f"/texas/{TRADE_SLUG[o]}/", len(by_trade[o])) for o in m.TRADES if o != t])}
</main>{side(t)}</div>"""
        write(f"/texas/{slug}/", page(f"/texas/{slug}/", f"Texas {TRADE_NOUN[t].title()} Bids and RFPs ({len(tb)} open) | Turas",
                                      f"{len(tb)} open Texas government {TRADE_NOUN[t]} bids from the state, cities and counties. Updated daily with due dates.",
                                      [("Home", "/"), ("Texas bids", "/texas/"), (label, f"/texas/{slug}/")], body), 9)

    # regions (+ trade under region)
    for r, (rlabel, _, _) in m.REGIONS.items():
        rb = by_region[r]
        rs = REGION_SLUG[r]
        tl = trade_links(rb, f"/texas/region/{rs}/")
        body = f"""<h1>Government bids in {E(rlabel)}</h1>
<p class="lead">{len(rb)} open bids from agencies in {E(rlabel)}, updated {today}.</p>
<div class="layout"><main>{"<h2>By trade</h2>" + link_list(tl) if tl else ""}<h2>All open bids</h2>{bid_list(rb, now)}</main>{side()}</div>"""
        write(f"/texas/region/{rs}/", page(f"/texas/region/{rs}/", f"{rlabel} Government Bids and RFPs ({len(rb)} open) | Turas",
                                           f"{len(rb)} open government bids and RFPs in {rlabel}, Texas. City, county and state agency bids, updated daily.",
                                           [("Home", "/"), ("Texas bids", "/texas/"), (rlabel, f"/texas/region/{rs}/")], body), 8)
        for t in m.TRADES:
            sub = [b for b in rb if t in b["_trades"]]
            if not sub:
                continue
            p = f"/texas/region/{rs}/{TRADE_SLUG[t]}/"
            body = f"""<h1>{E(TRADE_NOUN[t].capitalize())} bids in {E(rlabel)}</h1>
<p class="lead">{len(sub)} open {E(TRADE_NOUN[t])} bids in {E(rlabel)}, updated {today}.</p>
<div class="layout"><main>{bid_list(sub, now)}<p><a href="/texas/{TRADE_SLUG[t]}/">All Texas {E(TRADE_NOUN[t])} bids</a> · <a href="/texas/region/{rs}/">Everything in {E(rlabel)}</a></p></main>{side(t)}</div>"""
            write(p, page(p, f"{rlabel} {TRADE_NOUN[t].title()} Bids ({len(sub)} open) | Turas",
                          f"{len(sub)} open {TRADE_NOUN[t]} government bids in {rlabel}, Texas. Updated daily.",
                          [("Home", "/"), ("Texas bids", "/texas/"), (rlabel, f"/texas/region/{rs}/"), (m.TRADES[t][0], p)], body), 7)

    # places (+ trade under place)
    for s, pb in places.items():
        name = place_names[s]
        tl = [x for x in trade_links(pb, f"/texas/{s}/") if x[2] >= MIN_PLACE]
        body = f"""<h1>{E(name)} government bids</h1>
<p class="lead">{len(pb)} open bids and RFPs in {E(name)}, Texas, updated {today}.</p>
<div class="layout"><main>{"<h2>By trade</h2>" + link_list(tl) if tl else ""}<h2>All open bids</h2>{bid_list(pb, now)}</main>{side()}</div>"""
        write(f"/texas/{s}/", page(f"/texas/{s}/", f"{name}, TX Government Bids and RFPs ({len(pb)} open) | Turas",
                                   f"{len(pb)} open government bids, RFPs and RFQs in {name}, Texas. Updated daily with due dates.",
                                   [("Home", "/"), ("Texas bids", "/texas/"), (name, f"/texas/{s}/")], body), 8)
        for t in m.TRADES:
            sub = [b for b in pb if t in b["_trades"]]
            if len(sub) < MIN_PLACE:
                continue
            p = f"/texas/{s}/{TRADE_SLUG[t]}/"
            body = f"""<h1>{E(name)} {E(TRADE_NOUN[t])} bids</h1>
<p class="lead">{len(sub)} open {E(TRADE_NOUN[t])} bids in {E(name)}, Texas, updated {today}.</p>
<div class="layout"><main>{bid_list(sub, now)}<p><a href="/texas/{TRADE_SLUG[t]}/">All Texas {E(TRADE_NOUN[t])} bids</a> · <a href="/texas/{s}/">Everything in {E(name)}</a></p></main>{side(t)}</div>"""
            write(p, page(p, f"{name} {TRADE_NOUN[t].title()} Bids ({len(sub)} open) | Turas",
                          f"{len(sub)} open {TRADE_NOUN[t]} bids in {name}, Texas. Updated daily.",
                          [("Home", "/"), ("Texas bids", "/texas/"), (name, f"/texas/{s}/"), (m.TRADES[t][0], p)], body), 7)

    # agencies
    for s, ab in agencies.items():
        name = agency_names[s]
        p = f"/texas/agency/{s}/"
        body = f"""<h1>{E(name)} bids and RFPs</h1>
<p class="lead">{len(ab)} open solicitations from {E(name)}, updated {today}.</p>
<div class="layout"><main>{bid_list(ab, now)}</main>{side()}</div>"""
        write(p, page(p, f"{name} Bids and RFPs ({len(ab)} open) | Turas",
                      f"{len(ab)} open bids, RFPs and RFQs from {name}. Due dates, updated daily.",
                      [("Home", "/"), ("Texas bids", "/texas/"), (name, p)], body), 6)

    # bid pages
    manifest = {}
    for b in bids:
        trade = b["_trades"][0] if b["_trades"] else None
        related = [x for x in (by_trade[trade] if trade else []) if x["id"] != b["id"]][:8]
        facts = [("Agency", E(b["_agency"]) + (f' (<a href="/texas/agency/{slugify(b["_agency"])}/">all bids</a>)' if slugify(b["_agency"]) in agencies else ""))]
        if b["_place"]:
            ps = slugify(b["_place"])
            facts.append(("Location", f'<a href="/texas/{ps}/">{E(b["_place"])}</a>' if ps in places else E(b["_place"])))
        facts.append(("Due", b["_due"].strftime("%A, %B %-d, %Y at %-I:%M %p") + " Central"))
        if b.get("posted_at"):
            facts.append(("Posted", datetime.fromisoformat(b["posted_at"]).astimezone(CT).strftime("%B %-d, %Y")))
        if b["_trades"]:
            facts.append(("Trade", ", ".join(f'<a href="/texas/{TRADE_SLUG[t]}/">{E(m.TRADES[t][0])}</a>' for t in b["_trades"])))
        facts.append(("Source", E(b["_source"])))
        gate = ('<div class="box box-cta"><h3>See the full bid</h3><p>The description, contacts and the link to the bid documents '
                'are for subscribers. Start your free month to see this bid and every other open Texas bid for your trade.</p>'
                '<a class="btn" href="/#join">Start your free month</a> <a class="arrow" href="/app/">Subscriber sign in</a></div>')
        body = f"""<h1>{E(b["_title"])}</h1>
<div class="layout"><main>
<dl class="facts">{"".join(f"<dt>{k}</dt><dd>{v}</dd>" for k, v in facts)}</dl>
{gate}
{"<h2>Similar open bids</h2>" + bid_list(related, now) if related else ""}
</main>{side(trade)}</div>"""
        due_s = b["_due"].strftime("%b %-d, %Y")
        where = f" in {b['_place']}, Texas" if b["_place"] else " in Texas"
        p = f"/texas/bid/{b['id']}/"
        seen = b.get("first_seen_at") or b.get("posted_at")
        demand = {"@type": "Demand", "name": b["_title"], "url": f"{BASE}{p}", "validThrough": b["_due"].isoformat(),
                  "areaServed": {"@type": "Place", "name": f"{b['_place']}, Texas" if b["_place"] else "Texas"},
                  "seller": {"@type": "GovernmentOrganization", "name": b["_agency"]}}
        if b.get("posted_at"):
            demand["validFrom"] = datetime.fromisoformat(b["posted_at"]).astimezone(CT).isoformat()
        if trade:
            demand["category"] = TRADE_NOUN[trade]
        what = clip(f"{b['_agency']} bid{where}: {b['_title']}", 125)
        write(p, page(p, f"{clip(b['_title'] + ' – ' + b['_agency'], 62)} | Turas",
                      f"{what}{'' if what.endswith('…') else '.'} Due {due_s}.",
                      [("Home", "/"), ("Texas bids", "/texas/"), (clip(b["_title"], 50), p)], body, main_ld=demand), 4,
              datetime.fromisoformat(seen).astimezone(CT).strftime("%Y-%m-%d") if seen else None)
        manifest[str(b["id"])] = {"title": b["_title"], "agency": b["_agency"], "trade": trade, "closed": None}

    # closed bids: keep a noindex page for a while so old links and search results land somewhere useful
    for bid_id, info in old_manifest.items():
        if bid_id in manifest:
            continue
        closed = info.get("closed") or now.isoformat()
        if now - datetime.fromisoformat(closed) > timedelta(days=CLOSED_KEEP_DAYS):
            continue
        trade = info.get("trade")
        if trade not in TRADE_SLUG:      # pages written before the trades were reshaped (2026-12-19)
            trade = {"tree_vegetation": "grounds", "construction_paving": "construction_remodel"}.get(trade)
        more = (f'<a href="/texas/{TRADE_SLUG[trade]}/">open {E(TRADE_NOUN[trade])} bids</a>' if trade in TRADE_SLUG
                else '<a href="/texas/">all open Texas bids</a>')
        p = f"/texas/bid/{bid_id}/"
        body = f"""<h1>{E(info["title"])}</h1><div class="layout"><main>
<p class="lead">This bid from {E(info["agency"])} has closed. See the {more} instead.</p></main>{side(trade)}</div>"""
        write(p, page(p, f"Closed: {info['title'][:70]} | Turas", f"This {info['agency']} bid has closed.",
                      [("Home", "/"), ("Texas bids", "/texas/"), ("Closed bid", p)], body, noindex=True))
        manifest[bid_id] = {**info, "closed": closed}
    manifest_path.write_text(json.dumps(manifest, indent=0, sort_keys=True))

    written = {pth for pth, _, _ in pages}
    for old in sorted(old_paths):
        parent, _, slug = old.rstrip("/").rpartition("/")
        new = f"{parent}/{OLD_TRADE_SLUG[slug]}/"
        to = new if new in written else (parent + "/" if parent + "/" in written else "/texas/")
        f = out / old.lstrip("/") / "index.html"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(f'''<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Moved | Turas</title>
<meta name="robots" content="noindex,follow"><link rel="canonical" href="{BASE}{to}"><meta http-equiv="refresh" content="0; url={to}">
</head><body><p>This page has moved to <a href="{to}">{BASE}{to}</a>.</p></body></html>
''')

    # sitemap and robots
    # The home page changes every day (open-bid count); the hand-written pages carry their own date.
    static = [("/", 10, lastmod), ("/bid-help/", 8, STATIC_MOD), ("/post-a-job/", 8, "2026-12-22"), ("/sample.html", 5, STATIC_MOD),
              ("/early-warning-sample.html", 4, STATIC_MOD)]
    urls = "\n".join(f"<url><loc>{BASE}{p}</loc><lastmod>{mod}</lastmod><priority>{pri / 10:.1f}</priority></url>"
                     for p, pri, mod in static + sorted(pages, key=lambda x: (-x[1], x[0])))
    (out / "sitemap.xml").write_text(f'<?xml version="1.0" encoding="UTF-8"?>\n'
                                     f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n{urls}\n</urlset>\n')
    (out / "robots.txt").write_text(f"User-agent: *\nDisallow: /app/\nDisallow: /unsubscribe.html\n\nSitemap: {BASE}/sitemap.xml\n")
    (out / "llms.txt").write_text(llms_txt(len(bids), today, by_trade, by_region, places, place_names))
    return {"bids": len(bids), "pages": len(pages), "places": len(places), "agencies": len(agencies),
            "closed_pages": sum(1 for v in manifest.values() if v["closed"])}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bids-json")
    ap.add_argument("--out", default=".")
    a = ap.parse_args()
    bids = load_bids(a.bids_json)
    if len(bids) < 50 and not a.bids_json:
        raise SystemExit(f"Only {len(bids)} open bids came back; not rebuilding (data job problem?)")
    print(json.dumps(build(bids, pathlib.Path(a.out), datetime.now(timezone.utc))))


if __name__ == "__main__":
    main()
