// Run with: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createMonitor, DEFAULTS } from "../src/monitor.js";
import { replay } from "../src/replay.mjs";

const S1 = 720, S2 = S1 + DEFAULTS.sensorGapMm;

// Drives the monitor with a belt that moves 0.1 mm per step. Each board is
// { lead, len, holes?, stopAt?, lenAfter? }; positions are mm along the belt.
function run(boards, { mm = 6000, pauseAt = null, pauseSteps = 0, step = 0.1, slowAt = null, encDeadAt = null, lensAt = null, opts = {} } = {}) {
  const m = createMonitor(opts);
  const events = [];
  let travel = 0, enc = 0, t = 0;
  const blocked = (x) => boards.some((b) => {
    const len = b.lenAfter && b.lead > S1 + 600 ? b.lenAfter : b.len;
    if (x > b.lead || x < b.lead - len) return false;
    return !(b.holes || []).some((h) => x <= b.lead - h && x >= b.lead - h - 4);
  });
  for (let i = 0; travel < mm; i++) {
    const moving = !(pauseAt !== null && travel >= pauseAt && pauseSteps-- > 0);
    t += 0.002;
    const d = slowAt !== null && travel >= slowAt ? step * 0.6 : step;
    if (moving) {
      travel += d;
      if (encDeadAt === null || travel < encDeadAt) enc += d;
      for (const b of boards) if (!(b.stopAt && b.lead >= b.stopAt)) b.lead += d;
    }
    const count = Math.floor(enc / DEFAULTS.mmPerCount);
    const s2 = blocked(S2) || (lensAt !== null && travel >= lensAt);
    events.push(...m.update({ t, s1: blocked(S1), s2, count }));
  }
  return events;
}
const types = (ev) => ev.map((e) => e.type).filter((x) => x !== "entering" && x !== "exiting");

test("a normal board is measured in and out and matched clean", () => {
  const ev = run([{ lead: 400, len: 508 }]);
  assert.deepEqual(types(ev), ["entered", "clean"]);
  const b = ev.find((e) => e.type === "clean").board;
  assert.equal(b.id, 127118);
  assert.ok(Math.abs(b.lenIn - 508) < 0.5, `lenIn ${b.lenIn}`);
  assert.ok(Math.abs(b.delta) < 0.5);
  // The placards show these counts as the sum behind each length.
  assert.equal(b.lenIn, (b.cin.trail - b.cin.lead) * DEFAULTS.mmPerCount);
  assert.equal(b.lenOut, (b.cout.trail - b.cout.lead) * DEFAULTS.mmPerCount);
  assert.equal(b.due, b.cin.lead + Math.round(DEFAULTS.sensorGapMm / DEFAULTS.mmPerCount));
});

test("drilled holes do not split a board into two", () => {
  const ev = run([{ lead: 400, len: 457, holes: [100, 220, 300] }]);
  assert.deepEqual(types(ev), ["entered", "clean"]);
});

test("a board that never reaches beam 2 is flagged missing, the next one still matches", () => {
  const ev = run([{ lead: 600, len: 457, stopAt: 1300 }, { lead: -500, len: 457 }], { mm: 7000 });
  assert.deepEqual(types(ev), ["entered", "missing", "entered", "clean"]);
  assert.equal(ev.find((e) => e.type === "missing").board.id, 127118);
  assert.equal(ev.find((e) => e.type === "clean").board.id, 127119);
});

test("a board that comes out longer than it went in is a mismatch", () => {
  const ev = run([{ lead: 400, len: 508, lenAfter: 548 }]);
  assert.deepEqual(types(ev), ["entered", "mismatch"]);
});

test("a stopped belt is reported but does not flag the board inside", () => {
  const ev = run([{ lead: 400, len: 508 }], { pauseAt: 1200, pauseSteps: 3000 });
  assert.deepEqual(types(ev), ["entered", "stopped", "resumed", "clean"]);
});

test("a board at beam 2 with nothing due is unexpected", () => {
  const ev = run([{ lead: S2 - 50, len: 300 }], { mm: 1000 });
  assert.ok(types(ev).includes("unexpected"));
});

test("a belt at 60% of set speed is flagged slow, and a timed chamber names the board that stayed too long", () => {
  const ev = run([{ lead: 400, len: 508 }], { slowAt: 800, opts: { maxDwellS: 28 } });
  assert.deepEqual(types(ev), ["entered", "slow", "clean", "overtime"]);
  assert.ok(ev.find((e) => e.type === "overtime").board.dwellS > 40);
});

test("a pass-through chamber flags slow but never overtime", () => {
  const ev = run([{ lead: 400, len: 508 }], { slowAt: 800 });
  assert.deepEqual(types(ev), ["entered", "slow", "clean"]);
});

test("boards moving while the encoder count stands still is an encoder fault", () => {
  const ev = run([{ lead: 400, len: 508 }, { lead: -900, len: 457 }], { encDeadAt: 1500 });
  // Until a board crosses a beam, a dead encoder looks like a stop; the next sensor edge tells them apart.
  assert.ok(types(ev).includes("encoder-fault"));
  assert.ok(!types(ev).includes("clean"));
  assert.ok(!types(ev).includes("unexpected"), "no false flags from a frozen count");
});

test("sensor 2 stuck blocked is flagged, and the board due there is unconfirmed, not missing", () => {
  const ev = run([{ lead: 400, len: 508 }, { lead: -800, len: 457 }], { lensAt: 1900, mm: 7000 });
  assert.ok(types(ev).includes("exit-blocked"));
  const later = ev.filter((e) => e.type === "missing").map((e) => e.board.status);
  assert.deepEqual(later, ["unconfirmed"]);
});

test("two boards touching read as one board too long, and entry is flagged", () => {
  const ev = run([{ lead: 600, len: 457 }, { lead: 143, len: 508 }]);
  assert.ok(types(ev).includes("entry-blocked"));
  assert.ok(ev.find((e) => e.type === "entered").board.tooLong);
  assert.ok(!types(ev).includes("exit-blocked"), "the long board must not be blamed on sensor 2");
});

// The sample logs in samples/ are what the Downloads section offers; they must replay to the same results as the demo.
const sample = (k) => readFileSync(new URL(`../samples/${k}.jsonl`, import.meta.url), "utf8");
test("the normal sample log replays to four clean boards", () => {
  const { events, warnings } = replay(sample("normal"));
  assert.deepEqual(warnings, []);
  assert.deepEqual(events.filter((e) => e.type === "clean").map((e) => e.board.id), [127118, 127119, 127120, 127121]);
});

test("the stuck sample log flags PCB 127120 as did not exit", () => {
  const { events } = replay(sample("stuck"));
  const m = events.find((e) => e.type === "missing");
  assert.equal(m.board.id, 127120);
  assert.equal(m.board.status, "missing");
});

test("replay warns about a lost message and a bad line", () => {
  const { warnings } = replay('{"seq":0,"t":0,"type":"beat","count":0}\n{"seq":2,"t":0.1,"type":"beat","count":5}\nnot json');
  assert.equal(warnings.length, 2);
});
