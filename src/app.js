import { createMonitor, DEFAULTS } from "./monitor.js";
import { createSim, SCENARIOS, LAYOUT } from "./sim.js";
import { createScene } from "./scene.js";
import { createPlacards } from "./placards.js";
import { t, setLang, getLang, LANGS, applyStatic } from "./i18n.js";

const SPEEDS = [1, 2, 4, 8]; // playback speed; 1 is real time
const STEP = 0.002;      // s of sim time per signal sample: fine enough to see a 4 mm hole
const WINDOW = 60;       // s of signal history in the trace
const $ = (s) => document.querySelector(s);
const fmt1 = (n) => n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
// Board lengths always carry one decimal (508.0 mm); belt distances are whole millimetres (1,280 mm).
const whole = (n) => Math.round(n).toLocaleString("en-US");
const signed = (n) => `${n > 0 ? "+" : ""}${fmt1(n)}`;
const mm = (n) => t("unit.mm", { n: fmt1(n) });
const sec = (n) => t("unit.s", { n: fmt1(n) });
const mmin = (mmS) => (mmS * 0.06).toFixed(2);
const FLAG_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2.75a.75.75 0 0 1 .75.75v.6l2.1-.7a6 6 0 0 1 4.27.18l.6.26a4.5 4.5 0 0 0 3.36.13l1.67-.6a.75.75 0 0 1 1 .7v9.2a.75.75 0 0 1-.48.7l-1.98.72a6 6 0 0 1-4.48-.17l-.6-.26a4.5 4.5 0 0 0-3.2-.13l-2.26.75v6.62a.75.75 0 0 1-1.5 0V3.5A.75.75 0 0 1 5 2.75Z"/></svg>';

const stage = $("#stage");
const scene = createScene(stage.querySelector("svg"));
const placards = createPlacards($("#placards"));
HL.inject(document);

const params = new URLSearchParams(location.search);
let key = params.get("scenario");
if (!SCENARIOS[key]) key = "normal";
let scale = SPEEDS.includes(+params.get("speed")) ? +params.get("speed") : 8;
let explain = params.get("explain") !== "0";
setLang(LANGS.includes(params.get("lang")) ? params.get("lang") : "en");
const syncUrl = () => history.replaceState(null, "", `?scenario=${key}&speed=${scale}&lang=${getLang()}${explain ? "" : "&explain=0"}${location.hash}`);
const syncSpeed = () => document.querySelectorAll("#speeds button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.s === scale)));
document.querySelectorAll("#speeds button").forEach((b) => b.addEventListener("click", () => { scale = +b.dataset.s; syncSpeed(); syncUrl(); }));
syncSpeed();
let sim, mon, running, finished, base, rows, flags, lastMatch, trace, loop, open, lastOut;

// Scenario picker: one select, grouped into board faults and line faults; option text comes from the dictionary.
const picker = $("#scenario");
for (const g of ["board", "line"]) {
  const og = document.createElement("optgroup");
  og.dataset.g = g;
  for (const k of Object.keys(SCENARIOS).filter((k) => SCENARIOS[k].group === g)) {
    const o = document.createElement("option");
    o.value = k; o.dataset.i18n = `scn.${k}`;
    og.appendChild(o);
  }
  picker.appendChild(og);
}
picker.addEventListener("change", () => start(picker.value));

// Language: swap every string in place without restarting the run.
document.querySelectorAll("#lang button").forEach((b) => b.addEventListener("click", () => { setLang(b.dataset.l); relabel(); syncUrl(); }));
function relabel() {
  applyStatic();
  picker.querySelectorAll("optgroup").forEach((og) => { og.label = t(`group.${og.dataset.g}`); });
  document.querySelectorAll("#lang button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.l === getLang())));
  $("#scenario-note").textContent = t(`scn.${key}.note`);
  syncPause();
  renderFlags();
  renderLog();
  renderMatch();
  if (mon) render();
}

// Tabs: #hardware (or #hardware:section) opens the guide, anything else the dashboard.
const tabs = [...document.querySelectorAll('[role="tab"]')];
tabs.forEach((tb, i) => {
  tb.addEventListener("click", () => { location.hash = tb.dataset.tab === "hardware" ? "hardware" : "dashboard"; });
  tb.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    next.focus(); next.click();
  });
});
function route() {
  const [name, section] = location.hash.slice(1).split(":");
  const tab = name === "hardware" ? "hardware" : "dashboard";
  for (const tb of tabs) {
    const on = tb.dataset.tab === tab;
    tb.setAttribute("aria-selected", String(on));
    tb.tabIndex = on ? 0 : -1;
    document.getElementById(tb.getAttribute("aria-controls")).hidden = !on;
  }
  document.body.dataset.tab = tab;
  if (tab === "hardware") loadGuide().then(() => document.getElementById(section || "")?.scrollIntoView());
}
addEventListener("hashchange", route);

