// Everyone's score, on top of the map. Data comes from the ServerTools plugin.
(() => {
  const SHOWN = 100;
  const COLS = [["n", "Player"], ["s", "Score"], ["d", "Deaths"], ["hp", "Health"], ["alive", "Alive"], ["p", "Played"]];
  let data = null, sort = "s", down = true, timer = 0;
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const hours = h => h == null ? "" : h < 1 ? Math.round(h * 60) + " min" : h < 48 ? h.toFixed(1) + " h" : Math.round(h / 24) + " days";

  const search = el("input", { type: "search", placeholder: "Find a player", ariaLabel: "Find a player" });
  const online = el("input", { type: "checkbox" });
  const head = el("tr"), body = el("tbody"), foot = el("div", { className: "foot", textContent: "Loading..." });
  const panel = el("div", { id: "mcp", hidden: true },
    el("div", { className: "bar" }, search, el("label", {}, online, "Online only")),
    el("div", { className: "list" }, el("table", {}, el("thead", {}, head), body)), foot);
  const open = el("button", { id: "mcp-open", type: "button", textContent: "Scores", ariaExpanded: "false" });

  const ths = COLS.map(([key, name]) => {
    const b = el("button", { type: "button", textContent: name });
    b.onclick = () => { down = sort === key ? !down : key !== "n"; sort = key; draw(); };
    const th = el("th", { scope: "col" }, b);
    head.append(th);
    return [key, th];
  });

  function draw() {
    if (!data) return;
    for (const [key, th] of ths) key === sort ? th.setAttribute("aria-sort", down ? "descending" : "ascending") : th.removeAttribute("aria-sort");
    const q = search.value.trim().toLowerCase();
    const rows = data.players.filter(p => (!online.checked || p.on) && p.n.toLowerCase().includes(q));
    rows.sort((a, b) => {
      const x = a[sort], y = b[sort];
      if (x == null || y == null) return (x == null) - (y == null); // blanks always last
      return (typeof x === "string" ? x.localeCompare(y) : x - y) * (down ? -1 : 1);
    });
    body.replaceChildren(...rows.slice(0, SHOWN).map(p => el("tr", { className: p.on ? "on" : "" },
      el("td", { title: p.on ? "Online: " + p.w : "Last here " + new Date(p.seen * 1000).toLocaleString() }, el("span", { className: "dot" }), p.n),
      el("td", { textContent: p.s }), el("td", { textContent: p.d }),
      el("td", { textContent: p.hp == null ? "" : p.hp + " / 10" }),
      el("td", { textContent: hours(p.alive) }), el("td", { textContent: hours(p.p) }))));
    const on = data.players.filter(p => p.on).length;
    foot.textContent = `${on} online, ${data.players.length} in total.` +
      (rows.length > SHOWN ? ` Showing the first ${SHOWN}; search to find others.` : "") + " Scores update every few minutes.";
  }

  async function load() {
    try {
      const r = await fetch("players/players.json?" + Math.floor(Date.now() / 10000));
      if (!r.ok) throw new Error(r.status);
      data = await r.json();
      draw();
    } catch (e) {
      foot.textContent = "Could not load the scores. Trying again soon.";
    }
  }

  open.onclick = () => {
    panel.hidden = !panel.hidden;
    open.ariaExpanded = String(!panel.hidden);
    clearInterval(timer);
    if (!panel.hidden) { load(); timer = setInterval(load, 20000); search.focus(); }
  };
  search.oninput = online.onchange = draw;
  for (const t of ["keydown", "keyup", "wheel", "pointerdown"]) panel.addEventListener(t, e => e.stopPropagation()); // do not fly around while typing
  document.body.append(open, panel);
})();
