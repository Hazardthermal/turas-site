"""Trade and location matching for Texas bids.

Trades come from bids.trades, which Hazardthermal/claude scrapers/tag_bids.py fills with the same rules
as the Monday digest; this file only groups them into the 8 public trades. The location helpers are a
copy of digest/weekly.py's older rules, used when a bid has no stored location.
"""
from __future__ import annotations

import re

# The 8 trades on the public pages. Each groups the finer trades that Hazardthermal/claude
# digest/weekly.py stores in bids.trades (digest/taxonomy.json keys), so the public pages, the portal
# and the Monday email all file a bid the same way. Reshaped after contractor feedback (2026-12-19):
# mowing, landscaping and tree work are one trade; construction is split into "Construction / remodel"
# and "Concrete / paving / masonry".
TRADES = {
    "grounds": ("Mowing, landscaping & tree work", ["grounds", "tree_vegetation"]),
    "construction_remodel": ("Construction / remodel", ["construction_building", "painting_flooring", "roofing",
                                                         "building_maintenance", "fencing", "water_utilities"]),
    "concrete_paving": ("Concrete / paving / masonry", ["paving_concrete", "roads_bridges"]),
    "mep": ("HVAC, plumbing & electrical", ["hvac", "plumbing", "electrical", "fire_security_systems"]),
    "janitorial": ("Janitorial & cleaning", ["janitorial", "pest_control"]),
    "litter_debris": ("Litter, hauling & recycling", ["litter_debris", "waste_recycling", "hazmat_environmental"]),
    "supplies_equipment": ("Supplies & equipment", ["tools_equipment", "chemicals_materials", "furniture_office", "vehicles",
                                                    "uniforms_textiles", "food_catering", "traffic_signs", "medical_lab",
                                                    "rentals_travel", "vehicle_repair"]),
    "it_professional": ("IT & professional services", ["software_it", "computers_telecom", "engineering_architecture",
                                                       "consulting", "accounting_legal", "staffing", "training_education",
                                                       "marketing_printing"]),
}
PUBLIC_TRADE = {k: t for t, (_, keys) in TRADES.items() for k in keys}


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
    """Public trades for a bid, from the trades the daily tagging job stored (most likely first)."""
    out = []
    for k in b.get("trades") or []:
        t = PUBLIC_TRADE.get(k)
        if t and t not in out:
            out.append(t)
    return out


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