// The guide is docs/CONCEPT.md itself, rendered on first open, so the page and GitHub never disagree.
let guide;
function loadGuide() {
  guide ??= Promise.all([
    import("../vendor/marked/marked.esm.js"),
    fetch("docs/CONCEPT.md").then((r) => { if (!r.ok) throw new Error(r.status); return r.text(); }),
  ]).then(([{ marked }, md]) => {
    const doc = $("#guide");
    doc.innerHTML = marked.parse(md);
    const toc = [...doc.querySelectorAll("h2")].map((h) => {
      h.id = h.textContent.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      return `<a href="#hardware:${h.id}">${h.textContent}</a>`;
    });
    $("#toc").innerHTML = toc.join("");
    doc.querySelectorAll("table").forEach((tb) => tb.outerHTML = `<div class="table-wrap">${tb.outerHTML}</div>`);
    // Files on this site download; outside links (GitHub, datasheets) open in a new tab.
    doc.querySelectorAll("a[href]").forEach((a) => {
      if (a.getAttribute("href").startsWith("#")) return;
      if (a.host === location.host) a.setAttribute("download", "");
      else { a.target = "_blank"; a.rel = "noopener"; }
    });
  }).catch(() => { guide = null; $("#guide").innerHTML = `<p>${t("guide.error")}</p>`; });
  return guide ?? Promise.resolve();
}

$("#replay").addEventListener("click", () => start(key));
$("#pause").addEventListener("click", () => {
  if (finished) return start(key);
  running = !running;
  syncPause();
  if (running) loop.wake();
});
function syncPause() {
  const p = $("#pause");
  p.setAttribute("aria-label", t(running ? "demo.pause" : "demo.play"));
  p.innerHTML = running
    ? '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5v9M10.5 3.5v9"/></svg>'
    : '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.2v9.6L12.5 8Z"/></svg>';
}

function start(k) {
  key = k;
  syncUrl();
  picker.value = k;
  $("#scenario-note").textContent = t(`scn.${k}.note`);
  sim = createSim(k);
  mon = createMonitor(SCENARIOS[k].monitor);
  running = true; finished = false; base = Date.now();
  rows = new Map(); flags = []; lastMatch = null; open = {}; lastOut = null;
  trace = { s1: [[0, 0]], s2: [[0, 0]], speed: [] };
  renderLog(); renderFlags(); renderMatch();
  syncPause();
  if (loop) loop.wake();
}

const clock = (s) => new Date(base + s * 1000).toLocaleTimeString("en-GB", { hour12: false });

// A flag keeps its keys and values, not finished sentences, so it can be redrawn in either language.
function raise(title, vars, body, at) {
  const f = { title, vars, body, at: clock(at) };
  flags.unshift(f);
  renderFlags();
  return f;
}
// A condition that clears on its own (speed back, pulses back) keeps its flag, with the time it cleared.
function settle(kind, k, vars, at) {
  if (!open[kind]) return;
  open[kind].body.push([k, { ...vars, time: clock(at) }]);
  open[kind] = null;
  renderFlags();
}

