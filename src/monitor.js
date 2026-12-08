// Turns raw sensor bits and the encoder count into board events.
// No DOM and no simulation in here: this is the part that runs unchanged
// once real sensors are wired in. See docs/CONCEPT.md for the maths.

export const DEFAULTS = {
  mmPerCount: (Math.PI * 50) / 1000, // roller Ø50 mm, 1000-pulse encoder: 0.157 mm per count
  sensorGapMm: 1280,  // beam 1 to beam 2, along the belt
  minGapMm: 12,       // a clear stretch shorter than this is a drilled hole, not the end of a board
  lengthTolMm: 3,     // length in and length out must agree within this
  windowMm: 80,       // a board may reach beam 2 this far early or late
  maxBoardMm: 700,    // blocked longer than this: two boards touching, a jam, or a dirty sensor
  stopAfterS: 2,      // no encoder counts for this long: line stopped
  speedWindowS: 0.5,
  setSpeedMmS: 50,    // the line's set speed (3.0 m/min)
  slowRatio: 0.8,     // below this share of the set speed...
  slowAfterS: 3,      // ...for this long: running slow
  encoderQuietS: 0.5, // a sensor edge with no encoder count for this long: encoder fault
  maxDwellS: null,    // per area: time limit between the beams for a timed process; null for a pass-through chamber
  firstId: 127118,
};

