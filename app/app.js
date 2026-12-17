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
const TAX = { cats: {}, groups: [], catAlias: {}, regions: {}, regionAlias: {}, places: {} };
async function loadTaxonomy() {
  const t = await (await fetch("/taxonomy.json", { cache: "no-cache" })).json();
  for (const c of t.categories) {
    TAX.cats[c.key] = c.label;
    let g = TAX.groups.find((x) => x.name === c.group);
    if (!g) TAX.groups.push((g = { name: c.group, keys: [] }));
    g.keys.push(c.key);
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
const catOptions = (sel) => TAX.groups.map((g) => `<optgroup label="${esc(g.name)}">${g.keys.map((k) =>
  `<option value="${esc(k)}"${k === sel ? " selected" : ""}>${esc(TAX.cats[k])}</option>`).join("")}</optgroup>`).join("");
const PRODUCTS = {
  tx_digest: { name: "Texas Bid Digest", price: "$29/mo", blurb: "Every open Texas bid for your trades, in one email each Monday, plus full search here." },
  surplus_alerts: { name: "Surplus deal alerts", price: "$19/mo", blurb: "Government surplus auctions closing soon across Texas: vehicles, equipment, computers and more." },
  early_warning: { name: "Early-warning contracts", price: "$19/mo add-on", blurb: "Public contracts ending in the next 15 months, who holds them now and what they're worth, so you're ready before the rebid." },
  niche_feed: { name: "National HVAC bid feed", price: "$29/mo", blurb: "HVAC, refrigeration and boiler bids from federal and large-city portals." },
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
    sb.from("subscribers").select("id,product,email,name,company,trades,regions,status,created_at,unsubscribed_at,current_period_end,cancel_at_period_end").order("created_at"),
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

// ---------- router ----------
const VIEWS = { bids: viewBids, surplus: viewSurplus, early: viewEarly, account: viewAccount };
async function route() {
  if (!S.session) return;
  let tab = location.hash.replace(/^#/, "").split("?")[0];
  if (!VIEWS[tab]) tab = has("tx_digest", "niche_feed") ? "bids" : "account";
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

function locked(el, product, title) {
  const p = PRODUCTS[product];
  el.innerHTML = `<div class="locked"><h2>${esc(title)}</h2><p>${esc(p.blurb)}</p>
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
async function viewBids(el) {
  if (!has("tx_digest", "niche_feed")) return locked(el, "tx_digest", "Search every open Texas bid");
  const p = prefs();
  const myTrades = expandTrades(p.trades);
  const f = Object.assign({ q: "", trade: myTrades.length ? "mine" : "", region: "mine", agency: "", days: "60" },
    store.get("bidFilters", {}));
  el.innerHTML = `
    <div class="head"><div><h1>Open bids</h1><p class="muted small">Updated every morning from the Texas ESBD, city and county portals, and SAM.gov.</p></div></div>
    <form class="filters" id="bf">
      <div class="search"><label for="f-q">Search titles</label><input id="f-q" type="search" placeholder="e.g. mowing, roof, generator" value="${esc(f.q)}"></div>
      <div><label for="f-trade">Trade</label><select id="f-trade"><option value="">All trades</option>
        ${myTrades.length ? `<option value="mine"${f.trade === "mine" ? " selected" : ""}>My trades</option>` : ""}${catOptions(f.trade)}</select></div>
      <div><label for="f-region">Area</label><select id="f-region">
        <option value="mine"${f.region === "mine" ? " selected" : ""}>My areas</option><option value=""${f.region === "" ? " selected" : ""}>All of Texas</option>
        <optgroup label="Regions">${opts(Object.fromEntries(Object.entries(TAX.regions).map(([k, v]) => ["region:" + k, v])), f.region)}</optgroup><option value="us"${f.region === "us" ? " selected" : ""}>Federal &amp; other states</option></select></div>
      <div><label for="f-agency">Agency</label><input id="f-agency" type="search" placeholder="e.g. TxDOT" value="${esc(f.agency)}"></div>
      <div><label for="f-days">Due within</label><select id="f-days">
        ${opts({ 7: "7 days", 14: "14 days", 30: "30 days", 60: "60 days", 365: "Any time" }, String(f.days))}</select></div>
    </form>
    <div class="count"><span id="bcount"></span><span id="bhint" class="small"></span></div>
    <div class="list" id="blist"></div><div class="more"><button class="btn ghost" id="bmore" hidden>Show more</button></div>`;
  let offset = 0, seq = 0;
  const read = () => ({ q: $("#f-q").value, trade: $("#f-trade").value, region: $("#f-region").value, agency: $("#f-agency").value, days: $("#f-days").value });
  async function load(reset) {
    const my = ++seq;
    const v = read(); store.set("bidFilters", v);
    if (reset) { offset = 0; $("#blist").innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>'; }
    const now = new Date();
    let q = sb.from("bids")
      .select("id,source,title,agency,city,county,state,due_at,url,trades,regions,location_label,first_seen_at", { count: "exact" })
      .gte("due_at", now.toISOString()).lte("due_at", new Date(+now + Number(v.days) * DAY).toISOString())
      .order("due_at", { ascending: true }).range(offset, offset + PAGE - 1);
    const pr = prefs();
    let hint = "";
    if (v.region === "us") q = q.or("state.is.null,state.neq.TX");
    else {
      q = q.eq("state", "TX");
      const loc = expandPlaces(pr.regions);
      const regs = v.region === "mine" ? (loc.all ? [] : loc.places) : v.region && TAX.places[v.region] ? [v.region] : [];
      const withUnknown = v.region !== "mine" || loc.statewide;
      if (regs.length) {
        q = q.or(`regions.ov.{${regs.join(",")}}${withUnknown ? ",regions.eq.{}" : ""}`);
        if (withUnknown) hint = "Includes statewide bids with no single location.";
      }
    }
    const trades = v.trade === "mine" ? expandTrades(pr.trades) : TAX.cats[v.trade] ? [v.trade] : [];
    if (trades.length) q = q.overlaps("trades", trades);
    if (like(v.q)) q = q.ilike("title", `%${like(v.q)}%`);
    if (like(v.agency)) q = q.ilike("agency", `%${like(v.agency)}%`);
    const { data, count, error } = await q;
    if (my !== seq) return;
    if (error) { console.error(error); $("#blist").innerHTML = '<div class="empty">Couldn\'t load bids. Refresh to try again.</div>'; return; }
    if (reset) $("#blist").innerHTML = "";
    $("#bcount").textContent = `${(count ?? 0).toLocaleString()} open bid${count === 1 ? "" : "s"}`;
    $("#bhint").textContent = hint;
    if (!data.length && reset) $("#blist").innerHTML = '<div class="empty">No open bids match these filters. Try a wider area or a longer due date.</div>';
    $("#blist").insertAdjacentHTML("beforeend", data.map(bidRow).join(""));
    offset += data.length;
    $("#bmore").hidden = offset >= (count ?? 0);
  }
  let timer;
  $("#bf").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => load(true), e.target.tagName === "SELECT" ? 0 : 350); });
  $("#bf").addEventListener("submit", (e) => { e.preventDefault(); load(true); });
  $("#bmore").addEventListener("click", () => load(false));
  load(true);
}
function bidRow(b) {
  const url = safeUrl(b.url);
  const isNew = b.first_seen_at && Date.now() - new Date(b.first_seen_at) < 3 * DAY;
  const loc = b.location_label || (b.state && b.state !== "TX" ? b.state : "");
  return `<article class="item"><div>
      <h3>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(b.title)}</a>` : esc(b.title)}</h3>
      <div class="meta"><span>${esc((b.agency || "Agency not listed").replace(/\s+-\s+\d+$/, ""))}</span>${loc ? `<span>${esc(loc)}</span>` : ""}${sourceLabel(b.source).startsWith(loc || "\u0000") ? "" : `<span>${esc(sourceLabel(b.source))}</span>`}</div>
      <div>${isNew ? '<span class="pill new">New</span>' : ""}${(b.trades || []).filter((t) => TAX.cats[t]).map((t) => `<span class="pill">${esc(TAX.cats[t])}</span>`).join("")}</div>
    </div><div class="side"><div class="due">Due ${esc(when(b.due_at))}</div>${leftPill(b.due_at)}</div></article>`;
}

// ---------- Surplus ----------
async function viewSurplus(el) {
  if (!has("surplus_alerts")) return locked(el, "surplus_alerts", "Government surplus deals");
  const f = Object.assign({ q: "", cat: "", loc: "", days: "7" }, store.get("surplusFilters", {}));
  el.innerHTML = `
    <div class="head"><div><h1>Surplus auctions</h1><p class="muted small">Texas government surplus closing soon, from Public Surplus. Bid on the auction site.</p></div></div>
    <form class="filters" id="sf">
      <div class="search wide"><label for="s-q">Search</label><input id="s-q" type="search" placeholder="e.g. F-150, mower, laptop" value="${esc(f.q)}"></div>
      <div><label for="s-cat">Category</label><select id="s-cat"><option value="">All categories</option>${opts(Object.fromEntries(SURPLUS_CATS.map((c) => [c, c])), f.cat)}</select></div>
      <div><label for="s-loc">Location</label><input id="s-loc" type="search" placeholder="e.g. Houston" value="${esc(f.loc)}"></div>
      <div><label for="s-days">Closing within</label><select id="s-days">${opts({ 1: "24 hours", 3: "3 days", 7: "7 days", 30: "30 days" }, String(f.days))}</select></div>
    </form>
    <div class="count"><span id="scount"></span></div><div class="list" id="slist"></div>
    <div class="more"><button class="btn ghost" id="smore" hidden>Show more</button></div>`;
  let offset = 0, seq = 0;
  async function load(reset) {
    const my = ++seq;
    const v = { q: $("#s-q").value, cat: $("#s-cat").value, loc: $("#s-loc").value, days: $("#s-days").value };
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
          <div class="small">Closes ${esc(when(s.closes_at))}</div></div></article>`;
    }).join(""));
    offset += data.length;
    $("#smore").hidden = offset >= (count ?? 0);
  }
  let timer;
  $("#sf").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => load(true), e.target.tagName === "SELECT" ? 0 : 350); });
  $("#sf").addEventListener("submit", (e) => { e.preventDefault(); load(true); });
  $("#smore").addEventListener("click", () => load(false));
  load(true);
}

// ---------- Early warning ----------
async function viewEarly(el) {
  if (!has("early_warning")) return locked(el, "early_warning", "See contracts before they're rebid");
  const f = Object.assign({ q: "", agency: "", trade: "", months: "15" }, store.get("ewFilters", {}));
  el.innerHTML = `
    <div class="head"><div><h1>Contracts coming up for rebid</h1>
      <p class="muted small">State agency and city contracts ending soon, who holds them and what they're worth. The replacement is usually advertised 3 to 5 months before the end date.</p></div></div>
    <form class="filters" id="ef" style="grid-template-columns:1.6fr 1.3fr 1.3fr 1fr">
      <div class="search"><label for="e-q">Search contracts</label><input id="e-q" type="search" placeholder="e.g. mowing, janitorial, HVAC" value="${esc(f.q)}"></div>
      <div><label for="e-agency">Agency or city</label><input id="e-agency" type="search" placeholder="e.g. TxDOT, Austin" value="${esc(f.agency)}"></div>
      <div><label for="e-trade">Trade</label><select id="e-trade"><option value="">All trades</option>${opts(EW_TRADES, f.trade)}</select></div>
      <div><label for="e-months">Ending within</label><select id="e-months">${opts({ 4: "4 months", 9: "9 months", 15: "15 months" }, String(f.months))}</select></div>
    </form>
    <div class="count"><span id="ecount"></span></div><div class="list" id="elist"></div>
    <div class="more"><button class="btn ghost" id="emore" hidden>Show more</button></div>
    <p class="small muted">End dates can change if a contract is extended. Informational only; confirm details with the agency before bidding.</p>`;
  const EPAGE = 150;
  let offset = 0, seq = 0, groups = new Map();
  async function load(reset) {
    const my = ++seq;
    const v = { q: $("#e-q").value, agency: $("#e-agency").value, trade: $("#e-trade").value, months: $("#e-months").value };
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
  $("#ef").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => load(true), e.target.tagName === "SELECT" ? 0 : 350); });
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
  const shown = ["tx_digest", "surplus_alerts", "early_warning", ...(subOf("niche_feed") ? ["niche_feed"] : [])];
  el.innerHTML = `
    <div class="head"><div><h1>Your account</h1><p class="muted small">Signed in as ${esc(email())}</p></div>
      <button class="btn ghost small" id="signout">Sign out</button></div>
    ${S.subs.length ? "" : `<div class="section"><h2>Welcome to Turas</h2><p>This email isn't subscribed to anything yet. ${billingOn() ? "Pick a service below to start your free month." : S.pilotOpen ? "Pick a service below to start your free pilot." : ""}</p></div>`}
    <div class="cards">${shown.map((k) => {
      const s = subOf(k); const on = s && LIVE.includes(s.status); const P = PRODUCTS[k];
      const status = statusLabel(s);
      return `<div class="card"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><h2>${esc(P.name)}</h2>
          ${status ? `<span class="status ${on ? "on" : "off"}">${status}</span>` : ""}</div>
        <p class="small muted">${esc(P.blurb)}</p>
        <p class="small">${esc(planNote(s, P))}</p>
        ${stripeBilled(s) ? `<button class="linkbtn" data-manage="${k}">${s.cancel_at_period_end ? "Renew" : "Manage billing or cancel"}</button>`
         : on ? `<button class="linkbtn danger" data-cancel="${k}">Unsubscribe</button>`
         : billingOn() && P.price ? `<button class="btn small" data-buy="${k}">${S.billing.has_stripe ? "Add" : "Start free month"}</button>`
             : S.pilotOpen && k !== "niche_feed" ? `<button class="btn small" data-join="${k}">${s ? "Turn back on" : "Add free"}</button>`
             : `<p class="small">Email <a href="mailto:digest@turasadventure.com">digest@turasadventure.com</a> to add this.</p>`}</div>`;
    }).join("")}</div>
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
      <button class="btn navy" type="submit">Save preferences</button>
    </form>
    <div class="section"><h2>Billing</h2>
      ${S.billing.has_stripe
        ? `<p class="small">Update your card, see invoices or cancel. If you cancel, you keep access until the end of the month you've paid for (or your free month), and you won't be charged again.</p>
           <button class="btn ghost small" data-manage="all">Manage billing</button>`
        : `<p class="small">${S.subs.some((s) => s.status === "active") ? "Questions about your plan? Email digest@turasadventure.com." : "Nothing to pay during the pilot and no card on file. Nothing is charged unless you choose a paid plan."}</p>`}</div>
    ${S.subs.some((s) => LIVE.includes(s.status) && !stripeBilled(s)) ? `<div class="section"><h2>Stop everything</h2>
      <p class="small muted">Unsubscribe from every Turas email. You can turn services back on here any time during the pilot.</p>
      <button class="btn ghost small danger" id="cancel-all">Unsubscribe from all</button></div>` : ""}` : ""}`;
  $("#signout").addEventListener("click", async () => { await sb.auth.signOut(); location.hash = ""; });
  el.querySelectorAll("[data-buy]").forEach((b) => b.addEventListener("click", () => buy(b.dataset.buy, b)));
  el.querySelectorAll("[data-manage]").forEach((b) => b.addEventListener("click", () => manageBilling(b)));
  el.querySelectorAll("[data-join]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    const { error } = await sb.rpc("portal_join", { p_product: b.dataset.join });
    if (error) { b.disabled = false; return toast("Couldn't add it. Please try again."); }
    await loadAccount(); toast(`${PRODUCTS[b.dataset.join].name} is on.`); route();
  }));
  el.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`Unsubscribe from ${PRODUCTS[b.dataset.cancel].name}?`)) return;
    const { error } = await sb.rpc("portal_cancel", { p_product: b.dataset.cancel });
    if (error) return toast("Couldn't unsubscribe. Please try again.");
    await loadAccount(); toast("Unsubscribed."); route();
  }));
  $("#cancel-all")?.addEventListener("click", async () => {
    if (!confirm("Unsubscribe from every Turas service?")) return;
    const { error } = await sb.rpc("portal_cancel", { p_product: null });
    if (error) return toast("Couldn't unsubscribe. Please try again.");
    await loadAccount(); toast("You're unsubscribed from everything."); route();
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
      p_trades: vals("trades"), p_regions: placeTokens(), p_name: $("#p-name").value, p_company: $("#p-company").value,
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
