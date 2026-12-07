import { createMonitor, DEFAULTS } from "./monitor.js";
import { createSim, SCENARIOS, LAYOUT } from "./sim.js";
import { createScene } from "./scene.js";

const SPEEDS = [1, 2, 4, 8]; // playback speed; 1 is real time
const STEP = 0.002;      // s of sim time per signal sample: fine enough to see a 4 mm hole
const WINDOW = 60;       // s of signal history in the trace
const $ = (s) => document.querySelector(s);
const fmt1 = (n) => n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const FLAG_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2.75a.75.75 0 0 1 .75.75v.6l2.1-.7a6 6 0 0 1 4.27.18l.6.26a4.5 4.5 0 0 0 3.36.13l1.67-.6a.75.75 0 0 1 1 .7v9.2a.75.75 0 0 1-.48.7l-1.98.72a6 6 0 0 1-4.48-.17l-.6-.26a4.5 4.5 0 0 0-3.2-.13l-2.26.75v6.62a.75.75 0 0 1-1.5 0V3.5A.75.75 0 0 1 5 2.75Z"/></svg>';

const stage = $("#stage");
const scene = createScene(stage.querySelector("svg"));
HL.inject(document);

const params = new URLSearchParams(location.search);
let key = params.get("scenario");
if (!SCENARIOS[key]) key = "normal";
let scale = SPEEDS.includes(+params.get("speed")) ? +params.get("speed") : 8;
const syncUrl = () => history.replaceState(null, "", `?scenario=${key}&speed=${scale}`);
const syncSpeed = () => document.querySelectorAll("#speeds button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.s === scale)));
document.querySelectorAll("#speeds button").forEach((b) => b.addEventListener("click", () => { scale = +b.dataset.s; syncSpeed(); syncUrl(); }));
syncSpeed();
let sim, mon, running, finished, base, rows, flags, lastMatch, trace, loop;

// Scenario buttons
const group = $("#scenarios");
for (const [k, s] of Object.entries(SCENARIOS)) {
  const b = document.createElement("button");
  b.type = "button"; b.className = "bar-btn"; b.dataset.k = k; b.textContent = s.label;
  b.addEventListener("click", () => start(k));
  group.appendChild(b);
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
  p.setAttribute("aria-label", running ? "Pause" : "Play");
  p.innerHTML = running
    ? '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5v9M10.5 3.5v9"/></svg>'
    : '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.2v9.6L12.5 8Z"/></svg>';
}

function start(k) {
  key = k;
  syncUrl();
  group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.k === k)));
  $("#scenario-note").textContent = `${SCENARIOS[k].label}. ${SCENARIOS[k].note}`;
  sim = createSim(k);
  mon = createMonitor();
  running = true; finished = false; base = Date.now();
  rows = new Map(); flags = []; lastMatch = null;
  trace = { s1: [[0, 0]], s2: [[0, 0]], speed: [] };
  $("#log").innerHTML = '<tr class="empty"><td colspan="7">Boards appear here once they have passed sensor 1.</td></tr>';
  renderFlags();
  $("#last-match").textContent = "No boards through yet.";
  syncPause();
  if (loop) loop.wake();
}

const clock = (t) => new Date(base + t * 1000).toLocaleTimeString("en-GB", { hour12: false });

function raise(kind, title, body, t) {
  flags.unshift({ n: Math.random().toString(36).slice(2), kind, title, body, at: clock(t) });
  renderFlags();
}

function handle(e) {
  const b = e.board;
  switch (e.type) {
    case "entered":
      rows.set(b.id, b); renderRow(b, true); break;
    case "clean":
      renderRow(b);
      lastMatch = `<b>PCB ${b.id}</b> entered and exited cleanly: ${fmt1(b.lenIn)} mm in, ${fmt1(b.lenOut)} mm out.`;
      $("#last-match").innerHTML = lastMatch; break;
    case "mismatch":
      renderRow(b);
      raise("mismatch", `PCB ${b.id} left the chamber a different size`,
        `It measured ${fmt1(b.lenIn)} mm going in and ${fmt1(b.lenOut)} mm coming out (${b.delta > 0 ? "+" : ""}${fmt1(b.delta)} mm). Check for a skewed, broken or stacked board.`, e.t);
      break;
    case "missing":
      renderRow(b);
      raise("missing", `PCB ${b.id} did not exit the chamber`,
        `It should have reached sensor 2 after ${fmt1(DEFAULTS.sensorGapMm)} mm of belt travel. The belt has moved ${fmt1(DEFAULTS.sensorGapMm + b.overdueMm)} mm and sensor 2 has not seen it. The board is still inside or has fallen off the rollers.`, e.t);
      break;
    case "unexpected":
      raise("unexpected", "Unexpected board at sensor 2", "Sensor 2 saw a board that no board at sensor 1 accounts for.", e.t); break;
    case "entry-blocked":
      raise("entry", "Sensor 1 blocked too long", `Blocked for more than ${DEFAULTS.maxBoardMm} mm of travel: boards touching, or a jam at the entry.`, e.t); break;
  }
}