function handle(e) {
  const b = e.board, c = mon.config;
  if (["clean", "mismatch", "missing"].includes(e.type)) lastOut = b; // the exit placard shows the latest result
  switch (e.type) {
    case "entered":
      rows.set(b.id, b); renderRow(b, true); break;
    case "clean":
      renderRow(b);
      lastMatch = { id: b.id, a: fmt1(b.lenIn), b: fmt1(b.lenOut) };
      renderMatch(); break;
    case "mismatch":
      renderRow(b);
      raise("f.mismatch", { id: b.id }, [["f.mismatch.b", { a: fmt1(b.lenIn), b: fmt1(b.lenOut), d: signed(b.delta) }]], e.t);
      break;
    case "missing":
      renderRow(b);
      if (b.status === "unconfirmed") raise("f.unconfirmed", { id: b.id }, [["f.unconfirmed.b", {}]], e.t);
      else raise("f.missing", { id: b.id }, [["f.missing.b", { gap: whole(DEFAULTS.sensorGapMm), moved: whole(DEFAULTS.sensorGapMm + b.overdueMm) }]], e.t);
      break;
    case "overtime":
      renderRow(b);
      raise("f.overtime", { id: b.id }, [["f.overtime.b", { s: fmt1(b.dwellS), lim: fmt1(c.maxDwellS) }]], e.t);
      break;
    case "slow":
      open.slow = raise("f.slow", {}, [
        ["f.slow.b", { v: mmin(e.speed), p: Math.round(c.slowRatio * 100), set: mmin(c.setSpeedMmS), s: c.slowAfterS }],
        c.maxDwellS != null ? ["f.slow.timed", { lim: fmt1(c.maxDwellS) }] : ["f.slow.pass", {}],
      ], e.t);
      break;
    case "speed-ok": settle("slow", "f.slow.ok", { v: mmin(c.setSpeedMmS * c.slowRatio) }, e.t); break;
    case "encoder-fault":
      e.boards.forEach((x) => renderRow(x));
      open.encoder = raise("f.encoder", {}, [["f.encoder.b", { n: e.sensor, s: fmt1(e.quietS) }]], e.t);
      break;
    case "encoder-ok": settle("encoder", "f.encoder.ok", {}, e.t); break;
    case "exit-blocked":
      if (b) renderRow(b);
      raise("f.exit", {}, [["f.exit.b", { max: DEFAULTS.maxBoardMm }]], e.t);
      break;
    case "unexpected":
      raise("f.unexpected", {}, [["f.unexpected.b", {}]], e.t); break;
    case "entry-blocked":
      raise("f.entry", {}, [["f.entry.b", { max: DEFAULTS.maxBoardMm }]], e.t); break;
  }
}

function renderFlags() {
  const box = $("#alerts");
  box.innerHTML = "";
  for (const f of flags) {
    const el = document.createElement("div");
    el.className = "flag"; el.setAttribute("role", "alert");
    el.innerHTML = `${FLAG_ICON}<h3>${t(f.title, f.vars)} <time>${f.at}</time></h3><button type="button">${t("ack")}</button><p>${f.body.map(([k, v]) => t(k, v)).join(" ")}</p>`;
    el.querySelector("button").addEventListener("click", () => { flags = flags.filter((x) => x !== f); renderFlags(); renderStatus(); });
    box.appendChild(el);
  }
}

function renderMatch() {
  const el = $("#last-match");
  if (lastMatch) el.innerHTML = t("match.clean", lastMatch);
  else el.textContent = t("match.none");
}

