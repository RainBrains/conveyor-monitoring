// The conveyor, drawn as an isometric line drawing on the Hairline kernel
// (vendor/hairline/kernel.js, loaded as a plain script that defines HL).
// Paint order is back to front: far posts, belts, bed, rollers, beams, boards,
// near posts, then the chamber's glass hood, which has no fill.
import { LAYOUT as L } from "./sim.js";

const { Cam, fit, proj, facing, rings, rrect, prism, solid, put, mk, poly, seg, hull } = HL;

export function createScene(svg) {
  const C = Cam(16, 0.5, 0.345);
  const W = L.beltW;
  fit(C, [[0, -110, -50], [L.exit[1], -110, -50], [0, W + 110, -50], [L.exit[1], W + 110, -50], [0, -110, 125], [L.exit[1], W + 110, 125]], 500, 166);
  const P = proj(C), front = facing(C);
  const layer = () => mk("g", {}, svg);
  const [gFar, gBelt, gBed, gRoll, gBeam, gBoard, gNear, gHood] = Array.from({ length: 8 }, layer);

  const slab = (g, x0, y0, x1, y1, z0, z1, r = 10, b = 4) => {
    const [ring, inner] = rings(x0, y0, x1, y1, r, b);
    const s = solid(g);
    put(s, prism(P, front, ring, inner, z0, z1));
    return s;
  };

  // Sensor posts: emitter on the far side, receiver on the near side of each beam.
  const posts = [L.s1X, L.s2X].map((x) => ({
    far: slab(gFar, x - 18, -96, x + 18, -60, -16, 46, 8, 3),
    near: slab(gNear, x - 18, W + 60, x + 18, W + 96, -16, 46, 8, 3),
  }));

  // Belts in and out, with cross ticks that travel with the belt.
  const belts = [L.entry, L.exit].map(([a, b]) => {
    slab(gBelt, a, -10, b, W + 10, -16, 0, 14, 5);
    return { a, b, ticks: mk("path", { class: "nf lo" }, gBelt) };
  });

  // Chamber bed and its rollers. The encoder rides on one roller.
  slab(gBed, L.chamber[0], -40, L.chamber[1], W + 40, -56, -38, 16, 5);
  const R = L.rollerR, zc = -R;
  const disc = (x, y, r = R) => Array.from({ length: 28 }, (_, k) => {
    const a = (k / 28) * Math.PI * 2;
    return P(x + r * Math.cos(a), y, zc + r * Math.sin(a));
  });
  const rollers = L.rollers.map((x, i) => {
    const g = mk("g", {}, gRoll);
    mk("path", { class: "sil", d: poly(hull(disc(x, -10).concat(disc(x, W + 10)))) }, g);
    const enc = i === L.encoderRoller;
    if (enc) mk("path", { class: "sil", d: poly(disc(x, W + 26, R + 7)) }, g);
    mk("path", { class: "lo", d: poly(disc(x, W + 10)) }, g);
    const dot = mk("circle", { r: enc ? 2.4 : 1.6, class: enc ? "dot" : "dot m" }, g);
    return { x, y: enc ? W + 26 : W + 10, r: enc ? R + 3 : R - 5, dot };
  });

  // Beams: a dim dashed line while clear, the bright stroke while blocked.
  const beams = [L.s1X, L.s2X].map((x) => mk("path", { class: "nf lo dash", d: seg(P(x, -60, 6), P(x, W + 60, 6)) }, gBeam));

  // Glass hood over the chamber: outline and crease only, so the boards show through.
  const [hr, hi] = rings(L.chamber[0] - 6, -48, L.chamber[1] + 6, W + 48, 22, 6);
  const hood = prism(P, front, hr, hi, -56, 120);
  const hoodSil = mk("path", { class: "nf sil", d: hood.sil }, gHood);
  mk("path", { class: "nf lo", d: hood.crease }, gHood);

  const els = new Map();
  function boardRing(b) {
    const cx = b.lead - b.len / 2, cy = W / 2, c = Math.cos(b.ang), s = Math.sin(b.ang);
    const tf = (q) => ({ u: cx + q.u * c - q.v * s, v: cy + q.u * s + q.v * c, nu: q.nu * c - q.nv * s, nv: q.nu * s + q.nv * c });
    const h = b.len / 2, w = b.w / 2;
    return [rrect(-h, -w, h, w, 8).map(tf), rrect(-h + 6, -w + 6, h - 6, w - 6, 3).map(tf)];
  }

  // view: { travel, boards, s1, s2, flagged: Set of ids, measuring: Set of ids, hoodWarn }
  function draw(v) {
    belts.forEach(({ a, b, ticks }) => {
      let d = "";
      for (let x = a + 30 + (v.travel % 60); x < b - 20; x += 60) d += seg(P(x, 4, 0), P(x, W - 4, 0));
      ticks.setAttribute("d", d);
    });
    rollers.forEach((r) => {
      const a = -v.travel / L.rollerR;
      const q = P(r.x + r.r * Math.cos(a), r.y, zc + r.r * Math.sin(a));
      r.dot.setAttribute("cx", q[0].toFixed(2));
      r.dot.setAttribute("cy", q[1].toFixed(2));
    });
    [v.s1, v.s2].forEach((on, i) => {
      beams[i].setAttribute("class", on ? "nf hi" : "nf lo dash");
      posts[i].near.sil.classList.toggle("hi", on);
      posts[i].far.sil.classList.toggle("hi", on);
    });

    const seen = new Set();
    // Nearer boards (larger x at this camera) paint later.
    for (const b of [...v.boards].sort((p, q) => p.lead - q.lead)) {
      seen.add(b.id);
      let el = els.get(b.id);
      if (!el) { el = solid(gBoard); els.set(b.id, el); }
      gBoard.appendChild(el.g);
      const [ring, inner] = boardRing(b);
      put(el, prism(P, front, ring, inner, 0, 9));
      el.sil.classList.toggle("warn", v.flagged.has(b.id));
      el.sil.classList.toggle("hi", !v.flagged.has(b.id) && v.measuring.has(b.id));
    }
    for (const [id, el] of els) if (!seen.has(id)) { el.g.remove(); els.delete(id); }
    hoodSil.classList.toggle("warn", v.hoodWarn);
  }

  // Where each placard's leader line lands, in viewBox units: the near post tops and the encoder disc.
  const anchors = () => ({ s1: P(L.s1X, W + 78, 46), enc: P(L.rollers[L.encoderRoller], W + 26, 8), s2: P(L.s2X, W + 78, 46) });

  return { draw, anchors };
}
