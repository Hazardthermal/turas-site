// Turas subscriber portal. Static page: Supabase Auth (email link or code) + row-level security.
// Only the public publishable key is here; every table is protected by RLS in Supabase
// (migration "subscriber_portal"), and all writes go through the portal_* database functions.
const { createClient } = window.supabase; // vendored UMD build: app/supabase-2.120.1.js

const SUPABASE_URL = "https://vqdkpgkyxgvosmlwnwjd.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_9BtzgyhRbSPqet4JMxgdbg_T7vjn59-";
const sb = createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
  auth: { flowType: "implicit", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

const PAGE = 40;
const TZ = "America/Chicago";
// Trades and places come from /taxonomy.json (shared with the signup page and the Monday digest;
// source: Hazardthermal/claude digest/taxonomy.json). Loaded before the app starts.
const TAX = { cats: {}, catGroup: {}, groups: [], catAlias: {}, regions: {}, regionAlias: {}, places: {} };
async function loadTaxonomy() {
  const t = await (await fetch("/taxonomy.json", { cache: "no-cache" })).json();
  for (const c of t.categories) {
    TAX.cats[c.key] = c.label;
    let g = TAX.groups.find((x) => x.name === c.group);
    if (!g) TAX.groups.push((g = { name: c.group, keys: [] }));
    g.keys.push(c.key);
    TAX.catGroup[c.key] = TAX.groups.indexOf(g);      // picks the tag colour
  }
  TAX.catAlias = t.category_aliases || {};
  for (const r of t.regions) TAX.regions[r.key] = r.label;
  TAX.regionAlias = t.region_aliases || {};
  for (const r of t.regions) TAX.places["region:" + r.key] = r.label + " (region)";
  for (const c of t.counties) TAX.places["county:" + c.key] = c.label;
  for (const c of t.cities) TAX.places["city:" + c.key] = c.label;
}
// Old keys (signups before the taxonomy) map to their new keys.
const expandTrades = (list) => [...new Set((list || []).flatMap((k) => TAX.catAlias[k] || [k]).filter((k) => TAX.cats[k]))];
function expandPlaces(list) {
  const out = new Set();
  for (const t of list || []) {
    if (TAX.regionAlias[t]) TAX.regionAlias[t].forEach((r) => out.add("region:" + r));
    else out.add(t);
  }
  const places = [...out].filter((t) => TAX.places[t]);
  const all = out.has("all") || !places.length;
  return { all, statewide: out.has("statewide") || !places.length, federal: out.has("federal"), places };
}
// Saved keywords live in trades as "kw:carpet_tile"; excluded places live in regions as "not:county:harris".
// (portal_save_prefs only takes ^[a-z0-9_:-]+$ tokens, so no new columns are needed.) The Monday email reads both.
const kwToken = (s) => "kw:" + s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 57);
const myKeywords = (list) => (list || []).filter((t) => t.startsWith("kw:") && t.length > 3).map((t) => t.slice(3).replace(/_/g, " "));
const myExcludes = (list) => (list || []).filter((t) => t.startsWith("not:")).map((t) => t.slice(4)).filter((t) => TAX.places[t]);
// Words typed in the search box -> a Postgres full-text query: every word, each as a word start ("pave" finds "pavement").
const tsQuery = (s) => (s.toLowerCase().match(/[a-z0-9]+/g) || []).slice(0, 8).map((w) => w + ":*").join(" & ");
const placeByName = (name) => Object.entries(TAX.places).find(([k, v]) => !k.startsWith("region:") && v.toLowerCase() === name.trim().toLowerCase())?.[0] || "";
const placeOptions = () => Object.entries(TAX.places).filter(([k]) => !k.startsWith("region:")).map(([, v]) => `<option value="${esc(v)}">`).join("");
const catOptions = (sel) => TAX.groups.map((g) => `<optgroup label="${esc(g.name)}">${g.keys.map((k) =>
  `<option value="${esc(k)}"${k === sel ? " selected" : ""}>${esc(TAX.cats[k])}</option>`).join("")}</optgroup>`).join("");
const PRODUCTS = {
  tx_digest: { name: "Texas Bid Digest", price: "$29/mo", blurb: "Every open Texas bid for your trades, in one email each Monday, plus full search here." },
  surplus_alerts: { name: "Surplus deal alerts", price: "$19/mo", blurb: "Government surplus auctions closing soon across Texas: vehicles, equipment, computers and more." },
  early_warning: { name: "Early-warning contracts", price: "$19/mo add-on", blurb: "Public contracts ending in the next 15 months, who holds them now and what they're worth, so you're ready before the rebid." },
  niche_feed: { name: "Turas HVAC (nationwide)", price: "$29/mo", blurb: "Every open HVAC, refrigeration and boiler bid in the US, in its own section at the top of your Monday email. It doesn't use your trade or area picks." },
};
const EW_TRADES = {
  roofing: "Roofing", hvac: "HVAC", janitorial: "Janitorial and cleaning", landscaping: "Mowing and grounds", tree: "Tree work",
  paving: "Paving and concrete", "water-wastewater": "Water and wastewater", electrical: "Electrical", plumbing: "Plumbing",
  it: "IT and software", "vehicles-equipment": "Fleet parts and service", security: "Security", construction: "Construction",
  "engineering-design": "Engineering and design", fencing: "Fencing", demolition: "Demolition", painting: "Painting",
  "pest-control": "Pest control", "waste-recycling": "Waste and recycling", "uniforms-supplies": "Supplies",
  consulting: "Professional services",
};
const SURPLUS_CATS = ["Motor Pool", "Heavy Equipment", "Industrial Equipment", "Computers", "Electronics", "Office Equipment",
  "Furniture", "Medical", "Scrap", "Motor Pool Parts", "Building", "Sporting Goods", "Real Estate"];

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : null);
const like = (s) => s.replace(/[%_\\,()]/g, " ").trim();
// A row of buttons where one is picked, for short lists such as "Due within".
const seg = (name, map, sel, tones = {}) => `<div class="seg" role="radiogroup">${Object.entries(map).map(([k, v]) =>
  `<label class="${tones[k] || ""}"><input type="radio" name="${name}" value="${esc(k)}"${String(k) === String(sel) ? " checked" : ""}><span>${esc(v)}</span></label>`).join("")}</div>`;
const opts = (map, sel) => Object.entries(map).map(([k, v]) => `<option value="${esc(k)}"${k === sel ? " selected" : ""}>${esc(v)}</option>`).join("");
const money = (v) => (v == null || v === "" || Number(v) === 0 ? null : Number(v) >= 1e6 ? `$${(Number(v) / 1e6).toFixed(1)}M` : `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`);
const DAY = 864e5;
// Vendor names arrive in capitals; make them readable without breaking LLC, LP and the like.
const nice = (v) => (v && v === v.toUpperCase() ? v.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  .replace(/'S\b/g, "'s").replace(/\b(Llc|Lp|Ltd|Pllc|Inc|Usa|Ii|Iii|Hdr|Urs|Abm|Sue|Rl)\b/g, (m) => ({ Inc: "Inc", Ltd: "Ltd" }[m] || m.toUpperCase())) : v || "");
const TWO_WORD = /^(san|fort|el|corpus|college|round|sugar|league|grand|cedar|new|wichita|big|del|eagle|missouri|cedar|copperas|port|south|north|la|lake|mount|glenn|flower|farmers|white|forest|balch|university|highland|richland|texas|seguin|universal|pflugerville|harker)$/i;
const cityOf = (loc) => {
  const m = (loc || "").match(/^(.*?),\s*TX\b/);
  if (!m) return "";
  const w = m[1].trim().split(/[\s)]+/).filter(Boolean);
  const n = w.length >= 2 && TWO_WORD.test(w[w.length - 2]) ? 2 : 1;
  return w.slice(-n).join(" ");
};
function when(iso, withTime = true) {
  if (!iso) return "";
  const d = new Date(iso);
  const o = { timeZone: TZ, month: "short", day: "numeric", weekday: "short" };
  let s = d.toLocaleDateString("en-US", o);
  if (withTime) s += ", " + d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }) + " CT";
  return s;
}
function leftPill(iso) {
  if (!iso) return "";
  const days = (new Date(iso) - Date.now()) / DAY;
  if (days < 1) return `<span class="pill hot">Due ${Math.max(1, Math.round(days * 24))}h</span>`;
  const n = Math.ceil(days);
  return `<span class="pill ${n <= 3 ? "hot" : n <= 7 ? "warm" : ""}">${n} day${n === 1 ? "" : "s"} left</span>`;
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500);
}
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem("turas." + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem("turas." + k, JSON.stringify(v)),
};
function sourceLabel(src) {
  if (src === "esbd") return "Texas ESBD";
  if (src === "sam") return "SAM.gov";
  const [kind, name] = src.split(":");
  const pretty = { sanantonio: "San Antonio", austin: "Austin", arlingtontx: "Arlington", dallascityhall: "Dallas",
    fortworthtexas: "Fort Worth", harriscountytx: "Harris County", fortbendcountytx: "Fort Bend County", wilco: "Williamson County",
    midlandtexas: "Midland", mckinneytexas: "McKinney", friscotexas: "Frisco", brownsvilletx: "Brownsville" }[name] || name || src;
  return kind === "bonfire" ? `${pretty} (Bonfire)` : pretty;
}