const RESULT = {
  inside: ["res.inside", "wait"], exiting: ["res.exiting", "wait"], clean: ["res.clean", ""],
  mismatch: ["res.mismatch", "bad"], missing: ["res.missing", "bad"], unconfirmed: ["res.unconfirmed", "bad"],
};
function renderLog() {
  const log = $("#log");
  log.innerHTML = "";
  if (!rows.size) { log.innerHTML = `<tr class="empty"><td colspan="8">${t("log.empty")}</td></tr>`; return; }
  for (const b of rows.values()) renderRow(b);
}
function renderRow(b, isNew = false) {
  const log = $("#log");
  log.querySelector(".empty")?.remove();
  let tr = log.querySelector(`[data-id="${b.id}"]`);
  if (!tr) { tr = document.createElement("tr"); tr.dataset.id = b.id; log.prepend(tr); }
  tr.classList.toggle("new", isNew);
  const [label, cls] = b.tooLong ? ["res.tooLong", "bad"] : b.overtime && b.status === "clean" ? ["res.overtime", "bad"] : RESULT[b.status];
  tr.innerHTML = `<td>${b.id}</td><td>${clock(b.tIn)}</td><td class="num">${mm(b.lenIn)}</td>` +
    `<td>${b.tOut ? clock(b.tOut) : ""}</td><td class="num">${b.lenOut ? mm(b.lenOut) : ""}</td>` +
    `<td class="num delta ${b.status === "mismatch" ? "bad" : ""}">${b.delta == null ? "" : t("unit.mm", { n: signed(b.delta) })}</td>` +
    `<td class="num ${b.overtime ? "bad" : ""}">${b.dwellS ? sec(b.dwellS) : ""}</td><td><span class="res ${cls}">${t(label)}</span></td>`;
}

function renderStatus() {
  const st = mon.state(), el = $("#status");
  const s = flags.length ? "fault" : finished ? "complete" : st.stopped ? "stopped" : st.slow ? "slow" : "running";
  el.dataset.state = s === "slow" ? "stopped" : s;
  el.textContent = t(`status.${s}`);
}

function readout(id, on, state, line) {
  const el = $(id);
  el.classList.toggle("on", on);
  el.querySelector('[data-k="state"]').textContent = state;
  el.querySelector('[data-k="line"]').textContent = line;
}

function render() {
  const st = mon.state();
  const under = (x) => new Set(sim.boards.filter((b) => b.lead >= x && b.lead - b.len - 60 <= x).map((b) => b.id));
  const flagged = new Set([...rows.values()].filter((b) => b.status === "missing" || b.status === "mismatch").map((b) => b.id));
  scene.draw({
    travel: sim.travel, boards: sim.boards, s1: st.s1, s2: st.s2, flagged,
    measuring: new Set([...under(LAYOUT.s1X), ...under(LAYOUT.s2X)]),
    hoodWarn: [...rows.values()].some((b) => b.status === "missing"),
  });

  const count = st.count.toLocaleString("en-US");
  const lastIn = [...rows.values()].at(-1);
  readout("#r-s1", st.s1, t(st.s1 ? "st.blocked" : "st.clear"),
    st.s1 ? t("rd.measuring", { n: fmt1(st.measuringIn) }) : lastIn ? t("rd.last", { id: lastIn.id, n: fmt1(lastIn.lenIn) }) : t("rd.waiting"));
  readout("#r-enc", st.encoderFault || st.slow, st.encoderFault ? t("st.nopulse") : t("rd.speed", { v: mmin(st.speed) }),
    st.encoderFault ? t("rd.encStuck", { c: count }) : t("rd.enc", { v: fmt1(st.speed), c: count }));
  const out = [...rows.values()].filter((b) => b.lenOut).sort((a, b) => a.tOut - b.tOut).at(-1);
  readout("#r-s2", st.s2, t(st.s2 ? "st.blocked" : "st.clear"),
    st.s2Jam ? t("rd.jam")
      : st.s2 ? (st.exiting ? t("rd.measuringId", { id: st.exiting.id, n: fmt1(st.measuringOut) }) : t("rd.measuring", { n: fmt1(st.measuringOut) }))
      : out ? t("rd.last", { id: out.id, n: fmt1(out.lenOut) }) : t("rd.waiting"));
  renderStatus();
  drawTrace();
  if (explain) placards.update(placardView(st));
}

