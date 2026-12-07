// Sample data: a simulated belt that produces the same three signals the real
// sensors will (beam 1 bit, beam 2 bit, encoder count). Delete this file once
// real readings arrive; monitor.js does not depend on it.
import { DEFAULTS } from "./monitor.js";

// World units are millimetres. x runs along the belt, y across it.
export const LAYOUT = {
  beltW: 600,
  entry: [0, 760],
  chamber: [780, 1940],
  exit: [1960, 2700],
  s1X: 720,
  s2X: 720 + DEFAULTS.sensorGapMm,
  rollers: [870, 1070, 1270, 1470, 1670, 1870],
  rollerR: 20,
  encoderRoller: 2, // index of the roller the encoder is mounted on
};

const SPEED = 50;       // mm/s, 3.0 m/min
const GAP = 100;        // mm from one board's trailing edge to the next board's leading edge at loading
const HOLE_W = 4;       // mm, a drilled hole the beam can see through

// Up to four boards per run; the third is PCB 127120.
const MIX = [
  { len: 508, w: 406, holes: [60, 190, 330, 450] },
  { len: 457, w: 406, holes: [80, 240, 400] },
  { len: 508, w: 406, holes: [70, 210, 300, 440] },
  { len: 406, w: 305, holes: [90, 260] },
];

// group: "board" for faults with one board, "line" for faults with the conveyor or its sensors.
// Labels and notes live in i18n.js under scn.<key>.
// monitor: settings for this run's chamber, passed to createMonitor.
export const SCENARIOS = {
  normal: { group: "board" },
  stuck: { group: "board", fault: { stuckAt: 1500 }, boards: 3 },
  skew: { group: "board", fault: { skewAt: 1300, deg: 6 } },
  touch: { group: "board", touch: 2 },
  stop: { group: "line", stop: { atTravel: 2300, forS: 16 } },
  slow: {
    group: "line",
    slow: { atTravel: 1800, forS: 40, to: 30 }, monitor: { maxDwellS: 28 },
  },
  encoder: { group: "line", encoderDeadAt: 2350 },
  blocked: { group: "line", lensAt: 2300 },
};

export function createSim(key) {
  const sc = SCENARIOS[key];
  const boards = [], total = sc.boards ?? MIX.length;
  let t = 0, travel = 0, enc = 0, speed = SPEED, spawned = 0, stopUntil = null, slowUntil = null;

  function covers(b, x) {
    const half = (b.len * Math.cos(b.ang) + b.w * Math.sin(b.ang)) / 2;
    const cx = b.lead - b.len / 2;
    if (Math.abs(x - cx) > half) return false;
    return !(b.ang === 0 && b.holes.some((h) => x <= b.lead - h && x >= b.lead - h - HOLE_W));
  }

  function step(dt) {
    t += dt;
    if (sc.stop && stopUntil === null && travel >= sc.stop.atTravel) stopUntil = t + sc.stop.forS;
    if (sc.slow && slowUntil === null && travel >= sc.slow.atTravel) slowUntil = t + sc.slow.forS;
    const target = stopUntil !== null && t < stopUntil ? 0 : slowUntil !== null && t < slowUntil ? sc.slow.to : SPEED;
    const a = 60 * dt; // mm/s², so stops and starts ramp like a real drive
    speed += Math.max(-a, Math.min(a, target - speed));
    const d = speed * dt;
    travel += d;
    if (!(sc.encoderDeadAt && travel >= sc.encoderDeadAt)) enc += d; // the encoder's own view of the belt

    // Load the next board once the last one has moved on far enough to leave the gap (none when boards touch).
    const prev = boards.at(-1);
    if (spawned < total && (!prev || prev.lead - prev.len >= MIX[spawned].len + 10 + (spawned === sc.touch ? 0 : GAP))) {
      const m = MIX[spawned];
      boards.push({ ...m, id: DEFAULTS.firstId + spawned, lead: m.len + 10, ang: 0, stuck: false });
      spawned++;
    }
    for (let i = boards.length - 1; i >= 0; i--) {
      const b = boards[i];
      const faulty = b.id === DEFAULTS.firstId + 2 && sc.fault;
      if (faulty && sc.fault.stuckAt && b.lead >= sc.fault.stuckAt) b.stuck = true;
      if (!b.stuck) b.lead += d;
      if (faulty && sc.fault.skewAt) {
        const k = Math.max(0, Math.min(1, (b.lead - sc.fault.skewAt) / 220));
        b.ang = (sc.fault.deg * Math.PI / 180) * k * k * (3 - 2 * k);
      }
      if (b.lead >= LAYOUT.exit[1] - 10) boards.splice(i, 1); // picked off at the end of the exit belt
    }
  }

  const signals = () => ({
    t,
    s1: boards.some((b) => covers(b, LAYOUT.s1X)),
    s2: boards.some((b) => covers(b, LAYOUT.s2X)) || (!!sc.lensAt && travel >= sc.lensAt),
    count: Math.floor(enc / DEFAULTS.mmPerCount),
  });

  // Done once every board is loaded and nothing is left moving on the belt.
  const done = () => spawned === total && boards.every((b) => b.stuck);

  return { step, signals, done, boards, get travel() { return travel; }, get t() { return t; } };
}
