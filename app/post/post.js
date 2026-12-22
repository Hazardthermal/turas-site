// Free job posting. A poster signs in with an emailed link (Supabase Auth, the same accounts as the portal) and
// manages their own jobs through the job_* database functions (db/job_posts.sql). A poster's account has no
// subscription, so row-level security gives it no bids, lots, contracts or other people's jobs.
const { createClient } = window.supabase;
const sb = createClient("https://vqdkpgkyxgvosmlwnwjd.supabase.co", "sb_publishable_9BtzgyhRbSPqet4JMxgdbg_T7vjn59-", {
  auth: { flowType: "implicit", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dayCT = (plus = 0) => new Date(Date.now() + plus * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });   // yyyy-mm-dd
const niceDay = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 4000);
}

const S = { session: null, jobs: [], editing: null };
const email = () => S.session?.user?.email || "";

// Trades and places come from the same list the portal and the Monday email use.
let TAX = null;
async function loadTaxonomy() {
  const t = await (await fetch("/taxonomy.json", { cache: "no-cache" })).json();
  const cats = {}, groups = new Map(), places = new Map();
  for (const c of t.categories) { cats[c.key] = c.label; groups.set(c.group, [...(groups.get(c.group) || []), c.key]); }
  cats.other = "Something else";
  for (const c of t.counties) places.set(`county:${c.key}`, { label: c.label, regions: [`county:${c.key}`, `region:${c.region}`] });
  for (const c of t.cities) places.set(`city:${c.key}`, { label: c.label,
    regions: [`city:${c.key}`, ...(c.county ? [`county:${c.county}`] : []), `region:${c.region}`] });
  TAX = { cats, groups, places };
}
const placeByName = (name) => {
  const n = name.trim().toLowerCase().replace(/,?\s*(tx|texas)$/, "");
  return [...TAX.places].find(([, p]) => p.label.toLowerCase() === n)?.[0] || "";
};
const tradeOptions = (sel) => [...TAX.groups].map(([g, keys]) => `<optgroup label="${esc(g)}">${keys.map((k) =>
  `<option value="${esc(k)}"${k === sel ? " selected" : ""}>${esc(TAX.cats[k])}</option>`).join("")}</optgroup>`).join("")
  + `<option value="other"${sel === "other" ? " selected" : ""}>Something else</option>`;

// ---------- sign in ----------
function showLogin(err) {
  $("#boot").hidden = true; $("#app").hidden = true; $("#login").hidden = false;
  $("#login-form").hidden = false; $("#code-form").hidden = true;
  $("#login-err").textContent = err || "";
}
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#login-form button"), addr = $("#login-email").value.trim().toLowerCase();
  btn.disabled = true; $("#login-err").textContent = "";
  const { error } = await sb.auth.signInWithOtp({ email: addr, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });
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
  $("#login-err").textContent = "";
  const { error } = await sb.auth.verifyOtp({ email: $("#login-email").value.trim().toLowerCase(), token: $("#login-code").value.trim(), type: "email" });
  if (error) $("#login-err").textContent = "That code didn't work. It may have expired; ask for a new link.";
});
$("#login-back").addEventListener("click", () => showLogin());
$("#signout").addEventListener("click", async () => { await sb.auth.signOut(); });