// ---------- state ----------
const S = { session: null, subs: [], pilotOpen: false, billing: { mode: "off", has_stripe: false } };
const email = () => S.session?.user?.email || "";
const LIVE = ["pilot", "trialing", "active"]; // statuses with access (same rule as private.has_product)
const lapsed = (s) => !!s.current_period_end && new Date(s.current_period_end) < new Date(Date.now() - 3 * 864e5);
const has = (...p) => S.subs.some((s) => p.includes(s.product) && LIVE.includes(s.status) && !lapsed(s));

// ---------- billing (Stripe) ----------
// ?billing=test lets us try Stripe test mode on the live site without changing it for visitors.
const QS = new URLSearchParams(location.search);
if (QS.get("billing") === "test") sessionStorage.setItem("billing_test", "1");
const billingTest = () => sessionStorage.getItem("billing_test") === "1";
const billingOn = () => S.billing.mode === "live" || (S.billing.mode === "test" && billingTest());
const stripeBilled = (s) => !!s?.current_period_end && s.status !== "cancelled";
const day = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TZ });
const statusLabel = (s) => !s ? "" : ({ pilot: "Free pilot", pending: "Checkout not finished", paused: "Paused", cancelled: "Cancelled",
  past_due: "Payment failed", trialing: s.cancel_at_period_end ? `Free month, ends ${day(s.current_period_end)}` : "Free month",
  active: s.cancel_at_period_end ? `Ends ${day(s.current_period_end)}` : "Active" })[s.status] || s.status;
const planNote = (s, P) => {
  if (!P.price) return "";
  if (s?.status === "trialing" && s.current_period_end)
    return s.cancel_at_period_end ? `Cancelled. Access until ${day(s.current_period_end)}, no charge.`
      : `Free until ${day(s.current_period_end)}, then ${P.price}.`;
  if (stripeBilled(s)) return s.cancel_at_period_end ? `Cancelled. Access until ${day(s.current_period_end)}.`
      : s.status === "past_due" ? "Your last payment didn't go through. Update your card under Manage billing."
      : `${P.price}, renews ${day(s.current_period_end)}.`;
  if (s?.status === "active") return P.price;
  return billingOn() ? (S.billing.has_stripe ? P.price : `First month free, then ${P.price}`) : `Free during the pilot, then ${P.price}`;
};
async function billingCall(path, body) {
  const { data: { session } } = await sb.auth.getSession();
  const r = await fetch(`${SUPABASE_URL}/functions/v1/billing/${path}`, { method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token, "apikey": PUBLISHABLE_KEY },
    body: JSON.stringify(body || {}) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.url) throw new Error(data.error || r.status);
  location.href = data.url;
}
const buy = (product, btn) => { if (btn) btn.disabled = true;
  billingCall("checkout", { products: [product], billing_test: billingTest() })
    .catch(() => { if (btn) btn.disabled = false; toast("Couldn't open checkout. Please try again."); }); };
const manageBilling = (btn) => { if (btn) btn.disabled = true;
  billingCall("portal").catch(() => { if (btn) btn.disabled = false; toast("Couldn't open billing. Please try again."); }); };
const prefs = () => {
  const s = S.subs.find((x) => x.product === "tx_digest") || S.subs[0] || {};
  return { trades: s.trades || [], regions: s.regions || [], name: s.name || "", company: s.company || "" };
};

async function loadAccount() {
  const [{ data, error }, pilot, billing] = await Promise.all([
    sb.from("subscribers").select("id,product,email,name,company,trades,regions,status,created_at,unsubscribed_at,consent_at,current_period_end,cancel_at_period_end").order("created_at"),
    sb.rpc("portal_pilot_open"),
    sb.rpc("portal_billing"),
  ]);
  if (error) throw error;
  S.subs = data || [];
  S.billing = billing.data || { mode: "off", has_stripe: false };
  S.pilotOpen = pilot.data === true && !billingOn();
  $("#pilot-banner").hidden = !(S.pilotOpen && S.subs.some((s) => s.status === "pilot"));
}

// ---------- sign in ----------
function showLogin(errMsg) {
  $("#boot").hidden = true; $("#app").hidden = true; $("#login").hidden = false;
  $("#login-err").textContent = errMsg || "";
  if (QS.get("welcome")) $(".login-card p.muted").textContent =
    "You're in. Your free month has started. Sign in with the email you used at checkout to see your bids and settings.";
  $("#login-form").hidden = false; $("#code-form").hidden = true;
}
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.submitter || $("#login-form button");
  const addr = $("#login-email").value.trim().toLowerCase();
  btn.disabled = true; $("#login-err").textContent = "";
  const { error } = await sb.auth.signInWithOtp({
    email: addr, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true },
  });
  btn.disabled = false;
  if (error) {
    $("#login-err").textContent = /rate|seconds/i.test(error.message)
      ? "Please wait a minute before asking for another link." : "We couldn't send the email. Check the address and try again.";
    return;
  }
  $("#sent-note").textContent = `Check ${addr} for your sign-in link. It can take a minute; check spam too.`;
  $("#login-form").hidden = true; $("#code-form").hidden = false; $("#login-code").focus();
});
$("#code-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const token = $("#login-code").value.trim();
  const { error } = await sb.auth.verifyOtp({ email: $("#login-email").value.trim().toLowerCase(), token, type: "email" });
  if (error) $("#login-err").textContent = "That code didn't work. It may have expired; ask for a new link.";
});
$("#login-back").addEventListener("click", () => showLogin());
$("#signout").addEventListener("click", async () => { await sb.auth.signOut(); location.hash = ""; });   // top right of every page

// ---------- router ----------
const VIEWS = { bids: viewBids, jobs: viewJobs, surplus: viewSurplus, early: viewEarly, account: viewAccount };
async function route() {
  if (!S.session) return;
  let tab = location.hash.replace(/^#/, "").split("?")[0];
  if (!VIEWS[tab]) tab = has("tx_digest", "niche_feed") ? "bids" : "account";
  if (MAP) { MAP.destroy(); MAP = null; }
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  window.scrollTo(0, 0);
  await VIEWS[tab]($("#view"));
}
window.addEventListener("hashchange", route);

async function enterApp() {
  $("#boot").hidden = false;
  try { await Promise.all([loadAccount(), TAX.groups.length ? null : loadTaxonomy()]); } catch (e) { console.error(e); return showLogin("Something went wrong loading your account. Please try again."); }
  $("#boot").hidden = true; $("#login").hidden = true; $("#app").hidden = false;
  if (/access_token|error_description/.test(location.hash)) history.replaceState(null, "", location.pathname + "#bids");
  route();
  // Back from Stripe Checkout: the webhook can take a few seconds to mark the free month as started.
  if (QS.get("welcome") && S.subs.some((s) => s.status === "pending"))
    setTimeout(async () => { await loadAccount().catch(() => {}); route(); }, 5000);
}

function locked(el, product, title, blurb) {
  const p = PRODUCTS[product];
  el.innerHTML = `<div class="locked"><h2>${esc(title)}</h2><p>${esc(blurb || p.blurb)}</p>
    ${billingOn()
      ? `<p>${esc(planNote(null, p))}.</p><button class="btn" id="buy">${S.billing.has_stripe ? "Add" : "Start free month of"} ${esc(p.name)}</button>`
      : S.pilotOpen
      ? `<p><b>Free during the pilot</b>, then ${esc(p.price)}. No card needed now; we'll ask before any charge.</p>
         <button class="btn" id="join">Add ${esc(p.name)}</button>`
      : `<p>${esc(p.price)}. Email <a href="mailto:digest@turasadventure.com">digest@turasadventure.com</a> to add it.</p>`}</div>`;
  $("#buy")?.addEventListener("click", (e) => buy(product, e.target));
  $("#join")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    const { error } = await sb.rpc("portal_join", { p_product: product });
    if (error) { e.target.disabled = false; return toast("Couldn't add it. Please try again."); }
    await loadAccount();
    if (!prefs().trades.length) { toast(`${p.name} added. Pick your trades so we know what to send.`); location.hash = "#account"; }
    else { toast(`${p.name} added.`); route(); }
  });
}

