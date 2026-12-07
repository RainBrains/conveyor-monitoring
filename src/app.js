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
let sim, mon, running, finished, base, rows, flags, lastMatch, trace, loop, open;

// Scenario buttons
const group = $("#scenarios");
for (const [g, name] of [["board", "Board faults"], ["line", "Line faults"]]) {
  const box = document.createElement("div");
  box.className = "scn-group"; box.setAttribute("role", "group"); box.setAttribute("aria-label", name);
  box.innerHTML = `<span class="scn-label" aria-hidden="true">${name}</span>`;
  for (const [k, s] of Object.entries(SCENARIOS).filter(([, s]) => s.group === g)) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "bar-btn"; b.dataset.k = k; b.textContent = s.label;
    b.addEventListener("click", () => start(k));
    box.appendChild(b);
  }
  group.appendChild(box);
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
  mon = createMonitor(SCENARIOS[k].monitor);
  running = true; finished = false; base = Date.now();
  rows = new Map(); flags = []; lastMatch = null; open = {};
  trace = { s1: [[0, 0]], s2: [[0, 0]], speed: [] };
  $("#log").innerHTML = '<tr class="empty"><td colspan="8">Boards appear here once they have passed sensor 1.</td></tr>';
  renderFlags();
  $("#last-match").textContent = "No boards through yet.";
  syncPause();
  if (loop) loop.wake();
}

const clock = (t) => new Date(base + t * 1000).toLocaleTimeString("en-GB", { hour12: false });

function raise(kind, title, body, t) {
  const f = { kind, title, body, at: clock(t) };
  flags.unshift(f);
  renderFlags();
  return f;
}
// A condition that clears on its own (speed back, pulses back) keeps its flag, with the time it cleared.
function settle(kind, text, t) {
  if (!open[kind]) return;
  open[kind].body += ` ${text} at ${clock(t)}.`;
  open[kind] = null;
  renderFlags();
}
const mmin = (mmS) => (mmS * 0.06).toFixed(2);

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
      if (b.status === "unconfirmed") raise("unconfirmed", `PCB ${b.id} not confirmed at the exit`,
        "Sensor 2 is blocked, so this board could not be checked. It has probably left the chamber: confirm by hand.", e.t);
      else raise("missing", `PCB ${b.id} did not exit the chamber`,
        `It should have reached sensor 2 after ${fmt1(DEFAULTS.sensorGapMm)} mm of belt travel. The belt has moved ${fmt1(DEFAULTS.sensorGapMm + b.overdueMm)} mm and sensor 2 has not seen it. The board is still inside or has fallen off the rollers.`, e.t);
      break;
    case "overtime":
      renderRow(b);
      raise("overtime", `PCB ${b.id} spent too long in the chamber`,
        `${fmt1(b.dwellS)} s between the beams; the limit for this chamber is ${fmt1(mon.config.maxDwellS)} s. It may be over-processed: set it aside for checking.`, e.t);
      break;
    case "slow": {
      const c = mon.config;
      open.slow = raise("slow", "Conveyor running slow",
        `The encoder reads ${mmin(e.speed)} m/min, under ${Math.round(c.slowRatio * 100)}% of the set ${mmin(c.setSpeedMmS)} m/min for more than ${c.slowAfterS} s. ` +
        (c.maxDwellS != null ? `This chamber is a timed process, so boards inside now may go over the ${fmt1(c.maxDwellS)} s limit; they will be named as they leave.` : "Board lengths and matching are not affected."), e.t);
      break;
    }
    case "speed-ok": settle("slow", `Back above ${mmin(mon.config.setSpeedMmS * mon.config.slowRatio)} m/min`, e.t); break;
    case "encoder-fault":
      e.boards.forEach((x) => renderRow(x));
      open.encoder = raise("encoder", "Encoder fault: no pulses while boards are moving",
        `Sensor ${e.sensor} changed while the encoder count had not moved for ${fmt1(e.quietS)} s, so the belt is running but not being counted. Check the encoder cable and coupling. Lengths and matching are paused until pulses return, and boards inside are marked not confirmed.`, e.t);
      break;
    case "encoder-ok": settle("encoder", "Pulses returned", e.t); break;
    case "exit-blocked":
      if (b) renderRow(b);
      raise("exit", "Sensor 2 blocked for too long",
        `Blocked for more than ${DEFAULTS.maxBoardMm} mm of belt travel, longer than any board. Clean or realign the sensor. Boards are not confirmed at the exit until it clears.`, e.t);
      break;
    case "unexpected":
      raise("unexpected", "Unexpected board at sensor 2", "Sensor 2 saw a board that no board at sensor 1 accounts for.", e.t); break;
    case "entry-blocked":
      raise("entry", "Sensor 1 blocked too long", `Blocked for more than ${DEFAULTS.maxBoardMm} mm of belt travel, longer than any board: two boards touching, or a jam at the entry. If two boards went in together, PCB numbers after this one are off by one.`, e.t); break;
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
  mismatch: ["Size mismatch", "bad"], missing: ["Did not exit", "bad"], unconfirmed: ["Not confirmed", "bad"],
};
function renderRow(b, isNew = false) {
  const log = $("#log");
  log.querySelector(".empty")?.remove();
  let tr = log.querySelector(`[data-id="${b.id}"]`);
  if (!tr) { tr = document.createElement("tr"); tr.dataset.id = b.id; log.prepend(tr); }
  tr.classList.toggle("new", isNew);
  const [label, cls] = b.tooLong ? ["Too long", "bad"] : b.overtime && b.status === "clean" ? ["Over time", "bad"] : RESULT[b.status];
  const d = b.delta == null ? "" : `${b.delta > 0 ? "+" : ""}${fmt1(b.delta)} mm`;
  tr.innerHTML = `<td>${b.id}</td><td>${clock(b.tIn)}</td><td class="num">${fmt1(b.lenIn)} mm</td>` +
    `<td>${b.tOut ? clock(b.tOut) : ""}</td><td class="num">${b.lenOut ? fmt1(b.lenOut) + " mm" : ""}</td>` +
    `<td class="num delta ${b.status === "mismatch" ? "bad" : ""}">${d}</td>` +
    `<td class="num ${b.overtime ? "bad" : ""}">${b.dwellS ? fmt1(b.dwellS) + " s" : ""}</td><td><span class="res ${cls}">${label}</span></td>`;
}

