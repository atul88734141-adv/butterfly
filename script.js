const API = "https://api.india.delta.exchange/v2/tickers";
const LOT = { BTC: 0.001, ETH: 0.01 };           // contract size (underlying per lot)
const FEE_RATE = 0.035, FEE_CAP = { BTC: 8, ETH: 0.3 };   // per 1 underlying, opening side only
const fee = (u, price) => Math.min(FEE_RATE * price, FEE_CAP[u]);
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const $ = (s) => document.querySelector(s);
const state = { tab: "BTC", res: { BTC: [], ETH: [] }, spot: {}, scanned: 0, updated: null, timer: null };

// ---------- Pinning ----------
const KEY = (r) => [r.u, r.type, r.exp, r.k1, r.k2, r.k3].join("|");
const loadPins = () => { try { return new Set(JSON.parse(localStorage.getItem("bf-pins") || "[]")); } catch { return new Set(); } };
const savePins = () => { try { localStorage.setItem("bf-pins", JSON.stringify([...state.pins])); } catch {} };
state.pins = loadPins();
const isPin = (r) => state.pins.has(KEY(r));

const fmt = (n, d = 2) => n.toLocaleString("en-US", { maximumFractionDigits: d });
const money = (n) => (n < 0 ? "−$" : "$") + fmt(Math.abs(n));
const ek = (e) => +("20" + e.slice(4, 6) + e.slice(2, 4) + e.slice(0, 2));   // DDMMYY -> sortable
const fd = (e) => `${e.slice(0, 2)} ${MON[+e.slice(2, 4) - 1]} ${e.slice(4, 6)}`;

// Symbol format: C-BTC-91200-290925  (type-underlying-strike-DDMMYY)
function parse(t) {
  const p = (t.symbol || "").split("-");
  if (p.length < 4 || (p[0] !== "C" && p[0] !== "P") || !LOT[p[1]]) return null;
  const q = t.quotes || {};
  return {
    u: p[1], type: p[0], exp: p[3], strike: parseFloat(t.strike_price || p[2]),
    bid: parseFloat(q.best_bid) || 0, ask: parseFloat(q.best_ask) || 0,
    bs: parseInt(q.bid_size) || 0, as: parseInt(q.ask_size) || 0,
  };
}

// For every expiry/type, try every equal-width triple K1 < K2 < K3 (K2-K1 = K3-K2, any width).
function scan(opts) {
  const groups = {}, out = { BTC: [], ETH: [] };
  let n = 0;
  for (const o of opts) (groups[o.u + "|" + o.type + "|" + o.exp] ??= new Map()).set(o.strike, o);
  for (const [key, m] of Object.entries(groups)) {
    const [u, type, exp] = key.split("|");
    const s = [...m.keys()].sort((a, b) => a - b);
    for (let j = 1; j < s.length - 1; j++) {
      for (let i = 0; i < j; i++) {
        const k1 = s[i], k2 = s[j], k3 = 2 * k2 - k1, c = m.get(k3);
        if (!c) continue;
        const a = m.get(k1), b = m.get(k2);
        if (a.ask <= 0 || c.ask <= 0 || b.bid <= 0) continue;          // need executable quotes
        const qty = Math.min(a.as, c.as, Math.floor(b.bs / 2));        // sell 2 at the middle
        if (qty < 1) continue;
        const w = k2 - k1, cost = a.ask + c.ask - 2 * b.bid;
        const fees = fee(u, a.ask) + fee(u, c.ask) + 2 * fee(u, b.bid), net = cost + fees;
        out[u].push({ u, type, exp, k1, k2, k3, w, cost, legs: [a, b, c], fees, net, best: w - cost, worst: -cost, rr: cost <= 0 ? Infinity : (w - cost) / cost, qty,
          eat: Math.max(Math.abs(a.ask - a.bid) / 2, 2 * Math.abs(b.ask - b.bid) / 2, Math.abs(c.ask - c.bid) / 2) });
        n++;
      }
    }
  }
  state.scanned = n;
  return out;
}

async function load() {
  clearTimeout(state.timer);
  try {
    const r = await fetch(API, { cache: "no-store" });
    const j = await r.json();
    const opts = [];
    for (const t of j.result || []) {
      if (t.symbol === "BTCUSD" || t.symbol === "ETHUSD") state.spot[t.symbol.slice(0, 3)] = parseFloat(t.mark_price);
      const o = parse(t);
      if (o) opts.push(o);
    }
    state.res = scan(opts);
    state.updated = new Date();
    setStatus("ok", "Live · " + state.updated.toLocaleTimeString());
    render();
  } catch (e) {
    setStatus("err", "Fetch failed – retrying…");
    console.error(e);
  }
  state.timer = setTimeout(load, +$("#f-int").value);
}

// Strike with "bid / ask" printed just below; the price actually used in the cost is highlighted.
const leg = (o, use, mid) => `<span class="leg${mid ? " mid" : ""}"><b>${fmt(o.strike, 0)}</b>` +
  `<small><span class="${use === "bid" ? "use" : ""}">${fmt(o.bid)}</span> / <span class="${use === "ask" ? "use" : ""}">${fmt(o.ask)}</span></small></span>`;