function renderFlags() {
  const box = $("#alerts");
  box.innerHTML = "";
  for (const f of flags) {
    const el = document.createElement("div");
    el.className = "flag"; el.setAttribute("role", "alert");
    el.innerHTML = `${FLAG_ICON}<h3>${f.title} <time>${f.at}</time></h3><button type="button">Acknowledge</button><p>${f.body}</p>`;
    el.querySelector("button").addEventListener("click", () => { flags = flags.filter((x) => x !== f); renderFlags(); renderStatus(); });
    box.appendChild(el);
  }
}

const RESULT = {
  inside: ["In chamber", "wait"], exiting: ["Exiting", "wait"], clean: ["Clean", ""],
  mismatch: ["Size mismatch", "bad"], missing: ["Did not exit", "bad"],
};
function renderRow(b, isNew = false) {
  const log = $("#log");
  log.querySelector(".empty")?.remove();
  let tr = log.querySelector(`[data-id="${b.id}"]`);
  if (!tr) { tr = document.createElement("tr"); tr.dataset.id = b.id; log.prepend(tr); }
  tr.classList.toggle("new", isNew);
  const [label, cls] = RESULT[b.status];
  const d = b.delta == null ? "" : `${b.delta > 0 ? "+" : ""}${fmt1(b.delta)} mm`;
  tr.innerHTML = `<td>${b.id}</td><td>${clock(b.tIn)}</td><td class="num">${fmt1(b.lenIn)} mm</td>` +
    `<td>${b.tOut ? clock(b.tOut) : ""}</td><td class="num">${b.lenOut ? fmt1(b.lenOut) + " mm" : ""}</td>` +
    `<td class="num delta ${b.status === "mismatch" ? "bad" : ""}">${d}</td><td><span class="res ${cls}">${label}</span></td>`;
}

function renderStatus() {
  const st = mon.state(), el = $("#status");
  const s = flags.length ? ["fault", "Fault"] : finished ? ["complete", "Run complete"] : st.stopped ? ["stopped", "Line stopped"] : ["running", "Running"];
  el.dataset.state = s[0]; el.textContent = s[1];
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

  const lastIn = [...rows.values()].at(-1);
  readout("#r-s1", st.s1, st.s1 ? "Blocked" : "Clear",
    st.s1 ? `Measuring ${fmt1(st.measuringIn)} mm` : lastIn ? `PCB ${lastIn.id}: ${fmt1(lastIn.lenIn)} mm` : "Waiting for a board");
  const mmin = st.speed * 0.06;
  readout("#r-enc", false, `${mmin.toFixed(2)} m/min`, `${fmt1(st.speed)} mm/s · count ${st.count.toLocaleString("en-US")}`);
  const out = [...rows.values()].filter((b) => b.lenOut).sort((a, b) => a.tOut - b.tOut).at(-1);
  readout("#r-s2", st.s2, st.s2 ? "Blocked" : "Clear",
    st.s2 ? `Measuring ${st.exiting ? `PCB ${st.exiting.id}, ` : ""}${fmt1(st.measuringOut)} mm` : out ? `PCB ${out.id}: ${fmt1(out.lenOut)} mm` : "Waiting for a board");
  renderStatus();
  drawTrace();
}

function drawTrace() {
  const svg = $("#trace"), now = sim.t, t0 = now - WINDOW;
  const X = (t) => ((t - t0) / WINDOW) * 1000;
  const lane = (i, v) => 20 + i * 55 + (v ? 0 : 30);
  const step = (edges, i) => {
    let d = "", v = 0;
    for (const [t, val] of edges) {
      if (t < t0) { v = val; continue; }
      d += d ? `L${X(t).toFixed(1)} ${lane(i, v)}L${X(t).toFixed(1)} ${lane(i, val)}` : `M0 ${lane(i, v)}L${X(t).toFixed(1)} ${lane(i, v)}L${X(t).toFixed(1)} ${lane(i, val)}`;
      v = val;
    }
    return (d || `M0 ${lane(i, v)}`) + `L1000 ${lane(i, v)}`;
  };
  const spd = trace.speed.filter(([t]) => t >= t0).map(([t, s]) => `${X(t).toFixed(1)} ${(160 - (s / 60) * 40).toFixed(1)}`);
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
  if (sim.done() && !st.inside.length && !st.exiting) { running = false; finished = true; syncPause(); }
  render();
  return running;
}

start(key);
loop = HL.register(document.querySelector("main"), tick);
