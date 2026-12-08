// The three explainer placards above the conveyor: a small line drawing each,
// on the Hairline kernel like the main scene, plus plain-language text that
// follows the live data. Motion (vendor/motion) moves the placards themselves.
const { Cam, fit, proj, facing, rings, prism, solid, put, mk, poly, seg } = HL;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = [0.32, 0.72, 0, 1];

// One small isometric drawing in an <svg viewBox="0 0 200 90">.
function miniCam(svg, pts, S) {
  const C = Cam(16, 0.5, S);
  fit(C, pts, 100, 46);
  return { P: proj(C), front: facing(C), g: mk("g", {}, svg) };
}
const slab = (g, P, front, x0, y0, x1, y1, z0, z1, r = 6) => {
  const [ring, inner] = rings(x0, y0, x1, y1, r, 3);
  const s = solid(g);
  put(s, prism(P, front, ring, inner, z0, z1));
  return s;
};
const outline = (P, front, x0, y0, x1, y1, z0, z1) => {
  const [ring, inner] = rings(x0, y0, x1, y1, 5, 2);
  return prism(P, front, ring, inner, z0, z1).sil;
};

// 1. A board passes the beam; a ruler on the belt grows while the beam is blocked.
function measureMini(svg) {
  const K = 0.6, BEAM = 200;
  const { P, front, g } = miniCam(svg, [[-120, -30, -10], [540, -30, -10], [-120, 190, -10], [540, 190, 40]], 0.27);
  slab(g, P, front, -120, 0, 540, 160, -10, 0, 8);
  slab(g, P, front, BEAM - 10, -34, BEAM + 10, -18, -10, 24, 4);
  const beam = mk("path", { class: "nf lo dash", d: seg(P(BEAM, -18, 8), P(BEAM, 178, 8)) }, g);
  const board = solid(g);
  slab(g, P, front, BEAM - 10, 178, BEAM + 10, 194, -10, 24, 4);
  const ruler = mk("path", { class: "nf hi" }, g);
  return ({ measuring, mm, lastMm, blocked }) => {
    const len = (measuring ? Math.max(mm, lastMm || 508) : lastMm || 508) * K;
    const lead = measuring ? BEAM + mm * K : lastMm ? BEAM + lastMm * K + 12 : BEAM - 12;
    put(board, prism(P, front, ...rings(lead - len, 30, lead, 130, 6, 3), 0, 8));
    beam.setAttribute("class", blocked ? "nf hi" : "nf lo dash");
    const r = measuring ? mm * K : lastMm ? lastMm * K : 0;
    ruler.setAttribute("d", r > 2 ? seg(P(BEAM, 150, 1), P(BEAM + r, 150, 1)) + seg(P(BEAM, 140, 1), P(BEAM, 160, 1)) + seg(P(BEAM + r, 140, 1), P(BEAM + r, 160, 1)) : "");
    ruler.setAttribute("class", measuring ? "nf hi" : "nf sil");
  };
}

// 2. A wheel rolls on the belt; its tick marks pass a fixed pointer, one "click" each.
// The belt follows the belt; the wheel follows the encoder count, so a dead encoder shows as a still wheel on a moving belt.
function wheelMini(svg) {
  const R = 46, ZC = R, Y = 40, KB = 0.25, TICKS = 16;
  const { P, front, g } = miniCam(svg, [[-160, -10, -10], [160, -10, -10], [-160, 90, -10], [160, 90, 104]], 0.44);
  slab(g, P, front, -160, 0, 160, 80, -10, 0, 8);
  const belt = mk("path", { class: "nf lo" }, g);
  const ring = [];
  for (let k = 0; k < 40; k++) { const a = (k / 40) * Math.PI * 2; ring.push(P(R * Math.cos(a), Y, ZC + R * Math.sin(a))); }
  mk("path", { class: "sil", d: poly(ring) }, g);
  const ticks = mk("path", { class: "nf lo" }, g);
  mk("path", { class: "nf hi", d: seg(P(0, Y, ZC + R + 4), P(0, Y, ZC + R + 16)) }, g);
  return ({ belt: bt, wheel }) => {
    const d = wheel * KB;
    let b = "";
    for (let x = -150 + ((bt * KB) % 40); x < 150; x += 40) b += seg(P(x, 8, 0), P(x, 72, 0));
    belt.setAttribute("d", b);
    let tk = "";
    for (let k = 0; k < TICKS; k++) {
      const a = (k / TICKS) * Math.PI * 2 - d / R;
      tk += seg(P((R - 9) * Math.cos(a), Y, ZC + (R - 9) * Math.sin(a)), P(R * Math.cos(a), Y, ZC + R * Math.sin(a)));
    }
    ticks.setAttribute("d", tk);
  };
}

