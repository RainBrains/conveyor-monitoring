// Turns raw sensor bits and the encoder count into board events.
// No DOM and no simulation in here: this is the part that runs unchanged
// once real sensors are wired in. See docs/CONCEPT.md for the maths.

export const DEFAULTS = {
  mmPerCount: (Math.PI * 50) / 1000, // roller Ø50 mm, 1000-pulse encoder: 0.157 mm per count
  sensorGapMm: 1280,  // beam 1 to beam 2, along the belt
  minGapMm: 12,       // a clear stretch shorter than this is a drilled hole, not the end of a board
  lengthTolMm: 3,     // length in and length out must agree within this
  windowMm: 80,       // a board may reach beam 2 this far early or late
  maxBoardMm: 700,    // blocked longer than this: two boards touching, or a jam at the entry
  stopAfterS: 2,      // no encoder counts for this long: line stopped
  speedWindowS: 0.5,
  firstId: 127118,
};

export function createMonitor(opts = {}) {
  const c = { ...DEFAULTS, ...opts };
  const mm = (n) => n * c.mmPerCount;
  const counts = (m) => Math.round(m / c.mmPerCount);
  const gapC = counts(c.minGapMm), travelC = counts(c.sensorGapMm), winC = counts(c.windowMm), maxC = counts(c.maxBoardMm);

  let nextId = c.firstId, exiting = null, speed = 0, stopped = false, lastCount = null, lastMoveT = 0;
  const queue = [];   // boards between the beams, oldest first
  const hist = [];    // [t, count] for the speed window
  const s1 = { on: false, rise: 0, fallAt: null, jam: false };
  const s2 = { on: false, rise: 0, fallAt: null, jam: false };

  // A rising edge is taken at once. A falling edge only counts once the beam has
  // stayed clear for minGap of belt travel; measured in counts, so a stopped belt
  // never confirms or cancels anything.
  function edge(s, raw, count) {
    if (raw) {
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
    } else if (!stopped && t - lastMoveT >= c.stopAfterS) {
      stopped = true; speed = 0; ev.push({ type: "stopped", t });
    }

    // Beam 1: a board going in.
    const e1 = edge(s1, r1, count);
    if (e1 === "rise") ev.push({ type: "entering", t, id: nextId });
    if (s1.on && !s1.jam && count - s1.rise > maxC) { s1.jam = true; ev.push({ type: "entry-blocked", t, id: nextId }); }
    if (e1 === "fall") {
      const b = { id: nextId++, lenIn: mm(s1.fallAt - s1.rise), due: s1.rise + travelC, tIn: t, status: "inside" };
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
      if (exiting) { exiting.status = "exiting"; ev.push({ type: "exiting", t, board: exiting }); }
      else ev.push({ type: "unexpected", t });
    }
    if (e2 === "fall" && exiting) {
      const b = exiting; exiting = null;
      b.lenOut = mm(s2.fallAt - s2.rise);
      b.delta = b.lenOut - b.lenIn;
      b.tOut = t;
      b.status = Math.abs(b.delta) <= c.lengthTolMm ? "clean" : "mismatch";
      ev.push({ type: b.status, t, board: b });
    }

    // A board whose leading edge never reached beam 2 within the window.
    for (let i = queue.length - 1; i >= 0; i--) {
      const b = queue[i];
      if (count > b.due + winC) {
        queue.splice(i, 1);
        b.status = "missing";
        b.overdueMm = mm(count - b.due);
        ev.push({ type: "missing", t, board: b });
      }
    }
    return ev;
  }

  const state = () => ({
    s1: s1.on, s2: s2.on, speed, stopped, count: lastCount ?? 0,
    measuringIn: s1.on ? mm((lastCount ?? 0) - s1.rise) : null,
    measuringOut: s2.on ? mm((lastCount ?? 0) - s2.rise) : null,
    inside: queue.slice(), exiting,
  });

  return { update, state, config: c };
}