function setStatus(cls, txt) { $("#dot").className = "dot " + cls; $("#status").textContent = txt; }

function render() {
  const A = state.tab, all = state.res[A];
  const eatOn = $("#f-eat").checked, feesOn = $("#f-fees").checked;
  const ec = (r) => (eatOn ? r.cost - r.eat : r.cost);                 // effective cost (optionally minus the spread we capture)
  const rrOf = (r) => (ec(r) <= 0 ? Infinity : (r.w - ec(r)) / ec(r));
  $("#th-cost").innerHTML = (eatOn ? "Net cost − spread" : "Net cost") + "<small>neg = credit</small>";
  $("#th-fees").hidden = !feesOn;
  for (const k of ["BTC", "ETH"]) {
    const n = state.res[k].filter((r) => ec(r) < 0).length, b = $("#n-" + k);
    b.textContent = n + " arb"; b.classList.toggle("on", n > 0);
  }

  // expiry dropdown (rebuilt only when the list changes so an open menu isn't disturbed)
  const exps = [...new Set(all.map((r) => r.exp))].sort((a, b) => ek(a) - ek(b));
  const fe = $("#f-exp"), sig = A + exps.join();
  if (fe.dataset.sig !== sig) {
    const cur = fe.value;
    fe.innerHTML = '<option value="">All expiries</option>' + exps.map((e) => `<option value="${e}">${fd(e)}</option>`).join("");
    fe.value = exps.includes(cur) ? cur : "";
    fe.dataset.sig = sig;
  }

  const ty = $("#f-type").value, ex = fe.value, arbOnly = $("#f-arb").checked, sort = $("#f-sort").value;
  let rows = all.filter((r) => (!ty || r.type === ty) && (!ex || r.exp === ex) && (!arbOnly || ec(r) < 0));
  const cmp = { cost: (a, b) => ec(a) - ec(b) || b.qty - a.qty, rr: (a, b) => { const d = rrOf(b) - rrOf(a); return (d !== d ? 0 : d) || ec(a) - ec(b); }, profit: (a, b) => (b.w - ec(b)) - (a.w - ec(a)) };
  rows.sort(cmp[sort]);
  const pinnedRows = all.filter(isPin).sort(cmp[sort]);                 // always shown, ignores filters
  rows = [...pinnedRows, ...rows.filter((r) => !isPin(r)).slice(0, +$("#f-rows").value)];
  const arbs = all.filter((r) => ec(r) < 0), bestArb = arbs.reduce((m, r) => Math.max(m, -ec(r)), 0);
  const lot = LOT[A], real = all.filter((r) => r.net < 0).length;

  $("#stats").innerHTML = `
    <div class="stat"><span>${A} spot</span><b>${state.spot[A] ? "$" + fmt(state.spot[A]) : "—"}</b></div>
    <div class="stat"><span>Butterflies scanned</span><b>${fmt(all.length, 0)}</b></div>
    <div class="stat ${arbs.length ? "hl" : ""}"><span>Arbitrage found</span><b>${arbs.length}</b></div>
    <div class="stat ${bestArb ? "hl" : ""}"><span>Best locked profit</span><b>${bestArb ? "$" + fmt(bestArb) : "—"}</b></div>
    <div class="stat ${real ? "hl" : ""}"><span>Profitable after fees</span><b>${real}</b></div>
    <div class="stat"><span>Lowest cost</span><b>${all.length ? money(Math.min(...all.map(ec))) : "—"}</b></div>`;

  $("#rows").innerHTML = rows.length
    ? rows.map((r, i) => {
        const c = ec(r), arb = c < 0, worst1 = -c, best1 = r.w - c, pin = isPin(r);
        return `<tr class="${arb ? "arb" : ""}${pin ? " pinned" : ""}" data-k="${KEY(r)}">
          <td data-l="#">${pin ? "📌" : i + 1}</td>
          <td data-l="Expiry">${fd(r.exp)}</td>
          <td data-l="Type"><span class="pill ${r.type}">${r.type === "C" ? "Call" : "Put"}</span></td>
          <td data-l="Strikes" class="strikes"><div class="legs">${leg(r.legs[0], "ask")}${leg(r.legs[1], "bid", true)}${leg(r.legs[2], "ask")}</div></td>
          <td data-l="Width">${fmt(r.w, 0)}</td>
          <td data-l="Net cost" class="${arb ? "pos" : ""}"><span>${money(c)}<small>${money(c * lot)}/lot</small>${eatOn ? `<small>spread −${money(r.eat)}</small>` : ""}</span></td>
          ${feesOn ? `<td data-l="Fees" class="neg"><span>${money(r.fees)}<small>${money(r.fees * lot)}/lot</small></span></td>` : ""}
          <td data-l="Worst" class="${worst1 >= 0 ? "pos" : "neg"}">${money(worst1)}</td>
          <td data-l="Best" class="${best1 > 0 ? "pos" : "neg"}">${money(best1)}</td>
          <td data-l="R : R">${arb ? "∞" : fmt(rrOf(r), 1) + "×"}</td>
          <td data-l="Qty">${fmt(r.qty, 0)}</td>
          <td data-l="Signal">${arb ? '<span class="sig">ARB</span>' : '<span class="sig no">—</span>'}</td></tr>`;
      }).join("")
    : `<tr><td colspan="${feesOn ? 12 : 11}" class="empty">No butterflies match these filters right now.</td></tr>`;

  // Section 2: actual P/L after opening fees (sorted by cost + fees, lowest first)
  const minP = parseFloat($("#f-minp").value) || 0;
  const cmp2 = (a, b) => a.net - b.net || b.qty - a.qty;
  const f2 = [
    ...all.filter(isPin).sort(cmp2),                                    // pinned always on top
    ...all.filter((r) => !isPin(r) && (!ty || r.type === ty) && (!ex || r.exp === ex) &&
        r.legs[0].ask > minP && r.legs[1].bid > minP && r.legs[2].ask > minP)
      .sort(cmp2).slice(0, +$("#f-rows").value),
  ];
  $("#rows2").innerHTML = f2.length
    ? f2.map((r, i) => {
        const worst = -r.net, best = r.w - r.net, win = worst > 0, pin = isPin(r);
        return `<tr class="${win ? "arb" : ""}${pin ? " pinned" : ""}" data-k="${KEY(r)}">
          <td data-l="#">${pin ? "📌" : i + 1}</td>
          <td data-l="Expiry">${fd(r.exp)}</td>
          <td data-l="Type"><span class="pill ${r.type}">${r.type === "C" ? "Call" : "Put"}</span></td>
          <td data-l="Strikes" class="strikes"><div class="legs">${leg(r.legs[0], "ask")}${leg(r.legs[1], "bid", true)}${leg(r.legs[2], "ask")}</div></td>
          <td data-l="Net cost">${money(r.cost)}</td>
          <td data-l="Open fees" class="neg">${money(r.fees)}</td>
          <td data-l="Cost + fees" class="${win ? "pos" : ""}"><span>${money(r.net)}<small>${money(r.net * lot)}/lot</small></span></td>
          <td data-l="Worst case" class="${win ? "pos" : "neg"}">${money(worst)}</td>
          <td data-l="Best case" class="${best > 0 ? "pos" : "neg"}">${money(best)}</td>
          <td data-l="Qty">${fmt(r.qty, 0)}</td>
          <td data-l="Total @ qty" class="${win ? "pos" : "neg"}">${money(worst * lot * r.qty)}</td>
          <td data-l="Signal">${win ? '<span class="sig">PROFIT</span>' : '<span class="sig no">—</span>'}</td></tr>`;
      }).join("")
    : '<tr><td colspan="12" class="empty">No butterflies match these filters right now.</td></tr>';
}