// 3. The entry length and the exit length as two bars; they line up when the board is clean.
function compareMini(svg) {
  const K = 0.5;
  const { P, front, g } = miniCam(svg, [[0, 0, 0], [380, 0, 0], [0, 110, 0], [380, 110, 10]], 0.44);
  const barIn = solid(g), barOut = solid(g);
  const ghost = mk("path", { class: "nf lo dash" }, g);
  const bar = (s, y, mm) => put(s, prism(P, front, ...rings(0, y, Math.max(mm * K, 12), y + 38, 5, 2), 0, 6));
  return ({ lenIn, lenOut, measuringOut, state }) => {
    barIn.g.style.display = lenIn ? "" : "none";
    barOut.g.style.display = lenOut || measuringOut ? "" : "none";
    if (lenIn) bar(barIn, 0, lenIn);
    if (lenOut || measuringOut) bar(barOut, 70, measuringOut ?? lenOut);
    // No exit reading for an expected board: show the length that should have come out, dashed.
    ghost.setAttribute("d", (state === "missing" || state === "unconfirmed") && lenIn ? outline(P, front, 0, 70, lenIn * K, 108, 0, 6)
      : !lenIn && !measuringOut ? outline(P, front, 0, 0, 254, 38, 0, 6) + outline(P, front, 0, 70, 254, 108, 0, 6) // nothing measured yet: empty slots
      : "");
    barIn.sil.classList.toggle("hi", state === "clean");
    barOut.sil.classList.toggle("hi", state === "clean");
    barOut.sil.classList.toggle("warn", state === "mismatch");
  };
}

export function createPlacards(root) {
  const el = (p) => root.querySelector(`[data-p="${p}"]`);
  const draw = {
    s1: measureMini(el("s1").querySelector("svg")),
    enc: wheelMini(el("enc").querySelector("svg")),
    s2: compareMini(el("s2").querySelector("svg")),
  };
  const last = {};

  // Each placard: lift a little while its part works, orange while its part has a fault, a short pulse on a new result.
  function mark(p, { active, warn, pulseKey }) {
    const node = el(p);
    node.classList.toggle("warn", !!warn);
    const prev = last[p] || {};
    if (!reduced && active !== prev.active) Motion.animate(node, { y: active ? -4 : 0 }, { type: "spring", stiffness: 320, damping: 26 });
    node.classList.toggle("on", !!active);
    if (!reduced && pulseKey && prev.pulseKey && pulseKey !== prev.pulseKey) Motion.animate(node, { scale: [1, 1.025, 1] }, { duration: 0.45, ease });
    last[p] = { active, pulseKey };
  }

  function update(v) {
    draw.s1(v.s1.mini);
    draw.enc(v.enc.mini);
    draw.s2(v.s2.mini);
    for (const p of ["s1", "enc", "s2"]) {
      const node = el(p);
      node.querySelector(".pl-live").textContent = v[p].live;
      const second = node.querySelector(".pl-live2");
      if (second) second.textContent = v[p].live2 || "";
      mark(p, v[p]);
    }
  }

  function enter() {
    if (reduced) return;
    Motion.animate(root.querySelectorAll(".placard"), { opacity: [0, 1], y: [12, 0] }, { delay: Motion.stagger(0.12), duration: 0.5, ease });
  }

  return { update, enter };
}
