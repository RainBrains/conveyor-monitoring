// Feeds a .jsonl message log (format: docs/CONCEPT.md section 2.3) through monitor.js
// and prints what the logic decides. Use it on the sample logs, or on a log
// recorded from your own controller.
//
//   node tools/replay.mjs samples/normal.jsonl
//   node tools/replay.mjs samples/slow.jsonl --set maxDwellS=28
//   node tools/replay.mjs my-controller.jsonl --set mmPerCount=0.0785 --set sensorGapMm=1310
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createMonitor, DEFAULTS } from "../src/monitor.js";

// Returns the monitor's events, plus warnings for lines that are not valid messages or lost messages (seq gaps).
export function replay(text, settings = {}) {
  const mon = createMonitor(settings);
  const events = [], warnings = [];
  let s1 = false, s2 = false, t0 = null, lastSeq = null;
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let m;
    try { m = JSON.parse(line); } catch { warnings.push(`line ${i + 1}: not JSON`); return; }
    if (typeof m.t !== "number" || !Number.isFinite(m.count)) { warnings.push(`line ${i + 1}: needs numeric t and count`); return; }
    if (lastSeq !== null && m.seq !== lastSeq + 1) warnings.push(`line ${i + 1}: seq jumped from ${lastSeq} to ${m.seq}`);
    lastSeq = m.seq;
    if (m.type === "edge") {
      if (m.sensor === 1) s1 = !!m.state;
      else if (m.sensor === 2) s2 = !!m.state;
      else { warnings.push(`line ${i + 1}: sensor must be 1 or 2`); return; }
    }
    t0 ??= m.t;
    for (const e of mon.update({ t: m.t - t0, s1, s2, count: m.count })) events.push(e);
  });
  return { events, warnings };
}

const fmt = (e) => {
  const b = e.board;
  // "missing" events carry the board's real status: did not exit, or not confirmed while S2 was blocked.
  const type = e.type === "missing" ? (b.status === "unconfirmed" ? "not-confirmed" : "did-not-exit") : e.type;
  const parts = [`${e.t.toFixed(1).padStart(7)} s  ${type.padEnd(14)}`];
  if (b) parts.push(`PCB ${b.id}  in ${b.lenIn.toFixed(1)} mm` + (b.lenOut != null ? `  out ${b.lenOut.toFixed(1)} mm  time inside ${b.dwellS.toFixed(1)} s` : ""));
  if (e.boards?.length) parts.push(`not confirmed: ${e.boards.map((x) => x.id).join(", ")}`);
  if (e.speed != null) parts.push(`${(e.speed * 0.06).toFixed(2)} m/min`);
  return parts.join("  ");
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) { console.error("usage: node tools/replay.mjs <log.jsonl> [--set name=value ...]"); process.exit(1); }
  const settings = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] !== "--set") continue;
    const [k, v] = (rest[++i] || "").split("=");
    if (!(k in DEFAULTS) || !Number.isFinite(Number(v))) { console.error(`--set ${k}=${v}: unknown setting or not a number`); process.exit(1); }
    settings[k] = Number(v);
  }
  const { events, warnings } = replay(readFileSync(file, "utf8"), settings);
  warnings.forEach((w) => console.warn("warning: " + w));
  events.filter((e) => e.type !== "entering" && e.type !== "exiting").forEach((e) => console.log(fmt(e)));
}
