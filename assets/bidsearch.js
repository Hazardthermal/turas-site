// Public keyword search over open Texas bid titles (home page and /texas/). Visitors see the first 3
// matches, like every public list (Stuart, 2026-12-17); subscribers search everything in /app/.
// Data: /texas/_search.json, written daily by turas-site tools/build_seo.py: {"n": total, "b": [[id, title, agency, "YYYY-MM-DD"], ...]}.
(() => {
  const SHOW = 3;
  let data = null;
  const load = () => (data ||= fetch("/texas/_search.json", { cache: "no-cache" }).then((r) => r.json()).catch(() => ({ n: 0, b: [] })));
  const stem = (w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w).replace(/(.{3,})e$/, "$1");
  const day = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  for (const form of document.querySelectorAll("[data-bidsearch]")) {
    const input = form.querySelector("input"), out = form.querySelector(".bidsearch-out");
    let t;
    async function run() {
      const words = (input.value.toLowerCase().match(/[a-z0-9]+/g) || []).map(stem);
      out.replaceChildren();
      if (!words.length) return;
      const d = await load();
      const res = words.map((w) => new RegExp("\\b" + w.replace(/[^a-z0-9]/g, ""), "i"));
      const hits = d.b.filter((b) => res.every((r) => r.test(b[1] + " " + b[2])));
      const head = el("p", "bidsearch-n");
      head.textContent = hits.length ? `${hits.length} open bid${hits.length === 1 ? " mentions" : "s mention"} "${input.value.trim()}"`
        : `No open bids mention "${input.value.trim()}" right now. New ones come in every morning.`;
      out.append(head);
      if (!hits.length) return;
      const ul = el("ul", "bids");
      for (const b of hits.slice(0, SHOW)) {
        const li = el("li"), a = el("a", "t", b[1]);
        a.href = `/texas/bid/${encodeURIComponent(b[0])}/`;
        li.append(a, el("div", "m", `${b[2]} · Due ${day(b[3])}`));
        ul.append(li);
      }
      out.append(ul);
      if (hits.length > SHOW) {
        const box = el("div", "bidsearch-more");
        box.append(el("span", null, `${hits.length - SHOW} more for subscribers, with full details and documents.`));
        const go = el("a", "btn btn-sm", "Start your free month"); go.href = "/#join";
        box.append(go);
        out.append(box);
      }
    }
    input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(run, 200); });
    form.addEventListener("submit", (e) => { e.preventDefault(); run(); });
  }
})();