// ---------- Bids ----------
// The 3D map at the top is the same one as on the home page (assets/hero.js). Here it counts the
// subscriber's own matching bids, and clicking a place filters the list to it.
const slugify = (s) => String(s).toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70);
let MAP = null;                       // the running map, shut down whenever the view changes
let bidsRun = 0;
// A bid counts as new for three days after we first saw it. Bids found on the first day of collecting
// were already open before then, so they are backlog, not new (the Monday email does the same).
const NEW_DAYS = 3;
const BACKLOG_UNTIL = Date.parse("2026-12-18T18:42:00Z");
const newSince = () => Math.max(Date.now() - NEW_DAYS * DAY, BACKLOG_UNTIL);
const mapParts = {};                  // map code, outline and place coordinates, fetched once
function canDrawMap() {
  if (QS.get("hero") === "off") return false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: QS.get("hero") !== "on" });
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch { return false; }
}
const placeXY = () => (mapParts.xy ||= fetch("/assets/tx-places.json").then((r) => r.json()).catch(() => ({})));

async function viewBids(el) {
  if (!has("tx_digest", "niche_feed")) return locked(el, "tx_digest", "Search every open Texas bid");
  const p = prefs();
  const myTrades = expandTrades(p.trades);
  // Turas HVAC subscribers get a switch for the nationwide HVAC feed; it starts on when HVAC is all they have.
  const hvacSub = has("niche_feed"), hvacFirst = hvacSub && !has("tx_digest");
  const f = Object.assign({ q: "", trade: myTrades.length ? "mine" : "", region: "mine", place: "", agency: "", days: "60", fresh: false, hvac: hvacFirst },
    store.get("bidFilters", {}));
  if (!hvacSub) f.hvac = false;
  if (!["7", "14", "30", "60", "365"].includes(String(f.days))) f.days = "60";
  if (f.trade && f.trade !== "mine" && !TAX.cats[f.trade]) f.trade = "";
  if (f.place && !TAX.places[f.place]) f.place = "";
  const showMap = !store.get("mapHidden", false) && canDrawMap();
  let place = null;                   // { s, n, labels } once a place is picked on the map
  el.innerHTML = `
    <section class="mapcard" id="bmap"${showMap ? "" : " hidden"}>
      <div class="hero-map"></div>
      <nav class="hero-pins" aria-label="Open bids by place"></nav>
      <div class="mapcard-top">
        <div class="map-keep"><h1>Open bids</h1><p id="map-line">Finding your bids…</p></div>
        <button class="mapbtn map-keep" id="map-hide" type="button">Hide map</button>
      </div>
      <div class="mapcard-foot">
        <button class="btn map-keep" id="map-go" type="button">See the list</button>
        <button class="mapbtn map-keep" id="map-clear" type="button" hidden>Show all of Texas</button>
        <span class="map-hint map-keep">Click a light to see that place. Drag to turn the map.</span>
      </div>
    </section>
    <div class="head" id="bhead"${showMap ? " hidden" : ""}><div><h1>Open bids</h1><p class="muted small">Updated every morning from the Texas ESBD, city and county portals, and SAM.gov.</p></div>
      ${store.get("mapHidden", false) && canDrawMap() ? '<button class="btn ghost small" id="map-show" type="button">Show map</button>' : ""}</div>
    <form class="filters five" id="bf">
      <div class="search"><label for="f-q">Search for your scope</label><input id="f-q" type="search" placeholder="e.g. carpet, striping, backflow" value="${esc(f.q)}"></div>
      <div><label for="f-trade">Trade</label><select id="f-trade"><option value="">All trades</option>
        ${myTrades.length ? `<option value="mine"${f.trade === "mine" ? " selected" : ""}>My trades</option>` : ""}${catOptions(f.trade)}</select></div>
      <div><label for="f-region">Area</label><select id="f-region">
        <option value="mine"${f.region === "mine" ? " selected" : ""}>My areas</option><option value=""${f.region === "" ? " selected" : ""}>All of Texas</option>
        <optgroup label="Regions">${opts(Object.fromEntries(Object.entries(TAX.regions).map(([k, v]) => ["region:" + k, v])), f.region)}</optgroup><option value="us"${f.region === "us" ? " selected" : ""}>Federal &amp; other states</option></select></div>
      <div><label for="f-place">City or county</label><input id="f-place" type="search" list="f-place-list" placeholder="e.g. Bexar County" value="${esc(TAX.places[f.place] || "")}" autocomplete="off">
        <datalist id="f-place-list">${placeOptions()}</datalist></div>
      <div><label for="f-agency">Agency</label><input id="f-agency" type="search" placeholder="e.g. TxDOT" value="${esc(f.agency)}"></div>
      <div class="quick">
        <span class="qlabel">Due within</span>
        ${seg("f-days", { 7: "7 days", 14: "14 days", 30: "30 days", 60: "60 days", 365: "Any time" }, f.days, { 7: "hot", 14: "warm" })}
        <label class="switch"><input type="checkbox" id="f-new"${f.fresh ? " checked" : ""}><i></i><span>New only</span></label>
        ${hvacSub ? `<label class="switch gold"><input type="checkbox" id="f-hvac"${f.hvac ? " checked" : ""}><i></i><span>Turas HVAC, nationwide</span></label>` : ""}
        <button class="linkbtn" type="button" id="f-reset" hidden>Clear filters</button>
      </div>
    </form>
    <div class="chiprow" id="bchips"></div>
    <div class="kwsave" id="kwsave" hidden></div>
    <div class="count"><span id="bcount"></span><span id="bhint" class="small"></span></div>
    <div class="list" id="blist"></div><div class="more"><button class="btn ghost" id="bmore" hidden>Show more</button></div>`;
  const run = ++bidsRun;                // a slow answer that belongs to an earlier visit to this page is dropped
  let offset = 0, seq = 0, mapSeq = 0;
  const read = () => ({ q: $("#f-q").value, trade: $("#f-trade").value, region: $("#f-region").value, place: placeByName($("#f-place").value), agency: $("#f-agency").value,
    days: $("#bf").elements["f-days"].value || "60", fresh: $("#f-new").checked, hvac: !!$("#f-hvac")?.checked });
  // Every filter except the area, shared by the list and the map counts.
  function narrow(q, v) {
    const now = new Date();
    q = q.gte("due_at", now.toISOString()).lte("due_at", new Date(+now + Number(v.days) * DAY).toISOString());
    // A keyword search looks in every trade unless one trade is picked: a scope like "carpet" can be filed anywhere.
    const trades = v.hvac || (v.trade === "mine" && tsQuery(v.q)) ? [] : v.trade === "mine" ? expandTrades(prefs().trades) : TAX.cats[v.trade] ? [v.trade] : [];
    if (v.hvac) q = q.eq("niche", "hvac");        // the HVAC feed is every HVAC bid, whatever trades are picked
    if (trades.length) q = q.overlaps("trades", trades);
    if (tsQuery(v.q)) q = q.textSearch("search", tsQuery(v.q), { config: "english" });
    if (like(v.agency)) q = q.ilike("agency", `%${like(v.agency)}%`);
    // Places the subscriber never wants to see (Account > "Don't show me bids from"), except when they look one up.
    const ex = v.hvac ? [] : myExcludes(prefs().regions).filter((t) => t !== v.place);
    if (ex.length) q = q.not("regions", "ov", `{${ex.join(",")}}`);
    if (v.fresh) q = q.gte("first_seen_at", new Date(newSince()).toISOString());
    return q;
  }
  function drawChips(v) {
    const chip = (key, text, cls = "") => `<button type="button" class="tchip ${cls}${v.trade === key ? " on" : ""}" data-trade="${esc(key)}">${esc(text)}</button>`;
    const mine = myTrades.slice(0, 8);
    $("#bchips").innerHTML =
      (place ? `<span class="tchip place on">${esc(place.n)} <button type="button" id="place-x" aria-label="Show all of Texas again">×</button></span>` : "")
      + (mine.length && !v.hvac ? chip("mine", "All my trades") + mine.map((k) => chip(k, TAX.cats[k], "g" + TAX.catGroup[k])).join("") + chip("", "Every trade") : "");
    $("#f-trade").disabled = $("#f-region").disabled = $("#f-place").disabled = v.hvac;      // the HVAC feed ignores trade and area
    drawKwSave(v);
    const changed = v.q || v.agency || v.fresh || place || v.place || v.days !== "60" || v.region !== "mine" || v.trade !== (myTrades.length ? "mine" : "") || v.hvac !== hvacFirst;
    $("#f-reset").hidden = !changed;
  }
  // Offer to save what's in the search box, so the Monday email also brings bids that name it.
  function drawKwSave(v) {
    const box = $("#kwsave"), words = (v.q || "").trim().toLowerCase().replace(/\s+/g, " ");
    const tok = words ? kwToken(words) : "";
    if (!has("tx_digest") || v.hvac || tok.length < 5) { box.hidden = true; return; }
    const saved = prefs().trades.includes(tok);
    box.hidden = false;
    box.innerHTML = saved
      ? `<span class="small">Bids that mention <b>${esc(words)}</b> are in your Monday email.</span>`
      : `<span class="small">Want bids that mention <b>${esc(words)}</b> in your Monday email too, whatever trade they're filed under?</span>
         <button class="btn small ghost" type="button" id="kw-add">Add to my email</button>`;
    $("#kw-add")?.addEventListener("click", async (e) => {
      e.target.disabled = true;
      const p = prefs();
      const { error } = await sb.rpc("portal_save_prefs", { p_trades: [...p.trades, tok], p_regions: p.regions, p_name: p.name, p_company: p.company });
      if (error) { e.target.disabled = false; return toast("Couldn't save that. Please try again."); }
      await loadAccount(); toast(`Saved. Bids that mention "${words}" will be in your Monday email.`); drawKwSave(read());
    });
  }
  async function load(reset) {
    const my = ++seq;
    const v = read(); store.set("bidFilters", v);
    drawChips(v);
    if (reset) { offset = 0; $("#blist").innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>'; }
    let q = narrow(sb.from("bids")
      .select("id,source,title,agency,city,county,state,due_at,url,trades,regions,location_label,first_seen_at", { count: "exact" }), v)
      .order("due_at", { ascending: true }).range(offset, offset + PAGE - 1);
    const pr = prefs();
    let hint = "", where = "";
    if (place) { q = q.eq("state", "TX").in("location_label", place.labels); where = ` in ${esc(place.n)}`; }
    else if (v.place && !v.hvac) { q = q.eq("state", "TX").contains("regions", [v.place]); where = ` in ${esc(TAX.places[v.place])}`; }
    else if (v.hvac) { where = " across the US"; hint = "Every HVAC, refrigeration and boiler bid, whatever your trades and areas."; }
    else if (v.region === "us") { q = q.or("state.is.null,state.neq.TX"); where = " outside Texas"; }
    else {
      q = q.eq("state", "TX");
      const loc = expandPlaces(pr.regions);
      const regs = v.region === "mine" ? (loc.all ? [] : loc.places) : v.region && TAX.places[v.region] ? [v.region] : [];
      const withUnknown = v.region !== "mine" || loc.statewide;
      if (regs.length) {
        where = v.region === "mine" ? " in your areas" : ` in ${esc(TAX.places[v.region].replace(" (region)", ""))}`;
        q = q.or(`regions.ov.{${regs.join(",")}}${withUnknown ? ",regions.eq.{}" : ""}`);
        if (withUnknown) hint = "Includes statewide bids with no single location.";
      }
    }
    const { data, count, error } = await q;
    if (my !== seq || run !== bidsRun) return;
    if (error) { console.error(error); $("#blist").innerHTML = '<div class="empty">Couldn\'t load bids. Refresh to try again.</div>'; return; }
    if (reset) $("#blist").innerHTML = "";
    $("#bcount").innerHTML = `<b>${(count ?? 0).toLocaleString()}</b> open bid${count === 1 ? "" : "s"}${where}`;
    const nEx = v.hvac ? 0 : myExcludes(pr.regions).filter((t) => t !== v.place).length;
    if (tsQuery(v.q) && v.trade === "mine" && !v.hvac) hint = `Searching every trade for "${v.q.trim()}". ${hint}`.trim();
    $("#bhint").textContent = [hint, nEx ? `Hiding ${nEx} place${nEx === 1 ? "" : "s"} you chose not to see (change this under Account).` : ""].filter(Boolean).join(" ");
    if (!data.length && reset) $("#blist").innerHTML = '<div class="empty">No open bids match these filters. Try a wider area or a longer due date.</div>';
    $("#blist").insertAdjacentHTML("beforeend", data.map(bidRow).join(""));
    offset += data.length;
    $("#bmore").hidden = offset >= (count ?? 0);
  }

  // -- the map: one light per place, counted from the bids that match the filters above
  async function counts(v) {
    const xy = await placeXY();
    const rows = [];
    for (let from = 0; from < 3000; from += 1000) {      // the server hands back at most 1,000 rows a call
      const { data, error } = await narrow(sb.from("bids").select("location_label"), v).eq("state", "TX").order("id").range(from, from + 999);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 1000) break;
    }
    const by = new Map();
    for (const r of rows) {
      const s = r.location_label ? slugify(r.location_label) : "";
      if (!xy[s]) continue;
      const e = by.get(s) || { n: r.location_label, s, c: 0, x: xy[s][0], y: xy[s][1], labels: new Set() };
      e.c++; e.labels.add(r.location_label);
      by.set(s, e);
    }
    return { total: rows.length, places: [...by.values()].map((e) => ({ ...e, labels: [...e.labels] })) };
  }
  function mapLine(d) {
    const line = $("#map-line");
    if (!line) return;
    const n = (x) => `<b>${x.toLocaleString()}</b>`;
    line.innerHTML = place ? `${n(place.c)} open bid${place.c === 1 ? "" : "s"} in ${esc(place.n)}.`
      : d ? `${n(d.total)} open Texas bid${d.total === 1 ? "" : "s"}<span class="wide-only"> match${d.total === 1 ? "es" : ""} your filters,</span> in ${n(d.places.length)} place${d.places.length === 1 ? "" : "s"}.` : "";
    $("#map-clear").hidden = !place;
    $("#map-go").textContent = place ? `See ${place.c === 1 ? "the bid" : `the ${place.c} bids`}` : "See the list";
  }
  function pickPlace(pl) {
    place = pl && (!place || place.s !== pl.s) ? pl : null;       // clicking the same place again lets go of it
    mapLine(lastCounts);
    MAP?.select(place ? place.s : null);
    load(true);
    if (place) $("#bf").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }
  let lastCounts = null;
  async function refreshMap() {
    if (!showMap) return;
    const my = ++mapSeq;
    let d;
    try { d = await counts(read()); } catch (e) { console.error(e); return; }
    if (my !== mapSeq || run !== bidsRun) return;
    lastCounts = d;
    if (place) {                         // keep the picked place if it still has bids under the new filters
      const still = d.places.find((x) => x.s === place.s);
      if (still) place = still; else { place = null; load(true); }
    }
    mapLine(d);
    if (MAP) { MAP.update(d); MAP.select(place ? place.s : null); return; }
    if (mapParts.failed) return;
    try {
      mapParts.mod ||= import("/assets/hero.js");
      mapParts.geo ||= fetch("/assets/texas-geo.json").then((r) => r.json());
      const host = $("#bmap");
      const map = await (await mapParts.mod).mount(host, {
        geo: mapParts.geo, data: d, layout: "center", pad: host.clientWidth < 620 ? { top: 96, bottom: 44 } : { top: 44, bottom: 30 },
        force: QS.get("hero") === "on", calm: matchMedia("(prefers-reduced-motion: reduce)").matches,
        onPick: pickPlace,
      });
      if (!map) throw new Error("no map");
      if (run !== bidsRun || MAP) return map.destroy();      // the view changed while it loaded
      MAP = map;
      if (lastCounts !== d) MAP.update(lastCounts);
      MAP.select(place ? place.s : null);
    } catch (e) {                        // no 3D on this device: the list below works on its own
      mapParts.failed = true;
      $("#bmap").hidden = true; $("#bhead").hidden = false;
    }
  }

  let timer;
  const quick = (t) => t.tagName === "SELECT" || t.type === "radio" || t.type === "checkbox";
  $("#bf").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => { load(true); refreshMap(); }, quick(e.target) ? 0 : 350); });
  $("#bf").addEventListener("submit", (e) => { e.preventDefault(); load(true); refreshMap(); });
  $("#bmore").addEventListener("click", () => load(false));
  $("#f-reset").addEventListener("click", () => {
    $("#f-q").value = ""; $("#f-agency").value = ""; $("#f-place").value = ""; $("#f-new").checked = false;
    if ($("#f-hvac")) $("#f-hvac").checked = hvacFirst;
    $("#f-trade").value = myTrades.length ? "mine" : ""; $("#f-region").value = "mine";
    $("#bf").elements["f-days"].value = "60";
    place = null;
    load(true); refreshMap();
  });
  // trade chips above the list, and the trade tags on each bid, set the Trade box
  const setTrade = (key) => { if ($("#f-hvac")) $("#f-hvac").checked = false; $("#f-trade").value = key; load(true); refreshMap(); };
  $("#bchips").addEventListener("click", (e) => {
    if (e.target.id === "place-x") return pickPlace(null);
    const b = e.target.closest("[data-trade]");
    if (b) setTrade(b.dataset.trade);
  });
  $("#blist").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-trade]");
    if (b) { setTrade(b.dataset.trade); $("#bf").scrollIntoView({ block: "start" }); }
  });
  $("#map-go").addEventListener("click", () => $("#bf").scrollIntoView({ behavior: "smooth", block: "start" }));
  $("#map-clear").addEventListener("click", () => pickPlace(null));
  $("#map-hide").addEventListener("click", () => { store.set("mapHidden", true); route(); });
  $("#map-show")?.addEventListener("click", () => { store.set("mapHidden", false); route(); });
  load(true);
  refreshMap();
}
function bidRow(b) {
  const url = safeUrl(b.url);
  const isNew = b.first_seen_at && new Date(b.first_seen_at) >= newSince();
  const loc = b.location_label || (b.state && b.state !== "TX" ? b.state : "");
  const days = (new Date(b.due_at) - Date.now()) / DAY;
  return `<article class="item ${days <= 3 ? "hot" : days <= 7 ? "warm" : ""}"><div>
      <h3>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(b.title)}</a>` : esc(b.title)}</h3>
      <div class="meta"><span>${esc((b.agency || "Agency not listed").replace(/\s+-\s+\d+$/, ""))}</span>${loc ? `<span>${esc(loc)}</span>` : ""}${sourceLabel(b.source).startsWith(loc || "\u0000") ? "" : `<span>${esc(sourceLabel(b.source))}</span>`}</div>
      <div>${isNew ? '<span class="pill new">New</span>' : ""}${(b.trades || []).filter((t) => TAX.cats[t]).map((t) =>
        `<button type="button" class="pill g${TAX.catGroup[t]}" data-trade="${esc(t)}" title="Show only ${esc(TAX.cats[t])}">${esc(TAX.cats[t])}</button>`).join("")}</div>
    </div><div class="side"><div class="due">Due ${esc(when(b.due_at))}</div>${leftPill(b.due_at)}
      ${url ? `<a class="btn small view" href="${esc(url)}" target="_blank" rel="noopener">View bid</a>` : ""}
      <a class="wrongtrade" href="${esc(wrongTradeMail(b))}">Wrong trade?</a></div></article>`;
}
// Lets a subscriber flag a bid filed under the wrong trade; it lands in the shared support inbox.
function wrongTradeMail(b) {
  const now = (b.trades || []).map((t) => TAX.cats[t]).filter(Boolean).join(", ") || "none";
  const body = `Bid: ${b.title}\nBid number in Turas: ${b.id}\nFiled under: ${now}\nIt should be: \n`;
  return `mailto:turassupport@turasadventure.com?subject=${encodeURIComponent("Wrong trade on a bid")}&body=${encodeURIComponent(body)}`;
}

// ---------- Jobs posted on Turas ----------
// People post these for free at /app/post/ (db/job_posts.sql). Any running service can see the open ones.
async function viewJobs(el) {
  if (!has(...Object.keys(PRODUCTS))) return locked(el, "tx_digest", "Jobs posted on Turas",
    "People and businesses post work here that they need done, with who to contact. Every Turas service includes it. The Texas Bid Digest also gives you every open Texas bid for your trades.");
  const p = prefs();
  const myTrades = expandTrades(p.trades), loc = expandPlaces(p.regions);
  const f = Object.assign({ q: "", trade: "", region: "" }, store.get("jobFilters", {}));
  if (f.trade && !(f.trade === "mine" && myTrades.length) && f.trade !== "other" && !TAX.cats[f.trade]) f.trade = "";
  if (f.region && !(f.region === "mine" && !loc.all) && !TAX.places[f.region]) f.region = "";
  el.innerHTML = `
    <div class="head"><div><h1>Jobs posted on Turas</h1><p class="muted small">Work posted here by the people who need it done. Contact them directly. Newest first.</p></div>
      <a class="btn ghost small" href="post/">Post a job</a></div>
    <form class="filters jobs" id="jf">
      <div class="search"><label for="j-q">Search</label><input id="j-q" type="search" placeholder="e.g. fence, remodel, mowing" value="${esc(f.q)}"></div>
      <div><label for="j-trade">Trade</label><select id="j-trade"><option value="">All trades</option>
        ${myTrades.length ? `<option value="mine"${f.trade === "mine" ? " selected" : ""}>My trades</option>` : ""}${catOptions(f.trade)}<option value="other"${f.trade === "other" ? " selected" : ""}>Something else</option></select></div>
      <div><label for="j-region">Area</label><select id="j-region"><option value="">All of Texas</option>
        ${loc.all ? "" : `<option value="mine"${f.region === "mine" ? " selected" : ""}>My areas</option>`}
        ${opts(Object.fromEntries(Object.entries(TAX.regions).map(([k, v]) => ["region:" + k, v])), f.region)}</select></div>
    </form>
    <div class="count"><span id="jcount"></span></div><div class="list" id="jlist"></div>
    <div class="more"><button class="btn ghost" id="jmore" hidden>Show more</button></div>
    <p class="small muted">We don't check who posts or what they say. Agree the price, scope and payment in writing before you start.</p>`;
  let offset = 0, seq = 0;
  async function load(reset) {
    const my = ++seq;
    const v = { q: $("#j-q").value, trade: $("#j-trade").value, region: $("#j-region").value };
    store.set("jobFilters", v);
    if (reset) { offset = 0; $("#jlist").innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>'; }
    let q = sb.from("job_posts").select("id,title,description,trades,location_label,budget,timing,closes_on,contact_name,contact_company,contact_email,contact_phone,created_at", { count: "exact" })
      .order("created_at", { ascending: false }).order("id").range(offset, offset + PAGE - 1);
    if (like(v.q)) q = q.or(`title.ilike.%${like(v.q)}%,description.ilike.%${like(v.q)}%`);
    if (v.trade) q = q.overlaps("trades", v.trade === "mine" ? myTrades : [v.trade]);
    if (v.region) q = q.overlaps("regions", v.region === "mine" ? loc.places : [v.region]);
    const { data, count, error } = await q;
    if (my !== seq || !$("#jlist")) return;
    if (error) { console.error(error); $("#jlist").innerHTML = '<div class="empty">Couldn\'t load jobs. Refresh to try again.</div>'; return; }
    const filtered = v.q || v.trade || v.region;
    if (reset) $("#jlist").innerHTML = data.length ? "" : `<div class="empty">${filtered ? "No posted jobs match. Try all trades or all of Texas."
      : "No jobs are posted right now. New ones show up here as soon as someone posts them."}</div>`;
    $("#jcount").innerHTML = count ? `<b>${count.toLocaleString()}</b> open job${count === 1 ? "" : "s"}` : "";
    $("#jlist").insertAdjacentHTML("beforeend", data.map(jobRow).join(""));
    offset += data.length;
    $("#jmore").hidden = offset >= (count ?? 0);
  }
  let timer;
  $("#jf").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => load(true), e.target.tagName === "SELECT" ? 0 : 350); });
  $("#jf").addEventListener("submit", (e) => { e.preventDefault(); load(true); });
  $("#jmore").addEventListener("click", () => load(false));
  load(true);
}
function jobRow(j) {
  const isNew = Date.now() - new Date(j.created_at) < NEW_DAYS * DAY;
  const dateOf = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TZ });
  const mail = `mailto:${encodeURIComponent(j.contact_email).replace(/%40/g, "@")}?subject=${encodeURIComponent("Your job on Turas: " + j.title)}`;
  const report = `mailto:turassupport@turasadventure.com?subject=${encodeURIComponent("Problem with a posted job")}&body=${encodeURIComponent(`Job: ${j.title}\nJob number in Turas: ${j.id}\nWhat's wrong: \n`)}`;
  const tel = (j.contact_phone || "").replace(/[^0-9+]/g, "");
  return `<article class="item"><div>
      <h3>${esc(j.title)}</h3>
      <div class="meta"><span>${esc(j.location_label)}</span><span>Posted ${esc(dateOf(new Date(j.created_at)))}</span><span>Open until ${esc(dateOf(new Date(j.closes_on + "T18:00:00Z")))}</span></div>
      <p class="jobtext">${esc(j.description)}</p>
      ${j.budget ? `<p class="jobfacts"><b>Budget:</b> ${esc(j.budget)}</p>` : ""}${j.timing ? `<p class="jobfacts"><b>Needed:</b> ${esc(j.timing)}</p>` : ""}
      <div>${isNew ? '<span class="pill new">New</span>' : ""}${(j.trades || []).map((t) => TAX.cats[t] ? `<span class="pill g${TAX.catGroup[t]}">${esc(TAX.cats[t])}</span>` : "").join("")}</div>
    </div><div class="side"><div class="jobwho"><b>${esc(j.contact_name)}</b>${esc(j.contact_company || "")}</div>
      ${j.contact_phone ? `<div class="small">${tel.length >= 7 ? `<a href="tel:${esc(tel)}">${esc(j.contact_phone)}</a>` : esc(j.contact_phone)}</div>` : ""}
      <div class="small jobwho">${esc(j.contact_email)}</div>
      <a class="btn small view" href="${esc(mail)}">Email them</a>
      <a class="wrongtrade" href="${esc(report)}">Report this job</a></div></article>`;
}

