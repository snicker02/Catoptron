// Changed copies of a look (Evolve, More like this) and brand-new ones (Surprise me). Pure, no DOM.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { OPS } from './ops.js';
import { MAX_OPS } from './assemble.js';
import { byName, fold } from './looks.js';

// the folds new looks are made of
export const PARTS = {
  warp: ['Swirl', 'Spiral', 'Wave warp', 'Curl noise', 'Lens', 'Fresnel', 'Gravitational lens', 'Electric field', 'Caustics', 'Wave interference', 'Flow advect', 'Quadrupole', 'Spherical', 'Mobius', 'Foci', 'Maelstrom', 'Ring fold', 'Log spiral', 'Supernova', 'Luma displace', 'Petal', 'Circle mirror'],
  mirror: ['Polar fold', 'Koch fold', 'KIFS', '3D kaleidoscope', 'Wallpaper', 'Triangle fold', 'Mirror tile', 'Hyperbolic', 'Polyhedral', 'Mirror line'],
  lace: ['Apollonian', 'Kleinian', 'Flame IFS', 'Inversive IFS', 'Bubbles', 'Fuchsian'],
  cut: ['Shatter', 'Pleat', 'Honeycomb', 'Aperiodic', 'Row tear', 'Block displace', 'Brick', 'Weave', 'Counterchange']
};
const RENDS = [12, 12, 12, 12, 12, 0, 0, 1, 1, 2, 3, 5, 7, 8, 10];
const pick = (a, r) => a[Math.floor(r() * a.length)], kindOf = (t) => Object.keys(PARTS).find((k) => PARTS[k].some((n) => byName[n] === t));
const fit = (v, lo, hi, st) => +Math.max(lo, Math.min(hi, Math.round((v - lo) / st) * st + lo)).toFixed(4);
const G = (r) => r() + r() - 1;

function wiggle(s, k, r, often) {   // a fold's settings, moved a little: by their size, never past their range
  const P = OPS[s.t].params;
  for (let i = 0; i < P.length; i++) {
    const [, lo, hi, st, , list] = P[i], v = s.p[i];
    if (list || (st >= 1 && hi - lo <= 3)) { if (r() < 0.14 * k) s.p[i] = fit(lo + r() * (hi - lo + 1) - 0.5, lo, hi, st); continue; }
    if (r() > often) continue;
    const span = Math.min(0.3 * (hi - lo), 0.7 * Math.abs(v) + 0.07 * (hi - lo)) * k; let d = G(r) * span; if (st >= 1 && Math.abs(d) < 1) d = r() < 0.5 ? -1 : 1;
    s.p[i] = fit(v + d, lo, hi, st);
  }
  return s;
}
const newFold = (kind, r) => wiggle(fold(pick(PARTS[kind], r)), 0.8, r, 0.7);
const near = (v, lo, hi, d, k, r) => +Math.max(Math.min(lo, v), Math.min(Math.max(hi, v), v + G(r) * d * k)).toFixed(3);
const hsl = (h, s, l) => '#' + [0, 8, 4].map((n) => { const a = (n + h / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(a - 3, 9 - a, 1)))).toString(16).padStart(2, '0'); }).join('');

/** A changed copy of the whole state. strength 0..1. The photo, drawing, sound, simulations and hidden folds are kept. */
export function evolveLook(st, strength, r = Math.random) {
  const o = JSON.parse(JSON.stringify(st)), k = Math.max(0.05, Math.min(1, strength)), live = () => o.stack.filter((s) => !s.mute), often = 0.35 + 0.4 * k;
  for (const s of live()) { wiggle(s, k, r, often); if (r() < 0.25 * k) s.rot = +(((s.rot || 0) + G(r) * 60 * k + 540) % 360 - 180).toFixed(1); }
  const d = r();
  if (!live().length || (d < 0.55 * k && o.stack.length < Math.min(5, MAX_OPS))) {
    const have = new Set(live().map((s) => kindOf(s.t))), kind = pick(['warp', 'warp', 'mirror', 'mirror', 'lace', 'cut'].filter((x) => x === 'warp' || !have.has(x)), r);
    o.stack.splice(kind === 'warp' ? 0 : Math.floor(r() * (o.stack.length + 1)), 0, newFold(kind, r));
  } else if (d < 0.68 * k && live().length > 1) o.stack.splice(o.stack.indexOf(pick(live(), r)), 1);
  else if (d < 0.85 * k) { const s = pick(live(), r), n = newFold(kindOf(s.t) || 'warp', r); n.o = [...(s.o || [0, 0])]; o.stack[o.stack.indexOf(s)] = n; }
  if (r() < often) o.step = near(o.step, 0.5, 0.88, 0.25, k, r);
  if (r() < often) o.twist = near(o.twist, -45, 45, 30, k, r);
  if (r() < 0.3 * k) o.zoom = near(o.zoom, 0.6, 1.8, 0.6, k, r);
  if (r() < 0.2 * k) o.rend = pick(RENDS, r);
  if (r() < 0.35 * k) o.hue = near(o.hue, -40, 40, 40, k, r);
  if (r() < 0.35 * k) o.sat = near(o.sat, 0.8, 1.5, 0.6, k, r);
  if (r() < 0.35 * k) o.warm = near(o.warm, -0.5, 0.5, 0.6, k, r);
  if (r() < 0.15 * k) { o.frame = +(r() * 0.6).toFixed(2); o.tintA = +(r() * 0.35).toFixed(2); o.tint = hsl(r() * 360, 0.5, 0.55); }
  if (r() < 0.07 * k) o.ccMode = o.ccMode ? 0 : 1 + Math.floor(r() * 3);
  if (r() < 0.25 * k) o.spin = near(o.spin, -0.3, 0.3, 0.3, k, r);
  return JSON.stringify(o) === JSON.stringify(st) ? evolveLook(st, k + 0.2, r) : o;
}
/** The settings of a brand-new look, for wear(). */
export function surpriseLook(r = Math.random) {
  const kinds = pick([['warp', 'mirror'], ['warp', 'mirror'], ['mirror'], ['lace'], ['warp', 'lace'], ['warp', 'warp'], ['cut', 'mirror'], ['warp', 'cut'], ['mirror', 'warp'], ['warp', 'mirror', 'warp']], r), rend = pick(RENDS, r);
  const d = { rend, stack: kinds.map((x) => newFold(x, r)), step: +(0.55 + r() * 0.3).toFixed(3), twist: r() < 0.5 ? 0 : +(G(r) * 35).toFixed(1), fbAmt: +(0.55 + r() * 0.2).toFixed(2), depth: rend === 7 ? 4 + 2 * Math.floor(r() * 6) : 14,
    frame: r() < 0.6 ? 0 : +(r() * 0.5).toFixed(2), tintA: 0, vign: 0.15, grain: 0, drift: +(0.05 + r() * 0.2).toFixed(2), spin: r() < 0.5 ? 0 : +(G(r) * 0.25).toFixed(2), sat: +(1 + r() * 0.3).toFixed(2), warm: +(G(r) * 0.3).toFixed(2), hue: r() < 0.7 ? 0 : +(G(r) * 35).toFixed(1),
    ccMode: r() < 0.08 ? 1 + Math.floor(r() * 2) : 0 };
  if (kinds.includes('mirror') || rend === 7) d.aim = 1; return d;
}
