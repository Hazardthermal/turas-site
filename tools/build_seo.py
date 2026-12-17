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
# Public anon key, the same one the signup form on index.html uses.
ANON_KEY = os.environ.get("SUPABASE_ANON_KEY") or (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZxZGtwZ2t5eGd2b3NtbHdud2pkIiwicm9sZSI6"
    "ImFub24iLCJpYXQiOjE3OTc1MjIxODIsImV4cCI6MjExMzA5ODE4Mn0.VlklySWIrKzGeBlPcsvNTmWPT7RqcfjX5NtImog7-HE")
CT = ZoneInfo("America/Chicago")
MIN_PLACE = 2          # bids needed before a place, agency or combo gets its own page
CLOSED_KEEP_DAYS = 45

TRADE_SLUG = {"grounds": "mowing-landscaping", "tree_vegetation": "tree-trimming", "litter_debris": "litter-hauling",
              "janitorial": "janitorial", "construction_paving": "construction", "mep": "hvac-plumbing-electrical",
              "supplies_equipment": "supplies-equipment", "it_professional": "it-professional-services"}
TRADE_NOUN = {"grounds": "mowing and landscaping", "tree_vegetation": "tree trimming and vegetation",
              "litter_debris": "litter, debris and hauling", "janitorial": "janitorial and cleaning",
              "construction_paving": "construction and paving", "mep": "HVAC, plumbing and electrical",
              "supplies_equipment": "supplies and equipment", "it_professional": "IT and professional services"}
REGION_SLUG = {"dfw": "dallas-fort-worth", "houston": "houston", "central": "austin-central-texas",
               "san_antonio": "san-antonio", "south": "south-texas-rgv", "east": "east-texas",
               "west": "west-texas-panhandle"}
RESERVED = set(TRADE_SLUG.values()) | {"region", "agency", "bid"}


# ---- data ----------------------------------------------------------------------------------
def load_bids(path: str | None) -> list[dict]:
    if path:
        return json.loads(pathlib.Path(path).read_text())
    r = requests.post(f"{SUPABASE_URL}/rest/v1/rpc/public_open_bids", json={}, timeout=60,
                      headers={"apikey": ANON_KEY, "Authorization": f"Bearer {ANON_KEY}"})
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


def enrich(b: dict) -> dict:
    trades = [t for t in (b.get("trades") or []) if t in m.TRADES] or m.bid_trades(b)
    label, regions = m.bid_location(b)
    if b.get("location_label"):
        label = b["location_label"]
    if b.get("regions"):
        regions = set(b["regions"]) & set(m.REGIONS)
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
CSS = """
:root{--navy:#1F4E79;--gold:#F2A900;--ink:#1d2733;--muted:#5b6675;--bg:#F4F6F9;--line:#E1E6ED}
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:var(--ink);line-height:1.5;background:#fff}
a{color:var(--navy)}.wrap{max-width:1040px;margin:0 auto;padding:0 20px}
.top{background:var(--navy);color:#fff}.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px;flex-wrap:wrap}
.top a{color:#fff;text-decoration:none;font-size:15px}.top .brand{color:var(--gold);font-weight:700;letter-spacing:2px}
.top nav a{margin-left:18px}.top nav a.btn{margin-left:18px}
.btn{display:inline-block;background:var(--gold);color:#1d2733!important;font-weight:700;padding:10px 16px;border-radius:6px;text-decoration:none}
.crumbs{font-size:13px;color:var(--muted);margin:18px 0 0}.crumbs a{color:var(--muted)}
h1{font-size:32px;line-height:1.2;margin:8px 0 8px}h2{font-size:21px;margin:32px 0 10px}
.lead{color:var(--muted);font-size:17px;margin:0 0 18px;max-width:760px}
.layout{display:grid;grid-template-columns:1fr 300px;gap:28px;align-items:start;margin-bottom:48px}
@media(max-width:860px){.layout{grid-template-columns:1fr}}
.bids{list-style:none;padding:0;margin:0;border-top:1px solid var(--line)}
.bids li{padding:12px 0;border-bottom:1px solid var(--line)}
.bids .t{font-weight:600;font-size:16px}.bids .m{font-size:14px;color:var(--muted)}
.due{white-space:nowrap}.soon{color:#a33;font-weight:600}
.box{background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:20px;margin-bottom:16px}
.box h3{margin:0 0 6px;font-size:18px;color:var(--navy)}.box p{margin:0 0 12px;font-size:15px}
.links{columns:2;font-size:15px;padding-left:18px}.links li{margin:3px 0}
dl.facts{display:grid;grid-template-columns:140px 1fr;gap:6px 14px;margin:16px 0}dl.facts dt{color:var(--muted)}dl.facts dd{margin:0}
.desc{background:var(--bg);border-radius:8px;padding:14px 16px;font-size:15px;white-space:pre-line}
.note{font-size:13px;color:var(--muted)}
footer{background:#0f2a44;color:#b8c6d6;padding:24px 0;font-size:13px}footer a{color:#fff}
"""