// What the three placards say right now, in plain words, from the same state the dashboard uses.
function placardView(st) {
  const mmc = mon.config.mmPerCount, round = whole;
  const lastIn = [...rows.values()].at(-1);
  const nextId = lastIn ? lastIn.id + 1 : mon.config.firstId;
  const s1 = {
    mini: { measuring: st.s1, mm: st.measuringIn ?? 0, lastMm: lastIn?.lenIn, blocked: st.s1 },
    live: st.s1Jam ? t("pl.s1.jam") : st.s1 ? t("pl.s1.measuring", { id: nextId, n: fmt1(st.measuringIn) })
      : lastIn ? t("pl.s1.last", { id: lastIn.id, n: fmt1(lastIn.lenIn) }) : t("pl.s1.wait"),
    active: st.s1, warn: st.s1Jam || (lastIn?.tooLong && lastIn.status === "inside"), pulseKey: lastIn?.id,
  };
  const inside = st.inside.length + (st.exiting ? 1 : 0);
  const due = [...st.inside].sort((a, b) => a.due - b.due)[0];
  const enc = {
    mini: { belt: sim.travel, wheel: st.count * mmc },
    live: st.encoderFault ? t("pl.enc.fault") : st.stopped ? t("pl.enc.stopped") : st.slow ? t("pl.enc.slow", { v: mmin(st.speed) })
      : inside ? t("pl.enc.live", { v: mmin(st.speed), k: inside }) : t("pl.enc.speed", { v: mmin(st.speed) }),
    // A board flagged as not exiting may still be physically inside, so never claim the chamber is empty then.
    live2: st.encoderFault ? "" : due ? t("pl.enc.next", { id: due.id, n: round(Math.max(0, (due.due - st.count) * mmc)) })
      : inside || lastOut?.status === "missing" ? "" : t("pl.enc.empty"),
    active: st.speed > 1 && !st.encoderFault, warn: st.encoderFault || st.slow,
  };
  const b = st.exiting || lastOut;
  const state = st.exiting ? "measuring" : lastOut?.status;
  const s2 = {
    mini: { lenIn: b?.lenIn, lenOut: st.exiting ? null : lastOut?.lenOut, measuringOut: st.exiting && st.s2 ? st.measuringOut : null, state },
    live: st.s2Jam ? t("pl.s2.jam")
      : st.exiting ? t("pl.s1.measuring", { id: st.exiting.id, n: fmt1(st.measuringOut ?? 0) })
      : !lastOut ? t("pl.s2.wait")
      : lastOut.status === "missing" ? t("pl.s2.missing", { id: lastOut.id, n: round((st.count - lastOut.due) * mmc) })
      : lastOut.status === "unconfirmed" ? t("pl.s2.unconfirmed", { id: lastOut.id })
      : t(`pl.s2.${lastOut.status}`, { id: lastOut.id, a: fmt1(lastOut.lenIn), b: fmt1(lastOut.lenOut) }),
    active: st.s2, warn: st.s2Jam || ["missing", "mismatch", "unconfirmed"].includes(lastOut?.status),
    pulseKey: lastOut ? lastOut.id + lastOut.status : null,
  };
  // The back of each placard: the same numbers as a worked sum, in encoder clicks.
  // A row is [label, number] or [sum] (a full-width line).
  const PPR = 1000, D = 50, c = mmc.toFixed(3), n = whole;
  const travelC = Math.round(DEFAULTS.sensorGapMm / mmc), winC = Math.round(DEFAULTS.windowMm / mmc);
  const holes = t("mx.holes", { g: DEFAULTS.minGapMm });
  if (st.s1) {
    const k = st.count - st.riseIn;
    s1.back = { rows: [[t("mx.blockedAt"), n(st.riseIn)], [t("mx.now"), n(st.count)],
      [t("mx.eqClicks", { b: n(st.count), a: n(st.riseIn), n: n(k) })], [t("mx.eqSoFar", { n: n(k), c, v: fmt1(st.measuringIn) })]],
      note: holes, ruler: { a: st.riseIn, b: st.count } };
  } else if (lastIn) {
    const { lead, trail } = lastIn.cin, k = trail - lead;
    s1.back = { rows: [[t("mx.blockedAt"), n(lead)], [t("mx.openAt"), n(trail)],
      [t("mx.eqClicks", { b: n(trail), a: n(lead), n: n(k) })], [t("mx.eqLen", { n: n(k), c, v: fmt1(lastIn.lenIn) })]],
      note: holes, ruler: { a: lead, b: trail } };
  } else s1.back = { rows: [], note: t("pl.s1.wait") };

  const oneClick = [t("mx.oneClickEq", { d: D, p: n(PPR), m: c })];
  enc.back = due
    ? { rows: [oneClick, [t("mx.entered", { id: due.id }), n(due.cin.lead)],
        [t("mx.dueEq", { a: n(due.cin.lead), n: n(travelC), due: n(due.due) })], [t("mx.now"), n(st.count)]],
      note: t("mx.encNote", { mm: n(DEFAULTS.sensorGapMm), n: n(travelC) }), ruler: { a: due.cin.lead, b: due.due, marks: [st.count] } }
    : { rows: [oneClick], note: t("mx.encNote", { mm: n(DEFAULTS.sensorGapMm), n: n(travelC) }) };

  const ok = { w: n(winC), t: DEFAULTS.lengthTolMm };
  if (st.exiting) {
    const e = st.exiting, k = st.count - e.cout.lead;
    s2.back = { rows: [[t("mx.due"), n(e.due)], [t("mx.arrived"), n(e.cout.lead)],
      [t("mx.offEq", { n: n(Math.abs(e.cout.lead - e.due)), ...ok })], [t("mx.eqSoFar", { n: n(k), c, v: fmt1(st.measuringOut ?? 0) })]],
      note: t("mx.r.measuring"), ruler: { a: e.cout.lead, b: st.count, marks: [e.due] } };
  } else if (lastOut?.cout?.trail != null) {
    const o = lastOut, k = o.cout.trail - o.cout.lead;
    s2.back = { rows: [[t("mx.due"), n(o.due)], [t("mx.arrived"), n(o.cout.lead)],
      [t("mx.offEq", { n: n(Math.abs(o.cout.lead - o.due)), ...ok })], [t("mx.lenOutEq", { n: n(k), c, v: fmt1(o.lenOut) })],
      [t("mx.inOutEq", { a: fmt1(o.lenIn), b: fmt1(o.lenOut), d: signed(o.delta), ...ok })]],
      note: t(`mx.r.${o.status}`), ruler: { a: o.cout.lead, b: o.cout.trail, marks: [o.due] } };
  } else if (lastOut) {
    const o = lastOut, late = st.count - o.due;
    s2.back = { rows: [[t("mx.due"), n(o.due)], [t("mx.now"), n(st.count)], [t("mx.lateEq", { n: n(late), v: whole(late * mmc) })]],
      note: t(`mx.r.${o.status}`), ruler: { a: o.due, marks: [st.count] } };
  } else s2.back = { rows: [], note: t("pl.s2.wait") };

  return { s1, enc, s2 };
}