// ---------- pages ----------
async function loadJobs() {
  const { data, error } = await sb.rpc("job_mine");
  if (error) throw error;
  S.jobs = data || [];
}
async function enterApp() {
  $("#boot").hidden = false;
  try {
    const [, , subs] = await Promise.all([loadJobs(), TAX ? null : loadTaxonomy(), sb.from("subscribers").select("status")]);
    $("#to-portal").hidden = !(subs.data || []).some((s) => ["pilot", "trialing", "active"].includes(s.status));
  } catch (e) { console.error(e); return showLogin("Something went wrong loading your jobs. Please try again."); }
  $("#boot").hidden = true; $("#login").hidden = true; $("#app").hidden = false;
  if (/access_token|error_description/.test(location.hash)) history.replaceState(null, "", location.pathname);
  route();
}
function route() {
  if (!S.session || !TAX) return;
  const [tab, id] = location.hash.replace(/^#/, "").split("/");
  window.scrollTo(0, 0);
  const job = tab === "edit" && S.jobs.find((j) => String(j.id) === id && j.status !== "removed");
  const page = job ? "edit" : tab === "new" || (!tab && !S.jobs.length) ? "new" : "jobs";     // first visit goes straight to the form
  document.querySelectorAll(".tabs [data-tab]").forEach((a) => a.classList.toggle("on", a.dataset.tab === page));
  if (page === "jobs") viewJobs($("#view")); else viewForm($("#view"), job || null);
}
window.addEventListener("hashchange", route);

const isUp = (j) => j.status === "open" && j.closes_on >= dayCT();
function stateOf(j) {
  if (j.status === "removed") return ["Taken down by Turas", "off"];
  if (j.status === "filled") return ["Filled", "off"];
  if (j.status === "closed") return ["Taken down", "off"];
  return isUp(j) ? ["Showing to contractors", "on"] : ["Ended", "off"];
}
function viewJobs(el) {
  el.innerHTML = `
    <div class="head"><div><h1>Your jobs</h1><p class="muted small">Signed in as ${esc(email())}</p></div>
      <a class="btn small" href="#new">Post a job</a></div>
    ${S.jobs.length ? `<div class="list">${S.jobs.map((j) => {
      const [label, cls] = stateOf(j);
      return `<article class="item"><div>
        <h3>${esc(j.title)}</h3>
        <div class="meta"><span>${esc(j.location_label)}</span><span>${isUp(j) ? "Shows until" : "Last day"} ${esc(niceDay(j.closes_on))}</span></div>
        <div>${j.trades.map((t) => `<span class="pill">${esc(TAX.cats[t] || t)}</span>`).join("")}</div>
        ${j.status === "removed" ? `<p class="small muted">Questions? Email <a href="mailto:turassupport@turasadventure.com">turassupport@turasadventure.com</a>.</p>` : `
        <div class="jobacts"><a class="btn small ghost" href="#edit/${j.id}">${isUp(j) ? "Edit" : "Edit and post again"}</a>
          ${isUp(j) ? `<button class="btn small ghost" type="button" data-end="filled" data-id="${j.id}">Mark as filled</button>
          <button class="btn small ghost danger" type="button" data-end="closed" data-id="${j.id}">Take it down</button>` : ""}</div>`}
      </div><div class="side"><span class="status ${cls}">${label}</span></div></article>`;
    }).join("")}</div>`
    : `<div class="empty">You haven't posted anything yet.<br><a class="btn" href="#new">Post your first job</a></div>`}`;
  el.querySelectorAll("[data-end]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    const { error } = await sb.rpc("job_end", { p_id: Number(b.dataset.id), p_status: b.dataset.end });
    if (error) { b.disabled = false; return toast("Couldn't save that. Please try again."); }
    await loadJobs().catch(() => {});
    toast(b.dataset.end === "filled" ? "Marked as filled. Contractors no longer see it." : "Taken down. Contractors no longer see it.");
    route();
  }));
}