def page(path: str, title: str, desc: str, crumbs: list[tuple[str, str]], body: str, noindex: bool = False) -> str:
    url = f"{BASE}{path}"
    crumb_html = " › ".join(f'<a href="{u}">{E(n)}</a>' for n, u in crumbs)
    ld = {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i + 1, "name": n, "item": f"{BASE}{u}"} for i, (n, u) in enumerate(crumbs)]}
    robots = '<meta name="robots" content="noindex,follow">' if noindex else ""
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{E(title)}</title><meta name="description" content="{E(desc)}">{robots}
<link rel="canonical" href="{url}"><meta property="og:title" content="{E(title)}"><meta property="og:description" content="{E(desc)}">
<meta property="og:url" content="{url}"><meta property="og:type" content="website">
<script type="application/ld+json">{json.dumps(ld)}</script>
<style>{CSS}</style></head><body>
<div class="top"><div class="wrap"><a class="brand" href="/">TURAS</a><nav><a href="/texas/">Texas bids</a><a href="/bid-help/">Bid help</a><a href="/app/">Subscriber login</a><a class="btn" href="/#join">Free 4-week pilot</a></nav></div></div>
<div class="wrap"><div class="crumbs">{crumb_html}</div>
{body}
</div>
<footer><div class="wrap">Turas, Austin, Texas. Bid details come from the agencies' own public postings and can change. Always check the official solicitation before you bid. <a href="/">Home</a> · <a href="/texas/">All Texas bids</a> · <a href="/bid-help/">Bid help</a></div></footer>
</body></html>
"""


def fmt_due(d: datetime, now: datetime) -> str:
    days = (d - now).days
    s = d.strftime("%b %-d, %Y")
    if days <= 3:
        return f'<span class="due soon">Due {s}</span>'
    return f'<span class="due">Due {s} ({days} days)</span>'


def bid_list(bids: list[dict], now: datetime, limit: int | None = None) -> str:
    if not bids:
        return '<p class="lead">Nothing open in this list right now. New bids are added every morning, so check back, or join the free pilot and we\'ll email you the next one.</p>'
    items = []
    for b in bids[:limit]:
        meta = [E(b["_agency"])]
        if b["_place"]:
            meta.append(E(b["_place"]))
        meta.append(fmt_due(b["_due"], now))
        items.append(f'<li><a class="t" href="/texas/bid/{b["id"]}/">{E(b["_title"])}</a>'
                     f'<div class="m">{" · ".join(meta)}</div></li>')
    more = ""
    if limit and len(bids) > limit:
        more = f'<p class="note">Showing the {limit} closing soonest of {len(bids)}.</p>'
    return f'<ul class="bids">{"".join(items)}</ul>{more}'


def side(trade: str | None = None) -> str:
    noun = TRADE_NOUN[trade] if trade else "your trade"
    return f"""<aside>
<div class="box"><h3>Get these every Monday</h3><p>One email a week with the new Texas bids for {E(noun)}, from the state bid board and the big city and county portals. Free for 4 weeks, then $29 a month. Cancel any time.</p><a class="btn" href="/#join">Join the free pilot</a></div>
<div class="box"><h3>Need help bidding?</h3><p>Found a bid but don't have time for the paperwork? We'll put the response together for you to review and sign.</p><a href="/bid-help/">See how it works</a></div>
</aside>"""


def link_list(links: list[tuple[str, str, int]]) -> str:
    if not links:
        return ""
    return '<ul class="links">' + "".join(f'<li><a href="{u}">{E(n)}</a> ({c})</li>' for n, u, c in links) + "</ul>"


# ---- build ---------------------------------------------------------------------------------
def build(bids: list[dict], out: pathlib.Path, now: datetime) -> dict:
    bids = sorted((enrich(b) for b in bids), key=lambda b: b["_due"])
    root = out / "texas"
    manifest_path = root / "_bids.json"
    old_manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    if root.exists():
        shutil.rmtree(root)
    root.mkdir(parents=True)
    pages: list[tuple[str, int]] = []   # (path, priority*10) for the sitemap
    today = now.strftime("%B %-d, %Y")

    def write(path: str, content: str, pri: int = 5):
        f = out / path.lstrip("/") / "index.html"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(content)
        if 'content="noindex' not in content:
            pages.append((path, pri))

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

    # hub
    body = f"""<h1>Open Texas government bids</h1>