// Leader lines from each placard down to its part, and the numbered pins on the drawing.
const anchors = scene.anchors();
for (const [p, [x, y]] of Object.entries(anchors)) {
  const pin = stage.querySelector(`[data-pin="${p}"]`);
  pin.style.left = `${x / 10}%`;
  pin.style.top = `${(y / 332) * 100}%`;
}
function layoutLeaders() {
  const ex = $("#exhibit").getBoundingClientRect(), sv = stage.querySelector("svg").getBoundingClientRect(), k = sv.width / 1000;
  let d = "";
  for (const p of ["s1", "enc", "s2"]) {
    const pr = $(`[data-p="${p}"]`).getBoundingClientRect();
    const x0 = pr.left + pr.width / 2 - ex.left, y0 = pr.bottom - ex.top;
    const ax = sv.left - ex.left + anchors[p][0] * k, ay = sv.top - ex.top + anchors[p][1] * k - 12;
    const ym = y0 + 12;
    d += `M${x0.toFixed(1)} ${y0.toFixed(1)}V${ym.toFixed(1)}H${ax.toFixed(1)}V${ay.toFixed(1)}`;
  }
  const svg = $("#leaders");
  svg.setAttribute("viewBox", `0 0 ${ex.width.toFixed(1)} ${ex.height.toFixed(1)}`);
  svg.innerHTML = `<path d="${d}"/>`;
}
new ResizeObserver(layoutLeaders).observe($("#exhibit"));