export function createMonitor(opts = {}) {
  const c = { ...DEFAULTS, ...opts };
  const mm = (n) => n * c.mmPerCount;
  const counts = (m) => Math.round(m / c.mmPerCount);
  const gapC = counts(c.minGapMm), travelC = counts(c.sensorGapMm), winC = counts(c.windowMm), maxC = counts(c.maxBoardMm);

  let nextId = c.firstId, exiting = null, speed = 0, stopped = false, lastCount = null, lastMoveT = 0;
  let slow = false, slowSince = null, encoderFault = false;
  const raw = { s1: false, s2: false };
  const queue = [];   // boards between the beams, oldest first
  const hist = [];    // [t, count] for the speed window
  const s1 = { on: false, rise: 0, fallAt: null, jam: false };
  const s2 = { on: false, rise: 0, fallAt: null, jam: false };

  // A rising edge is taken at once. A falling edge only counts once the beam has
  // stayed clear for minGap of belt travel; measured in counts, so a stopped belt
  // never confirms or cancels anything.
  function edge(s, on, count) {
    if (on) {
      if (!s.on) { Object.assign(s, { on: true, rise: count, fallAt: null, jam: false }); return "rise"; }
      s.fallAt = null; // blocked again inside the gap: it was a hole
      return null;
    }
    if (!s.on) return null;
    if (s.fallAt === null) s.fallAt = count;
    if (count - s.fallAt >= gapC) { s.on = false; return "fall"; }
    return null;
  }

  function update({ t, s1: r1, s2: r2, count }) {
    const ev = [];

    hist.push([t, count]);
    while (hist.length > 2 && t - hist[0][0] > c.speedWindowS) hist.shift();
    speed = t > hist[0][0] ? mm(count - hist[0][1]) / (t - hist[0][0]) : speed;

    if (count !== lastCount) {
      lastCount = count; lastMoveT = t;
      if (stopped) { stopped = false; ev.push({ type: "resumed", t }); }
      if (encoderFault) { encoderFault = false; ev.push({ type: "encoder-ok", t }); }
    } else if (!stopped && !encoderFault && t - lastMoveT >= c.stopAfterS) {
      stopped = true; speed = 0; ev.push({ type: "stopped", t });
    }

    // Boards only cross a beam if the belt moves, so an edge with no counts means the encoder is not counting.
    const sensor = r1 !== raw.s1 ? 1 : r2 !== raw.s2 ? 2 : 0;
    raw.s1 = r1; raw.s2 = r2;
    if (sensor && !encoderFault && t - lastMoveT > c.encoderQuietS) {
      encoderFault = true; stopped = false;
      // Positions are unknown without counts: every board being tracked is lost.
      const lost = queue.splice(0).concat(exiting ? [exiting] : []);
      exiting = null;
      for (const b of lost) b.status = "unconfirmed";
      ev.push({ type: "encoder-fault", t, sensor, quietS: t - lastMoveT, boards: lost });
    }
    // shortcut: tracking stays paused until counts return; boards that cross meanwhile are not counted.
    if (encoderFault) return ev;

    // Slow: moving, but under the threshold for long enough. A stop passes through quickly and is not slow.
    const thr = c.setSpeedMmS * c.slowRatio;
    if (!stopped && !encoderFault && speed > 0 && speed < thr) {
      slowSince ??= t;
      if (!slow && t - slowSince >= c.slowAfterS) { slow = true; ev.push({ type: "slow", t, speed }); }
    } else {
      slowSince = null;
      if (slow && speed >= thr) { slow = false; ev.push({ type: "speed-ok", t, speed }); }
    }

    // Beam 1: a board going in.
    const e1 = edge(s1, r1, count);
    if (e1 === "rise") ev.push({ type: "entering", t, id: nextId });
    if (s1.on && !s1.jam && count - s1.rise > maxC) { s1.jam = true; ev.push({ type: "entry-blocked", t, id: nextId }); }
    if (e1 === "fall") {
      // cin / cout keep the counts where the beam was blocked and opened again, so the length can be shown as a sum.
      const b = { id: nextId++, lenIn: mm(s1.fallAt - s1.rise), cin: { lead: s1.rise, trail: s1.fallAt }, due: s1.rise + travelC, tIn: t, status: "inside" };
      if (b.lenIn > c.maxBoardMm) b.tooLong = true;
      queue.push(b);
      ev.push({ type: "entered", t, board: b });
    }

    // Beam 2: match the leading edge to the board that is due nearest this count.
    const e2 = edge(s2, r2, count);
    if (e2 === "rise") {
      let best = -1;
      queue.forEach((b, i) => {
        const d = Math.abs(count - b.due);
        if (d <= winC && (best < 0 || d < Math.abs(count - queue[best].due))) best = i;
      });
      exiting = best < 0 ? null : queue.splice(best, 1)[0];
      if (exiting) { exiting.status = "exiting"; exiting.cout = { lead: count }; ev.push({ type: "exiting", t, board: exiting }); }
      else ev.push({ type: "unexpected", t });
    }
    // A board already measured as too long at the entry is allowed its own length at the exit.
    const exitMax = exiting?.tooLong ? counts(exiting.lenIn + c.windowMm) : maxC;
    if (s2.on && !s2.jam && count - s2.rise > exitMax) {
      s2.jam = true;
      const b = exiting; exiting = null;
      if (b) b.status = "unconfirmed";
      ev.push({ type: "exit-blocked", t, board: b });
    }
    if (e2 === "fall" && exiting) {
      const b = exiting; exiting = null;
      b.lenOut = mm(s2.fallAt - s2.rise);
      b.cout.trail = s2.fallAt;
      b.delta = b.lenOut - b.lenIn;
      b.tOut = t;
      b.dwellS = t - b.tIn;
      b.status = Math.abs(b.delta) <= c.lengthTolMm ? "clean" : "mismatch";
      ev.push({ type: b.status, t, board: b });
      if (c.maxDwellS != null && b.dwellS > c.maxDwellS) { b.overtime = true; ev.push({ type: "overtime", t, board: b }); }
    }

    // A board whose leading edge never reached beam 2 within the window.
    // If beam 2 was already blocked, a new leading edge could not be seen: unconfirmed, not missing.
    for (let i = queue.length - 1; i >= 0; i--) {
      const b = queue[i];
      if (count > b.due + winC) {
        queue.splice(i, 1);
        b.status = s2.on ? "unconfirmed" : "missing";
        b.overdueMm = mm(count - b.due);
        ev.push({ type: "missing", t, board: b });
      }
    }
    return ev;
  }

  const state = () => ({
    s1: s1.on, s2: s2.on, speed, stopped, slow, encoderFault, s1Jam: s1.jam, s2Jam: s2.jam, count: lastCount ?? 0,
    riseIn: s1.on ? s1.rise : null, riseOut: s2.on ? s2.rise : null,
    measuringIn: s1.on ? mm((lastCount ?? 0) - s1.rise) : null,
    measuringOut: s2.on ? mm((lastCount ?? 0) - s2.rise) : null,
    inside: queue.slice(), exiting,
  });

  return { update, state, config: c };
}
