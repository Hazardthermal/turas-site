"""Trade and location matching for Texas bids.

Copied from Hazardthermal/claude digest/weekly.py so the public pages group bids the same way
the Monday digest does. Keep the two in step when the keyword lists change.
"""
from __future__ import annotations

import re

TRADES = {
    "grounds": ("Mowing, grounds & landscaping",
                r"mowing|landscap|grounds?\s+(maint|keeping|services)|lawn|turf\b|irrigation|"
                r"right[- ]of[- ]way\s+maint|athletic field|sod\b"),
    "tree_vegetation": ("Tree & vegetation work",
                        r"\btree|trimming|\bbrush\b|vegetation|herbicide|stump|land clearing|mulch"),
    "litter_debris": ("Litter, debris & hauling",
                      r"litter|debris|\btrash|refuse|hauling|haul-?off|dumpster|roll-?off|waste (removal|collection|disposal)|"
                      r"clean-?up|street sweep|sweeping|illegal dump|recycl"),
    "janitorial": ("Janitorial & cleaning",
                   r"janitor|custodial|cleaning|pressure wash|power wash|window wash|carpet|floor care|"
                   r"hood (and duct )?clean|sanitiz|disinfect"),
    "construction_paving": ("Construction & paving",
                            r"paving|pavement|asphalt|concrete|sidewalk|construction|renovation|remodel|roof|demolition|"
                            r"striping|seal ?coat|crack seal|bridge|drainage|culvert|fence|fencing|excavat"),
    "mep": ("HVAC, plumbing & electrical",
            r"\bhvac|heating|air condition|plumb|electrical|electrician|mechanical|boiler|chiller|generator|"
            r"fire alarm|fire sprinkler|backflow|lighting|elevator"),
    "supplies_equipment": ("Supplies & equipment",
                           r"suppl(y|ies)|equipment|vehicle|truck|\bparts\b|furniture|uniform|tires?\b|"
                           r"chemicals?|tools?\b|purchase of|procurement of"),
    "it_professional": ("IT & professional services",
                        r"software|\bit\b services|information technology|consult|engineering services|"
                        r"\baudit|network|cyber|professional services|staffing|architect|appraisal|legal services"),
}
TRADE_RE = {k: re.compile(v[1], re.I) for k, v in TRADES.items()}
SHORT = {"grounds": "grounds", "tree_vegetation": "tree", "litter_debris": "litter & hauling",
         "janitorial": "janitorial", "construction_paving": "construction", "mep": "HVAC, plumbing & electrical",
         "supplies_equipment": "supplies & equipment", "it_professional": "IT & professional"}
# A title that names goods, not a service, is a purchase: show it under supplies only.
GOODS_RE = re.compile(r"\b(parts|supplies|items|equipment|mowers?|herbicides?|chemicals?|systems?|products?|"
                      r"vehicles?|trucks?|tractors?)\b", re.I)
SERVICE_RE = re.compile(r"\bservices?\b|maintenance|removal|cleaning|repair|installation|abatement|contract", re.I)
# Description matches that are known false friends for a trade.
NOT_TRADE = {
    "janitorial": re.compile(r"wastewater|sludge|lift station|manufactur|protective equipment", re.I),
    "litter_debris": re.compile(r"cloud|hazardous|chemo|medical|monitoring|housing unit", re.I),
}


REGIONS = {
    "dfw": ("Dallas–Fort Worth", "Dallas Tarrant Collin Denton Ellis Johnson Kaufman Parker Rockwall Wise Hunt Hood",
            "Dallas;Fort Worth;Arlington;Frisco;McKinney;Plano;Irving;Garland;Denton;Grand Prairie;Mesquite;Carrollton"),
    "houston": ("Houston / Gulf Coast", "Harris Fort Bend Montgomery Brazoria Galveston Waller Liberty Chambers Jefferson Matagorda Wharton",
                "Houston;Pasadena;Sugar Land;Pearland;League City;Baytown;Beaumont;Galveston;Conroe;Katy"),
    "central": ("Austin / Waco / Central", "Travis Williamson Hays Bastrop Caldwell McLennan Bell Coryell Brazos Burnet "
                "Milam Falls Hill Bosque Limestone Freestone Leon Robertson Lee Washington Burleson Lampasas Llano Blanco",
                "Austin;Round Rock;Georgetown;Waco;Temple;Killeen;College Station;Bryan;San Marcos;Pflugerville;Cedar Park;Brenham"),
    "san_antonio": ("San Antonio", "Bexar Comal Guadalupe Medina Kendall Wilson Atascosa Bandera Kerr",
                    "San Antonio;New Braunfels;Seguin;Schertz;Boerne"),
    "south": ("South Texas / RGV", "Cameron Hidalgo Webb Nueces Starr Willacy Kleberg San Patricio Maverick Val Verde Victoria "
              "Jim Wells Zapata Aransas Refugio Bee Calhoun",
              "Brownsville;McAllen;Edinburg;Harlingen;Laredo;Corpus Christi;Mission;Pharr;Victoria;Del Rio;Eagle Pass"),
    "east": ("East Texas", "Smith Gregg Harrison Angelina Nacogdoches Bowie Lamar Rusk Cherokee Henderson Anderson Van Zandt "
             "Wood Upshur Panola Titus Hopkins Walker Polk Orange Hardin",
             "Tyler;Longview;Texarkana;Lufkin;Nacogdoches;Marshall;Paris;Huntsville;Orange"),
    "west": ("West Texas / Panhandle", "Lubbock Potter Randall Midland Ector El Paso Tom Green Taylor Wichita Howard "
             "Hale Pecos Reeves Brewster Wilbarger Hockley",
             "Lubbock;Amarillo;Midland;Odessa;El Paso;San Angelo;Abilene;Wichita Falls;Big Spring"),
}
COUNTY_REGION = {c.lower(): r for r, (_, counties, _) in REGIONS.items()
                 for c in re.findall(r"El Paso|Fort Bend|Tom Green|Van Zandt|San Patricio|Val Verde|Jim Wells|[A-Z][a-z]+",
                                     counties)}