// Full screen: one button that toggles. Hidden where the browser has no full screen support (for example iPhone Safari).
const fsBtn = $("#fullscreen");
fsBtn.hidden = !document.fullscreenEnabled;
function syncFullscreen() {
  const on = !!document.fullscreenElement;
  fsBtn.setAttribute("aria-pressed", String(on));
  fsBtn.querySelector("span").dataset.i18n = on ? "demo.fsExit" : "demo.fs";
  fsBtn.querySelector("span").textContent = t(on ? "demo.fsExit" : "demo.fs");
}
fsBtn.addEventListener("click", () => {
  (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
});
document.addEventListener("fullscreenchange", () => { syncFullscreen(); layoutLeaders(); });

function syncExplain() {
  document.body.classList.toggle("no-explain", !explain);
  $("#explain").setAttribute("aria-pressed", String(explain));
}
$("#explain").addEventListener("click", () => { explain = !explain; syncExplain(); syncUrl(); if (explain) { render(); layoutLeaders(); } });

function drawTrace() {
  const svg = $("#trace"), now = sim.t, t0 = now - WINDOW;
  const X = (s) => ((s - t0) / WINDOW) * 1000;
  const lane = (i, v) => 20 + i * 55 + (v ? 0 : 30);
  const step = (edges, i) => {
    let d = "", v = 0;
    for (const [s, val] of edges) {
      if (s < t0) { v = val; continue; }
      d += d ? `L${X(s).toFixed(1)} ${lane(i, v)}L${X(s).toFixed(1)} ${lane(i, val)}` : `M0 ${lane(i, v)}L${X(s).toFixed(1)} ${lane(i, v)}L${X(s).toFixed(1)} ${lane(i, val)}`;
      v = val;
    }
    return (d || `M0 ${lane(i, v)}`) + `L1000 ${lane(i, v)}`;
  };
  const spd = trace.speed.filter(([s]) => s >= t0).map(([s, v]) => `${X(s).toFixed(1)} ${(160 - (v / 60) * 40).toFixed(1)}`);
  svg.innerHTML =
    [50, 105, 160].map((y) => `<path class="lane" d="M0 ${y}L1000 ${y}"/>`).join("") +
    `<path class="sig" d="${step(trace.s1, 0)}"/><path class="sig" d="${step(trace.s2, 1)}"/>` +
    (spd.length ? `<path class="spd" d="M${spd.join("L")}"/>` : "");
}

function tick(dt) {
  if (!running) return false;
  let left = Math.min(dt, 0.05) * scale;
  while (left > 1e-9) {
    const h = Math.min(STEP, left); left -= h;
    sim.step(h);
    const sig = sim.signals();
    if (+sig.s1 !== trace.s1.at(-1)[1]) trace.s1.push([sig.t, +sig.s1]);
    if (+sig.s2 !== trace.s2.at(-1)[1]) trace.s2.push([sig.t, +sig.s2]);
    for (const e of mon.update(sig)) handle(e);
  }
  trace.speed.push([sim.t, mon.state().speed]);
  for (const k of ["s1", "s2", "speed"]) while (trace[k].length > 2 && trace[k][1][0] < sim.t - WINDOW) trace[k].shift();
  const st = mon.state();
  // Over once every board is loaded and either the belt is empty or the logic has accounted for every board.
  if (sim.done() && (!sim.boards.length || (!st.inside.length && !st.exiting))) { running = false; finished = true; syncPause(); }
  render();
  return running;
}

start(key);
relabel();
route();
syncExplain();
placards.enter();
loop = HL.register(document.querySelector("main"), tick);