// ---------- Surplus ----------
async function viewSurplus(el) {
  if (!has("surplus_alerts")) return locked(el, "surplus_alerts", "Government surplus deals");
  const f = Object.assign({ q: "", cat: "", loc: "", days: "7" }, store.get("surplusFilters", {}));
  if (!["1", "3", "7", "30"].includes(String(f.days))) f.days = "7";
  el.innerHTML = `
    <div class="head"><div><h1>Surplus auctions</h1><p class="muted small">Texas government surplus closing soon, from Public Surplus. Bid on the auction site.</p></div></div>
    <form class="filters" id="sf">
      <div class="search wide"><label for="s-q">Search</label><input id="s-q" type="search" placeholder="e.g. F-150, mower, laptop" value="${esc(f.q)}"></div>
      <div><label for="s-cat">Category</label><select id="s-cat"><option value="">All categories</option>${opts(Object.fromEntries(SURPLUS_CATS.map((c) => [c, c])), f.cat)}</select></div>
      <div><label for="s-loc">Location</label><input id="s-loc" type="search" placeholder="e.g. Houston" value="${esc(f.loc)}"></div>
      <div class="quick"><span class="qlabel">Closing within</span>
        ${seg("s-days", { 1: "24 hours", 3: "3 days", 7: "7 days", 30: "30 days" }, f.days, { 1: "hot", 3: "warm" })}</div>
    </form>
    <div class="count"><span id="scount"></span></div><div class="list" id="slist"></div>
    <div class="more"><button class="btn ghost" id="smore" hidden>Show more</button></div>`;
  let offset = 0, seq = 0;
  async function load(reset) {
    const my = ++seq;
    const v = { q: $("#s-q").value, cat: $("#s-cat").value, loc: $("#s-loc").value, days: $("#sf").elements["s-days"].value || "7" };
    store.set("surplusFilters", v);
    if (reset) { offset = 0; $("#slist").innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>'; }
    const now = new Date();
    let q = sb.from("surplus_lots").select("id,title,seller_agency,location,category,current_bid,closes_at,url,est_resale_low,est_resale_high", { count: "exact" })
      .gte("closes_at", now.toISOString()).lte("closes_at", new Date(+now + Number(v.days) * DAY).toISOString())
      .order("closes_at", { ascending: true }).range(offset, offset + PAGE - 1);
    if (v.cat) q = q.eq("category", v.cat);
    if (like(v.q)) q = q.ilike("title", `%${like(v.q)}%`);
    if (like(v.loc)) q = q.ilike("location", `%${like(v.loc)}%`);
    const { data, count, error } = await q;
    if (my !== seq) return;
    if (error) { $("#slist").innerHTML = '<div class="empty">Couldn\'t load auctions. Refresh to try again.</div>'; return; }
    if (reset) $("#slist").innerHTML = data.length ? "" : '<div class="empty">Nothing closing in that window. Try a longer window or another category.</div>';
    $("#scount").textContent = `${(count ?? 0).toLocaleString()} auction${count === 1 ? "" : "s"}`;
    $("#slist").insertAdjacentHTML("beforeend", data.map((s) => {
      const url = safeUrl(s.url);
      const loc = cityOf(s.location);
      const est = s.est_resale_low && s.est_resale_high ? `<div class="small muted">Resale est. ${money(s.est_resale_low)}–${money(s.est_resale_high)}</div>` : "";
      return `<article class="item"><div>
          <h3>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(s.title)}</a>` : esc(s.title)}</h3>
          <div class="meta"><span>${esc(s.seller_agency || "")}</span>${loc ? `<span title="${esc(s.location)}">${esc(loc)}, TX</span>` : ""}</div>
          <div>${s.category ? `<span class="pill">${esc(s.category)}</span>` : ""}</div>
        </div><div class="side"><div class="money">${money(s.current_bid) || "No bids yet"}</div>${est}
          <div class="small">Closes ${esc(when(s.closes_at))}</div>
          ${url ? `<a class="btn small view" href="${esc(url)}" target="_blank" rel="noopener">View auction</a>` : ""}</div></article>`;
    }).join(""));
    offset += data.length;
    $("#smore").hidden = offset >= (count ?? 0);
  }
  let timer;
  $("#sf").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => load(true), e.target.tagName === "SELECT" || e.target.type === "radio" ? 0 : 350); });
  $("#sf").addEventListener("submit", (e) => { e.preventDefault(); load(true); });
  $("#smore").addEventListener("click", () => load(false));
  load(true);
}

// ---------- Early warning ----------
async function viewEarly(el) {
  if (!has("early_warning")) return locked(el, "early_warning", "See contracts before they're rebid");
  const f = Object.assign({ q: "", agency: "", trade: "", months: "15" }, store.get("ewFilters", {}));
  if (!["4", "9", "15"].includes(String(f.months))) f.months = "15";
  el.innerHTML = `
    <div class="head"><div><h1>Contracts coming up for rebid</h1>
      <p class="muted small">State agency and city contracts ending soon, who holds them and what they're worth. The replacement is usually advertised 3 to 5 months before the end date.</p></div></div>
    <form class="filters three" id="ef">
      <div class="search"><label for="e-q">Search contracts</label><input id="e-q" type="search" placeholder="e.g. mowing, janitorial, HVAC" value="${esc(f.q)}"></div>
      <div><label for="e-agency">Agency or city</label><input id="e-agency" type="search" placeholder="e.g. TxDOT, Austin" value="${esc(f.agency)}"></div>
      <div><label for="e-trade">Trade</label><select id="e-trade"><option value="">All trades</option>${opts(EW_TRADES, f.trade)}</select></div>
      <div class="quick"><span class="qlabel">Ending within</span>
        ${seg("e-months", { 4: "4 months", 9: "9 months", 15: "15 months" }, f.months, { 4: "hot", 9: "warm" })}</div>
    </form>
    <div class="count"><span id="ecount"></span></div><div class="list" id="elist"></div>
    <div class="more"><button class="btn ghost" id="emore" hidden>Show more</button></div>
    <p class="small muted">End dates can change if a contract is extended. Informational only; confirm details with the agency before bidding.</p>`;
  const EPAGE = 150;
  let offset = 0, seq = 0, groups = new Map();
  async function load(reset) {
    const my = ++seq;
    const v = { q: $("#e-q").value, agency: $("#e-agency").value, trade: $("#e-trade").value, months: $("#ef").elements["e-months"].value || "15" };
    store.set("ewFilters", v);
    if (reset) { offset = 0; groups = new Map(); $("#elist").innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>'; }
    const today = new Date().toISOString().slice(0, 10);
    const cutoff = new Date(Date.now() + Number(v.months) * 30.5 * DAY).toISOString().slice(0, 10);
    let q = sb.from("early_signals").select("agency,city,title,vendor,amount,trades,matter_file,url,raw", { count: "exact" })
      .eq("signal_type", "expiring").gte("raw->>ends", today).lte("raw->>ends", cutoff)
      .order("raw->>ends", { ascending: true }).order("id", { ascending: true }).range(offset, offset + EPAGE - 1);
    if (like(v.q)) q = q.ilike("title", `%${like(v.q)}%`);
    if (like(v.agency)) q = q.or(`agency.ilike.%${like(v.agency)}%,city.ilike.%${like(v.agency)}%`);
    if (EW_TRADES[v.trade]) q = q.contains("trades", [v.trade]);
    const { data, count, error } = await q;
    if (my !== seq) return;
    if (error) { console.error(error); $("#elist").innerHTML = '<div class="empty">Couldn\'t load contracts. Refresh to try again.</div>'; return; }
    for (const r of data) {
      const key = `${r.agency}|${r.matter_file || r.title}`;
      const g = groups.get(key) || { ...r, ends: r.raw?.ends, vendors: [] };
      if (r.vendor && !g.vendors.includes(r.vendor)) g.vendors.push(r.vendor);
      groups.set(key, g);
    }
    offset += data.length;
    $("#ecount").textContent = `${groups.size.toLocaleString()} contract${groups.size === 1 ? "" : "s"} shown`
      + (count > offset ? ` · more to load` : "");
    $("#emore").hidden = offset >= (count ?? 0);
    $("#elist").innerHTML = groups.size ? [...groups.values()].map(ewRow).join("") : '<div class="empty">No contracts match. Try a wider window or all trades.</div>';
  }
  let timer;
  $("#ef").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => load(true), e.target.tagName === "SELECT" || e.target.type === "radio" ? 0 : 350); });
  $("#ef").addEventListener("submit", (e) => { e.preventDefault(); load(true); });
  $("#emore").addEventListener("click", () => load(false));
  load(true);
}
function ewRow(g) {
  const raw = g.raw || {};
  const url = safeUrl(g.url);
  const holders = g.vendors.length > 1 ? `${g.vendors.length} vendors (${g.vendors.map(nice).join(", ")})` : nice(g.vendors[0]) || "Holder not listed";
  const months = Math.max(0, Math.round((new Date(g.ends) - Date.now()) / (30.5 * DAY)));
  return `<article class="item"><div>
      <h3>${esc(nice(g.title))}</h3>
      <div class="meta"><span>${esc(g.agency || "")}</span><span>Held by ${esc(holders)}</span></div>
      <div class="small muted">${money(g.amount) ? `Authorized ${money(g.amount)}` : ""}${money(raw.spent_to_date) ? ` · spent ${money(raw.spent_to_date)} so far` : ""}${raw.solicitation ? ` · original solicitation ${esc(raw.solicitation)}` : ""}${url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener">source record</a>` : ""}</div>
      <div>${(g.trades || []).map((t) => `<span class="pill">${esc(EW_TRADES[t] || t)}</span>`).join("")}</div>
    </div><div class="side"><div class="due">Ends ${esc(new Date(g.ends + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }))}</div>
      <span class="pill ${months <= 4 ? "hot" : months <= 9 ? "warm" : ""}">${months <= 0 ? "This month" : `${months} mo`}</span></div></article>`;
}

// ---------- Account ----------
async function viewAccount(el) {
  const p = prefs();
  const myTrades = expandTrades(p.trades);
  const loc = expandPlaces(p.regions);
  const subOf = (k) => S.subs.find((s) => s.product === k);
  const shown = ["tx_digest", "niche_feed", "surplus_alerts", "early_warning"];
  // Monday email on or off. unsubscribed_at means "emails off" and nothing else: the unsubscribe link in the
  // email sets it, and this switch sets or clears it (portal_set_emails). It never cancels a service.
  // The senders also skip rows with no consent_at. That is how an account's email is held back on purpose
  // (a complimentary account Stuart has not said to email yet), and the switch can't undo it, so such an
  // account gets a line of text in place of a switch that would not tell the truth.
  const live = S.subs.filter((s) => LIVE.includes(s.status));
  const mailable = live.filter((s) => s.consent_at);
  const emailsOn = mailable.some((s) => !s.unsubscribed_at);
  el.innerHTML = `
    <div class="head"><div><h1>Your account</h1><p class="muted small">Signed in as ${esc(email())}</p></div></div>
    ${S.subs.length ? "" : `<div class="section"><h2>Welcome to Turas</h2><p>This email isn't subscribed to anything yet. ${billingOn() ? "Pick a service below to start your free month." : S.pilotOpen ? "Pick a service below to start your free pilot." : ""}</p>
      <p class="small" style="margin-bottom:0">Need work done instead? <a href="post/">Post a job for free</a>, or change the ones you've posted.</p></div>`}
    <div class="cards">${shown.map((k) => {
      const s = subOf(k); const on = s && LIVE.includes(s.status); const P = PRODUCTS[k];
      const status = statusLabel(s);
      return `<div class="card${k === "niche_feed" ? " premium" : ""}"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><h2>${esc(P.name)}</h2>
          ${status ? `<span class="status ${on ? "on" : "off"}">${status}</span>` : ""}</div>
        <p class="small muted">${esc(P.blurb)}</p>
        <p class="small">${esc(planNote(s, P))}</p>
        ${stripeBilled(s) ? `<button class="linkbtn" data-manage="${k}">${s.cancel_at_period_end ? "Renew" : "Manage billing or cancel"}</button>`
         : on ? `<button class="linkbtn danger" data-cancel="${k}">Cancel this service</button>`
         : billingOn() && P.price ? `<button class="btn small" data-buy="${k}">${S.billing.has_stripe ? "Add" : "Start free month"}</button>`
             : S.pilotOpen ? `<button class="btn small" data-join="${k}">${s ? "Turn back on" : "Add free"}</button>`
             : `<p class="small">Email <a href="mailto:digest@turasadventure.com">digest@turasadventure.com</a> to add this.</p>`}</div>`;
    }).join("")}</div>
    ${mailable.length ? `<div class="section" id="emails"><h2>Monday email</h2>
      <label class="switch"><input type="checkbox" id="f-emails"${emailsOn ? " checked" : ""}><i></i><span>Send me the Monday email</span></label>
      <p class="small muted">${emailsOn
        ? "Turning this off only stops the email. Your services stay on and you can still search everything here. It doesn't cancel anything."
        : "The email is off, so nothing is sent on Mondays. Your services are still on and you can search everything here. Turn it back on any time."}</p></div>`
      : live.length ? `<div class="section" id="emails"><h2>Monday email</h2>
      <p class="small" style="margin-bottom:0">The Monday email isn't turned on for this account, so nothing is sent. You can search everything here. If you'd like the email too, write to <a href="mailto:digest@turasadventure.com">digest@turasadventure.com</a>.</p></div>` : ""}
    ${S.subs.length ? `
    <form class="section" id="pf">
      <h2>Your trades and areas</h2>
      <p class="small muted">These pick the bids in your Monday digest and the "My trades" and "My areas" filters here.</p>
      <div class="row2"><div><label for="p-name">Name</label><input id="p-name" type="text" value="${esc(p.name)}" autocomplete="name"></div>
        <div><label for="p-company">Company</label><input id="p-company" type="text" value="${esc(p.company)}" autocomplete="organization"></div></div>
      <label>Trades</label>
      ${TAX.groups.map((g) => `<fieldset class="tgroup"><legend>${esc(g.name)}</legend><div class="checks">${g.keys.map((k) =>
        `<label><input type="checkbox" name="trades" value="${k}"${myTrades.includes(k) ? " checked" : ""}> ${esc(TAX.cats[k])}</label>`).join("")}</div></fieldset>`).join("")}
      <div class="checks" style="margin-top:6px"><label><input type="checkbox" name="trades" value="other"${p.trades.includes("other") ? " checked" : ""}> Something else (email us what)</label></div>
      <label>Where you work</label>
      <div class="checks" style="grid-template-columns:1fr">
        <label><input type="radio" name="where" value="all"${loc.all ? " checked" : ""}> Anywhere in Texas</label>
        <label><input type="radio" name="where" value="some"${loc.all ? "" : " checked"}> Only the places I pick</label></div>
      <div id="places"${loc.all ? " hidden" : ""}>
        <div class="checks" style="margin-top:10px">${Object.entries(TAX.regions).map(([k, v]) =>
          `<label><input type="checkbox" name="region" value="region:${k}"${loc.places.includes("region:" + k) ? " checked" : ""}> ${esc(v)}</label>`).join("")}</div>
        <label for="p-place">Add a county or city</label>
        <input id="p-place" list="place-list" placeholder="Start typing, e.g. Travis County or Waco" autocomplete="off">
        <datalist id="place-list">${Object.entries(TAX.places).filter(([k]) => !k.startsWith("region:")).map(([, v]) => `<option value="${esc(v)}">`).join("")}</datalist>
        <div id="chips"></div>
      </div>
      <div class="checks" style="grid-template-columns:1fr;margin-top:12px">
        <label><input type="checkbox" id="p-statewide"${loc.statewide ? " checked" : ""}> Also show statewide bids with no fixed location (most state agency bids)</label>
        <label><input type="checkbox" id="p-federal"${loc.federal ? " checked" : ""}> Include federal (SAM.gov) notices in Texas</label></div>
      <label for="p-skip">Don't show me bids from</label>
      <p class="small muted" style="margin:0 0 6px">For places you won't work, even if they're in an area you picked. They're left out of the Monday email and the bid list.</p>
      <input id="p-skip" list="skip-list" placeholder="Start typing, e.g. Harris County or El Paso" autocomplete="off">
      <datalist id="skip-list">${placeOptions()}</datalist>
      <div id="skipchips"></div>
      <label for="p-kw">Keywords</label>
      <p class="small muted" style="margin:0 0 6px">Bids that mention any of these come in your Monday email too, whatever trade they're filed under. Separate them with commas.</p>
      <input id="p-kw" type="text" placeholder="e.g. carpet, striping, backflow" value="${esc(myKeywords(p.trades).join(", "))}">
      <button class="btn navy" type="submit">Save preferences</button>
    </form>
    <div class="section"><h2>Billing</h2>
      ${S.billing.has_stripe
        ? `<p class="small">Update your card, see invoices or cancel. If you cancel, you keep access until the end of the month you've paid for (or your free month), and you won't be charged again.</p>
           <button class="btn ghost small" data-manage="all">Manage billing</button>`
        : `<p class="small">${S.subs.some((s) => s.status === "active") ? "Questions about your plan? Email digest@turasadventure.com." : "Nothing to pay during the pilot and no card on file. Nothing is charged unless you choose a paid plan."}</p>`}</div>
    ${S.subs.some((s) => LIVE.includes(s.status) && !stripeBilled(s)) ? `<div class="section"><h2>Stop everything</h2>
      <p class="small muted">Cancel every Turas service. You can turn services back on here any time during the pilot.</p>
      <button class="btn ghost small danger" id="cancel-all">Cancel all services</button></div>` : ""}` : ""}`;
  el.querySelectorAll("[data-buy]").forEach((b) => b.addEventListener("click", () => buy(b.dataset.buy, b)));
  el.querySelectorAll("[data-manage]").forEach((b) => b.addEventListener("click", () => manageBilling(b)));
  el.querySelectorAll("[data-join]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    const { error } = await sb.rpc("portal_join", { p_product: b.dataset.join });
    if (error) { b.disabled = false; return toast("Couldn't add it. Please try again."); }
    await loadAccount(); toast(`${PRODUCTS[b.dataset.join].name} is on.`); route();
  }));
  el.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", async () => {
    // "Unsubscribe" only means turning the emails off (the link in each email). This ends the service, so it says
    // cancel. The question avoids "Cancel ...?" because the box has its own Cancel button.
    if (!confirm(`End ${PRODUCTS[b.dataset.cancel].name}?${S.pilotOpen ? " You can turn it back on here during the pilot." : ""}`)) return;
    const { error } = await sb.rpc("portal_cancel", { p_product: b.dataset.cancel });
    if (error) return toast("Couldn't cancel it. Please try again.");
    await loadAccount(); toast("Cancelled."); route();
  }));
  $("#f-emails")?.addEventListener("change", async (e) => {
    const box = e.target, on = box.checked;
    box.disabled = true;
    const { error } = await sb.rpc("portal_set_emails", { p_on: on });
    if (error) { box.checked = !on; box.disabled = false; return toast("Couldn't save that. Please try again."); }
    await loadAccount(); toast(on ? "The Monday email is on." : "The Monday email is off. Your services are still on."); route();
  });
  $("#cancel-all")?.addEventListener("click", async () => {
    if (!confirm(`End every Turas service?${S.pilotOpen ? " You can turn them back on here during the pilot." : ""}`)) return;
    const { error } = await sb.rpc("portal_cancel", { p_product: null });
    if (error) return toast("Couldn't cancel them. Please try again.");
    await loadAccount(); toast("All your services are cancelled."); route();
  });
  const pf = $("#pf");
  const chips = new Set(loc.places.filter((t) => !t.startsWith("region:")));
  const drawChips = () => { if ($("#chips")) $("#chips").innerHTML = [...chips].map((t) =>
    `<span class="pill chip">${esc(TAX.places[t])} <button type="button" data-rm="${esc(t)}" aria-label="Remove ${esc(TAX.places[t])}">×</button></span>`).join(""); };
  drawChips();
  pf?.querySelectorAll("input[name=where]").forEach((r) => r.addEventListener("change", () => ($("#places").hidden = r.value === "all" && r.checked)));
  $("#p-place")?.addEventListener("change", (e) => {
    const hit = Object.entries(TAX.places).find(([k, v]) => !k.startsWith("region:") && v.toLowerCase() === e.target.value.trim().toLowerCase());
    if (hit) { chips.add(hit[0]); e.target.value = ""; drawChips(); }
  });
  $("#chips")?.addEventListener("click", (e) => { const t = e.target.dataset?.rm; if (t) { chips.delete(t); drawChips(); } });
  const skips = new Set(myExcludes(p.regions));
  const drawSkips = () => { if ($("#skipchips")) $("#skipchips").innerHTML = [...skips].map((t) =>
    `<span class="pill chip">${esc(TAX.places[t])} <button type="button" data-rm="${esc(t)}" aria-label="Show ${esc(TAX.places[t])} again">×</button></span>`).join(""); };
  drawSkips();
  $("#p-skip")?.addEventListener("change", (e) => {
    const hit = placeByName(e.target.value);
    if (hit) { skips.add(hit); e.target.value = ""; drawSkips(); }
  });
  $("#skipchips")?.addEventListener("click", (e) => { const t = e.target.dataset?.rm; if (t) { skips.delete(t); drawSkips(); } });
  pf?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const vals = (n) => [...pf.querySelectorAll(`input[name=${n}]:checked`)].map((i) => i.value);
    const placeTokens = () => {
      const some = pf.querySelector("input[name=where][value=some]").checked;
      const picked = some ? [...vals("region"), ...chips] : [];
      return [...(picked.length ? picked : ["all"]), ...($("#p-statewide").checked ? ["statewide"] : []), ...($("#p-federal").checked ? ["federal"] : [])];
    };
    const btn = pf.querySelector("button[type=submit]"); btn.disabled = true;
    const { error } = await sb.rpc("portal_save_prefs", {
      p_trades: [...vals("trades"), ...new Set($("#p-kw").value.split(",").map((w) => w.trim()).filter(Boolean).map(kwToken).filter((t) => t.length > 4))].slice(0, 60),
      p_regions: [...placeTokens(), ...[...skips].map((t) => "not:" + t)].slice(0, 60), p_name: $("#p-name").value, p_company: $("#p-company").value,
    });
    btn.disabled = false;
    if (error) return toast("Couldn't save. Please try again.");
    await loadAccount(); toast("Saved. Your next digest will use these.");
  });
}

// ---------- start ----------
const hashErr = new URLSearchParams(location.hash.slice(1)).get("error_description");
sb.auth.onAuthStateChange((event, session) => {
  const had = !!S.session;
  S.session = session;
  if (session && !had) setTimeout(enterApp, 0);
  if (!session && event === "SIGNED_OUT") { S.subs = []; showLogin(); }
});
const { data: { session } } = await sb.auth.getSession();
if (!session) showLogin(hashErr ? "That sign-in link has expired or was already used. Ask for a new one below." : "");