CITY_REGION = {c.lower(): r for r, (_, _, cities) in REGIONS.items() for c in cities.split(";")}
COUNTY_IN_TEXT = re.compile(r"\b(" + "|".join(sorted((re.escape(c) for c in COUNTY_REGION), key=len, reverse=True))
                            + r")\s+(co\b|co\.|county|counties)", re.I)


SOURCE_LABELS = {"esbd": "Texas ESBD (txsmartbuy.gov)", "sam": "SAM.gov"}


def source_label(src: str) -> str:
    if src in SOURCE_LABELS:
        return SOURCE_LABELS[src]
    kind, _, name = src.partition(":")
    pretty = {"sanantonio": "San Antonio", "austin": "Austin", "arlingtontx": "Arlington", "dallascityhall": "Dallas",
              "fortworthtexas": "Fort Worth", "harriscountytx": "Harris County", "fortbendcountytx": "Fort Bend County",
              "wilco": "Williamson County", "midlandtexas": "Midland", "mckinneytexas": "McKinney",
              "friscotexas": "Frisco", "brownsvilletx": "Brownsville", "amarillo": "Amarillo", "lubbock": "Lubbock",
              }.get(name, name)
    return f"{pretty} ({'Bonfire' if kind == 'bonfire' else 'city portal'})"



def bid_text(b: dict) -> str:
    raw = b.get("raw") or {}
    return " ".join(filter(None, [b.get("title"), b.get("description"), " ".join(b.get("category_codes") or []),
                                  raw.get("nigpCodes") if isinstance(raw, dict) else None]))


def bid_trades(b: dict) -> list[str]:
    title = b.get("title") or ""
    if GOODS_RE.search(title) and not SERVICE_RE.search(title):
        return ["supplies_equipment"]
    hits = [k for k, rx in TRADE_RE.items() if rx.search(title) and not (k in NOT_TRADE and NOT_TRADE[k].search(title))]
    if hits:
        return hits
    # No trade named in the title: fall back to the description and NIGP codes, but only
    # for a trade with at least two distinct keyword hits there.
    text = bid_text(b)
    scored = []
    for k, rx in TRADE_RE.items():
        if k in NOT_TRADE and NOT_TRADE[k].search(text):
            continue
        n = len({m.group(0).lower() for m in rx.finditer(text)})
        if n >= 2:
            scored.append((n, k))
    return [k for _, k in sorted(scored, reverse=True)]


def bid_location(b: dict) -> tuple[str | None, set[str]]:
    """(label shown to readers, set of region keys). Empty set = location unknown."""
    regions, label = set(), None
    if b.get("city"):
        label = b["city"]
        if r := CITY_REGION.get(b["city"].lower()):
            regions.add(r)
    if b.get("county"):
        c = b["county"].replace(" County", "")
        label = label or f"{c} County"
        if r := COUNTY_REGION.get(c.lower()):
            regions.add(r)
    if not regions:
        found = []
        for m in COUNTY_IN_TEXT.finditer(b.get("title") or ""):
            name = m.group(1).title()
            if name not in found:
                found.append(name)
            regions.add(COUNTY_REGION[m.group(1).lower()])
        if found:
            label = (", ".join(found[:-1]) + " and " + found[-1] if len(found) > 1 else found[0]) + \
                    (" counties" if len(found) > 1 else " County")
    return label, regions


def clean_agency(a: str | None) -> str:
    return re.sub(r"\s+-\s+\d+$", "", a or "").strip() or "Agency not listed"



SMALL = {"of", "and", "or", "the", "for", "to", "in", "on", "at", "a", "an", "by"}
KEEP_UPPER = {"TXDOT", "ISD", "HVAC", "RFP", "RFQ", "RFB", "ITB", "IFB", "IT", "TDCJ", "UT", "US", "FM", "SH", "IH",
              "CR", "ADA", "LED", "TPC", "FY"}


def nice_title(t: str) -> str:
    """TxDOT-style ALL CAPS titles in normal case; other titles untouched."""
    letters = [c for c in t if c.isalpha()]
    if not letters or sum(c.isupper() for c in letters) / len(letters) < 0.85:
        return t
    words = []
    for i, w in enumerate(t.split()):
        core = re.sub(r"[^A-Za-z]", "", w)
        if core.upper() in KEEP_UPPER or any(ch.isdigit() for ch in w):
            words.append(w)
        elif i and core.lower() in SMALL:
            words.append(w.lower())
        else:
            words.append(w.capitalize())
    return " ".join(words).replace("Co,", "Co.,")