function renderStatus() {
  const st = mon.state(), el = $("#status");
  const s = flags.length ? ["fault", "Fault"] : finished ? ["complete", "Run complete"] : st.stopped ? ["stopped", "Line stopped"] : st.slow ? ["stopped", "Running slow"] : ["running", "Running"];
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
  readout("#r-enc", st.encoderFault || st.slow, st.encoderFault ? "No pulses" : `${mmin(st.speed)} m/min`,
    st.encoderFault ? `Count stuck at ${st.count.toLocaleString("en-US")}` : `${fmt1(st.speed)} mm/s · count ${st.count.toLocaleString("en-US")}`);
  const out = [...rows.values()].filter((b) => b.lenOut).sort((a, b) => a.tOut - b.tOut).at(-1);
  readout("#r-s2", st.s2, st.s2 ? "Blocked" : "Clear",
    st.s2Jam ? "Blocked too long: check the lens" : st.s2 ? `Measuring ${st.exiting ? `PCB ${st.exiting.id}, ` : ""}${fmt1(st.measuringOut)} mm` : out ? `PCB ${out.id}: ${fmt1(out.lenOut)} mm` : "Waiting for a board");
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
  // Over once every board is loaded and either the belt is empty or the logic has accounted for every board.
  if (sim.done() && (!sim.boards.length || (!st.inside.length && !st.exiting))) { running = false; finished = true; syncPause(); }
  render();
  return running;
}

start(key);
loop = HL.register(document.querySelector("main"), tick);