document.querySelectorAll(".tab").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === b));
    state.tab = b.dataset.tab;
    render();
  })
);
["#f-exp", "#f-type", "#f-sort", "#f-rows", "#f-arb", "#f-eat", "#f-fees"].forEach((s) => $(s).addEventListener("change", render));
$("#f-minp").addEventListener("input", render);
$("#f-int").addEventListener("change", load);

// ---------- Right-click (or long-press on touch) menu ----------
const menu = document.createElement("div");
menu.id = "ctx";
menu.hidden = true;
document.body.appendChild(menu);
const hideMenu = () => { menu.hidden = true; };

function showMenu(x, y, key) {
  const pinned = state.pins.has(key);
  menu.innerHTML = `<button>${pinned ? "📌 Unpin from top" : "📌 Pin to top"}</button>`;
  menu.firstChild.onclick = () => {
    pinned ? state.pins.delete(key) : state.pins.add(key);
    savePins(); hideMenu(); render();
  };
  menu.hidden = false;
  menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 8) + "px";
  menu.style.top = Math.min(y, innerHeight - menu.offsetHeight - 8) + "px";
}

document.addEventListener("contextmenu", (e) => {
  const tr = e.target.closest("#rows tr[data-k], #rows2 tr[data-k]");
  if (!tr) return hideMenu();
  e.preventDefault();
  showMenu(e.clientX, e.clientY, tr.dataset.k);
});
document.addEventListener("click", (e) => { if (!menu.contains(e.target)) hideMenu(); });
document.addEventListener("scroll", hideMenu, true);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideMenu(); });

// Long-press fallback for phones (iOS doesn't fire contextmenu)
let lp;
document.addEventListener("touchstart", (e) => {
  const tr = e.target.closest("#rows tr[data-k], #rows2 tr[data-k]");
  if (!tr) return;
  const t = e.touches[0];
  lp = setTimeout(() => showMenu(t.clientX, t.clientY, tr.dataset.k), 550);
}, { passive: true });
["touchend", "touchmove", "touchcancel"].forEach((ev) => document.addEventListener(ev, () => clearTimeout(lp), { passive: true }));

load();
