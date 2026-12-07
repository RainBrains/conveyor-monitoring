// Run with: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMonitor, DEFAULTS } from "../src/monitor.js";

const S1 = 720, S2 = S1 + DEFAULTS.sensorGapMm;

// Drives the monitor with a belt that moves 0.1 mm per step. Each board is
// { lead, len, holes?, stopAt?, lenAfter? }; positions are mm along the belt.
function run(boards, { mm = 6000, pauseAt = null, pauseSteps = 0 } = {}) {
  const m = createMonitor();
  const events = [];
  let travel = 0, t = 0;
  const blocked = (x) => boards.some((b) => {
    const len = b.lenAfter && b.lead > S1 + 600 ? b.lenAfter : b.len;
    if (x > b.lead || x < b.lead - len) return false;
    return !(b.holes || []).some((h) => x <= b.lead - h && x >= b.lead - h - 4);
  });
  for (let i = 0; travel < mm; i++) {
    const moving = !(pauseAt !== null && travel >= pauseAt && pauseSteps-- > 0);
    t += 0.002;
    if (moving) {
      travel += 0.1;
      for (const b of boards) if (!(b.stopAt && b.lead >= b.stopAt)) b.lead += 0.1;
    }
    const count = Math.floor(travel / DEFAULTS.mmPerCount);
    events.push(...m.update({ t, s1: blocked(S1), s2: blocked(S2), count }));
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
