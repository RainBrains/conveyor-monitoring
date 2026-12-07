// Writes samples/normal.jsonl and samples/stuck.jsonl (the two offered as downloads): the simulator's signals as controller messages
// in the format of docs/CONCEPT.md section 2.3 (one per edge, one heartbeat per 100 ms).
// Run from the repo root: node tools/make-samples.mjs
import { writeFileSync, mkdirSync } from "node:fs";
import { createSim } from "../src/sim.js";

const STEP = 0.002;      // s of simulated time per sample, fine enough to see a 4 mm hole
const BEAT = 0.1;        // s between heartbeats
const EPOCH = 1765100000; // a fixed start time, so the files do not change between runs
const MAX_S = 200;

mkdirSync("samples", { recursive: true });
for (const key of ["normal", "stuck"]) {
  const sim = createSim(key);
  const out = [];
  let seq = 0, s1 = false, s2 = false, nextBeat = 0, emptyFor = 0;
  const msg = (m) => out.push(JSON.stringify({ line: "L3-C1", seq: seq++, t: +(EPOCH + sim.t).toFixed(3), ...m }));
  while (sim.t < MAX_S) {
    sim.step(STEP);
    const sig = sim.signals();
    if (sig.s1 !== s1) { s1 = sig.s1; msg({ type: "edge", sensor: 1, state: +s1, count: sig.count }); }
    if (sig.s2 !== s2) { s2 = sig.s2; msg({ type: "edge", sensor: 2, state: +s2, count: sig.count }); }
    if (sim.t >= nextBeat) { nextBeat += BEAT; msg({ type: "beat", count: sig.count }); }
    // Stop 20 s after the last board has left or stuck: long enough for a stuck board to fall overdue.
    emptyFor = sim.done() ? emptyFor + STEP : 0;
    if (emptyFor > 20) break;
  }
  writeFileSync(`samples/${key}.jsonl`, out.join("\n") + "\n");
  console.log(`samples/${key}.jsonl  ${out.length} messages`);
}