<p class="lead">{len(bids)} open bids from Texas state agencies, cities and counties, updated {today}. Pick your trade or your area, or browse everything closing soonest.</p>
<div class="layout"><main>
<h2>By trade</h2>{link_list([(m.TRADES[t][0], f"/texas/{TRADE_SLUG[t]}/", len(by_trade[t])) for t in m.TRADES])}
<h2>By area</h2>{link_list([(m.REGIONS[r][0], f"/texas/region/{REGION_SLUG[r]}/", len(by_region[r])) for r in m.REGIONS])}
<h2>By city and county</h2>{link_list(sorted(((place_names[s], f"/texas/{s}/", len(v)) for s, v in places.items()), key=lambda x: -x[2]))}
<h2>Closing soonest</h2>{bid_list(bids, now, 60)}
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
<p class="lead">{len(tb)} open {E(TRADE_NOUN[t])} bids and RFPs from Texas government agencies, updated {today}. Each one links to the agency's official posting.</p>
<div class="layout"><main>{bid_list(tb, now)}
{"<h2>By area</h2>" + link_list(area_links) if area_links else ""}
<h2>Other trades</h2>{link_list([(m.TRADES[o][0], f"/texas/{TRADE_SLUG[o]}/", len(by_trade[o])) for o in m.TRADES if o != t])}
</main>{side(t)}</div>"""
        write(f"/texas/{slug}/", page(f"/texas/{slug}/", f"Texas {TRADE_NOUN[t].title()} Bids and RFPs ({len(tb)} open) | Turas",
                                      f"{len(tb)} open Texas government {TRADE_NOUN[t]} bids from the state, cities and counties. Updated daily with due dates and links to the official solicitations.",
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
                                   f"{len(pb)} open government bids, RFPs and RFQs in {name}, Texas. Updated daily with due dates and links to the official postings.",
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
                      f"{len(ab)} open bids, RFPs and RFQs from {name}. Due dates and links to the official postings, updated daily.",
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
        desc = re.sub(r"\s+", " ", b.get("description") or "").strip()
        desc_html = f'<h2>Description</h2><div class="desc">{E(desc)}</div>' if desc and desc.lower() != b["_title"].lower() else ""
        url = b.get("url") or ""
        official = f'<p><a class="btn" href="{E(url)}" rel="nofollow noopener" target="_blank">View the official solicitation</a></p>' if url.startswith("http") else ""
        body = f"""<h1>{E(b["_title"])}</h1>
<div class="layout"><main>
<dl class="facts">{"".join(f"<dt>{k}</dt><dd>{v}</dd>" for k, v in facts)}</dl>
{official}{desc_html}
<p class="note">Bid documents, addenda and the exact deadline are on the agency's site. Check there before you bid.</p>
{"<h2>Similar open bids</h2>" + bid_list(related, now) if related else ""}
</main>{side(trade)}</div>"""
        due_s = b["_due"].strftime("%b %-d, %Y")
        where = f" in {b['_place']}" if b["_place"] else ""
        p = f"/texas/bid/{b['id']}/"
        write(p, page(p, f"{b['_title'][:70]} | {b['_agency'][:40]} | Turas",
                      f"{b['_agency']} bid{where}: {b['_title'][:110]}. Due {due_s}. Details and link to the official solicitation.",
                      [("Home", "/"), ("Texas bids", "/texas/"), (b["_title"][:50], p)], body), 4)
        manifest[str(b["id"])] = {"title": b["_title"], "agency": b["_agency"], "trade": trade,
                                  "due": b["_due"].isoformat(), "closed": None}

    # closed bids: keep a noindex page for a while so old links and search results land somewhere useful
    for bid_id, info in old_manifest.items():
        if bid_id in manifest:
            continue
        closed = info.get("closed") or now.isoformat()
        if now - datetime.fromisoformat(closed) > timedelta(days=CLOSED_KEEP_DAYS):
            continue
        trade = info.get("trade")
        more = (f'<a href="/texas/{TRADE_SLUG[trade]}/">open {E(TRADE_NOUN[trade])} bids</a>' if trade in TRADE_SLUG
                else '<a href="/texas/">all open Texas bids</a>')
        p = f"/texas/bid/{bid_id}/"
        body = f"""<h1>{E(info["title"])}</h1><div class="layout"><main>
<p class="lead">This bid from {E(info["agency"])} has closed. See the {more} instead.</p></main>{side(trade)}</div>"""
        write(p, page(p, f"Closed: {info['title'][:70]} | Turas", f"This {info['agency']} bid has closed.",
                      [("Home", "/"), ("Texas bids", "/texas/"), ("Closed bid", p)], body, noindex=True))
        manifest[bid_id] = {**info, "closed": closed}
    manifest_path.write_text(json.dumps(manifest, indent=0, sort_keys=True))

    # sitemap and robots
    static = [("/", 10), ("/sample.html", 5), ("/bid-help/", 8)]
    lastmod = now.strftime("%Y-%m-%d")
    urls = "".join(f"<url><loc>{BASE}{p}</loc><lastmod>{lastmod}</lastmod><priority>{pri / 10:.1f}</priority></url>"
                   for p, pri in static + sorted(pages, key=lambda x: (-x[1], x[0])))
    (out / "sitemap.xml").write_text(f'<?xml version="1.0" encoding="UTF-8"?>\n'
                                     f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>\n')
    (out / "robots.txt").write_text(f"User-agent: *\nDisallow: /app/\nDisallow: /unsubscribe.html\n\nSitemap: {BASE}/sitemap.xml\n")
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