function viewForm(el, job) {
  const last = S.jobs[0] || {};                       // carry the contact details over from the latest post
  const v = job || { trades: [], contact_name: last.contact_name, contact_company: last.contact_company, contact_phone: last.contact_phone };
  const closes = job && isUp(job) ? job.closes_on : dayCT(30);
  el.innerHTML = `
    <div class="head"><div><h1>${job ? "Edit your job" : "Post a job"}</h1>
      <p class="muted small">Free. Contractors signed up with Turas see it and get in touch with you directly.</p></div></div>
    <form class="section jobform" id="jf" novalidate>
      <h2>The work</h2>
      <label for="j-title">What needs doing?</label>
      <input id="j-title" type="text" maxlength="120" value="${esc(v.title)}" placeholder="e.g. Replace a 40 ft section of wood fence">
      <label for="j-desc">Details</label>
      <textarea id="j-desc" rows="7" maxlength="4000" placeholder="Size, materials, access, what's there now, and anything a contractor needs to know to give you a price.">${esc(v.description)}</textarea>
      <div class="row2">
        <div><label for="j-trade">Type of work</label><select id="j-trade"><option value="">Pick one</option>${tradeOptions(v.trades[0])}</select></div>
        <div><label for="j-trade2">Second type, if it needs one</label><select id="j-trade2"><option value="">None</option>${tradeOptions(v.trades[1])}</select></div>
      </div>
      <label for="j-place">City or county in Texas</label>
      <input id="j-place" type="text" list="j-places" autocomplete="off" value="${esc(v.location_label)}" placeholder="Start typing, e.g. Waco or Travis County">
      <datalist id="j-places">${[...TAX.places.values()].map((p) => `<option value="${esc(p.label)}">`).join("")}</datalist>
      <p class="small muted">If your town isn't listed, pick the county. Leave your street address out and give it to the contractor you choose.</p>
      <div class="row2">
        <div><label for="j-budget">Budget (optional)</label><input id="j-budget" type="text" maxlength="80" value="${esc(v.budget)}" placeholder="e.g. About $2,000, or open to quotes"></div>
        <div><label for="j-timing">When do you need it done? (optional)</label><input id="j-timing" type="text" maxlength="120" value="${esc(v.timing)}" placeholder="e.g. By the end of February"></div>
      </div>
      <label for="j-closes">Show this job until</label>
      <input id="j-closes" type="date" min="${dayCT()}" max="${dayCT(90)}" value="${closes}">
      <h2 class="next">How contractors reach you</h2>
      <p class="small muted">Contractors signed up with Turas will see these. They aren't shown on our public pages.</p>
      <div class="row2">
        <div><label for="j-name">Your name</label><input id="j-name" type="text" maxlength="100" autocomplete="name" value="${esc(v.contact_name)}"></div>
        <div><label for="j-company">Company or organization (optional)</label><input id="j-company" type="text" maxlength="120" autocomplete="organization" value="${esc(v.contact_company)}"></div>
        <div><label for="j-email">Email</label><input id="j-email" type="text" value="${esc(email())}" disabled></div>
        <div><label for="j-phone">Phone (optional)</label><input id="j-phone" type="tel" maxlength="40" autocomplete="tel" value="${esc(v.contact_phone)}"></div>
      </div>
      <p class="err" id="j-err" role="alert"></p>
      <button class="btn" type="submit">${job ? (isUp(job) ? "Save changes" : "Post it again") : "Post this job"}</button>
      ${S.jobs.length ? '<a class="linkbtn" href="#jobs">Cancel</a>' : ""}
    </form>`;
  $("#jf").addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = (id) => $("#" + id).value.trim();
    const place = placeByName(val("j-place"));
    const problem = [
      ["j-title", val("j-title").length < 5, "Say what needs doing, in a few words."],
      ["j-desc", val("j-desc").length < 20, "Add a bit more detail so contractors can tell if it suits them."],
      ["j-trade", !val("j-trade"), "Pick the type of work."],
      ["j-place", !place, "Pick a Texas city or county from the list. If your town isn't there, use the county."],
      ["j-closes", !val("j-closes") || val("j-closes") < dayCT() || val("j-closes") > dayCT(90), "Pick a last day within the next 90 days."],
      ["j-name", val("j-name").length < 2, "Add your name so contractors know who to ask for."],
    ].find(([, bad]) => bad);
    if (problem) { $("#j-err").textContent = problem[2]; $("#" + problem[0]).focus(); return; }
    $("#j-err").textContent = "";
    const btn = $("#jf button[type=submit]"); btn.disabled = true;
    const p = TAX.places.get(place);
    const { error } = await sb.rpc("job_save", { p_id: job ? job.id : null, p: {
      title: val("j-title"), description: val("j-desc"), trades: [...new Set([val("j-trade"), val("j-trade2")].filter(Boolean))],
      place, location_label: p.label, regions: p.regions, budget: val("j-budget"), timing: val("j-timing"), closes_on: val("j-closes"),
      contact_name: val("j-name"), contact_company: val("j-company"), contact_phone: val("j-phone"),
    } });
    if (error) {
      console.error(error); btn.disabled = false;
      $("#j-err").textContent = /daily limit/.test(error.message) ? "You can post 5 jobs a day. Please add this one tomorrow."
        : /open limit/.test(error.message) ? "You have 20 jobs up, which is the most at one time. Take one down to add another."
        : "Couldn't save your job. Please try again, or email turassupport@turasadventure.com.";
      return;
    }
    await loadJobs().catch(() => {});
    toast(job ? "Saved. Contractors see the new version." : "Your job is up. Contractors can see it now.");
    if (location.hash === "#jobs") route(); else location.hash = "#jobs";
  });
}

// ---------- start ----------
const hashErr = new URLSearchParams(location.hash.slice(1)).get("error_description");
sb.auth.onAuthStateChange((event, session) => {
  const had = !!S.session;
  S.session = session;
  if (session && !had) setTimeout(enterApp, 0);
  if (!session && event === "SIGNED_OUT") { S.jobs = []; $("#view").innerHTML = ""; showLogin(); }
});
const { data: { session } } = await sb.auth.getSession();
if (!session) showLogin(hashErr ? "That sign-in link has expired or was already used. Ask for a new one below." : "");
