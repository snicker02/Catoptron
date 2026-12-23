// The looks for Simple: ready-made mirrors for a photo, by plain names. They never change your picture's source.
// Anything a look doesn't name is at the app's starting value. fold(name, {setting: value}) names a fold's settings
// by their labels; the rest keep their defaults.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { OPS } from './ops.js';

export const byName = Object.fromEntries(OPS.map((o, i) => [o.name, i]));
export const PLAIN = 'Just the photo';
export function fold(name, set = {}, o = [0, 0], rot = 0) {
  const t = byName[name], P = OPS[t].params, p = P.map((q) => q[4]);
  for (const k in set) { const i = P.findIndex((q) => q[0] === k); if (i < 0) throw new Error(name + ' has no ' + k); p[i] = set[k]; }
  return { t, p, o: [...o], rot };
}
// not part of a look: the source, the drawing, text, sound, the simulations and the frame's shape
export const KEEP = /^(src|strokes$|draw|text|audio|aroutes$|beatSens$|vid|aspect$|seed$|fluid|ca[A-Z])/;
const clean = { frame: 0, tintA: 0, vign: 0.15, grain: 0 };   // no glass edge or tint in the way of the photo

const NONE = 12, PANES = 0, DROSTE = 1, ROOM = 2, TUBE = 3, STRIP = 4, ECHO = 5, KALEIDO = 7, BALL = 8, DISK = 10;   // the renderers
const L = (rend, stack, more = {}) => ({ rend, stack, ...clean, ...more }), A = (...a) => ({ ...L(...a), aim: 1 });   // A: shows a small part of the photo over and over, so it looks for a part with something in it
export const LOOKS = {
  '': { [PLAIN]: L(NONE, [], { drift: 0 }) },
  'Kaleidoscopes': {
    'Kaleidoscope': A(NONE, [fold('Polar fold', { Segments: 8 })], { spin: 0.12 }),
    'Twelve Petals': A(NONE, [fold('Petal', { Lobes: 6, Amp: 0.2 }), fold('Polar fold', { Segments: 12 })], { spin: 0.1 }),
    'Snowflake': A(NONE, [fold('Koch fold', { Iters: 3, Scale: 0.9 })], { spin: 0.08 }),
    'Star Quilt': A(NONE, [fold('KIFS', { Iters: 4, Fold: 0.3, 'Angle°': 30, Scale: 1.1 })], { spin: 0.06 }),
    'Tumbling Gem': A(NONE, [fold('3D kaleidoscope', { Symmetry: 0, 'Fold iters': 3, Dome: 1.1, Perspective: 0.5, 'Rotate X°': 25, 'Rotate Y°': 35 })], { drift: 0.2 }),
    'Mirror Mirror': L(NONE, [fold('Mirror line', { 'Angle°': 90 })], { drift: 0 }),
    'Pinwheel': A(NONE, [fold('Swirl', { Amount: 1.6 }), fold('Rosette Cn', { Segments: 6 })], { spin: 0.15 })
  },
  'Tunnels': {
    'Hall of Mirrors': L(PANES, [], { step: 0.74, twist: 6, frame: 0.5, frameW: 0.03, tintA: 0.12 }),
    'Spiral Staircase': A(DROSTE, [fold('Spiral', { Amount: 1.1 }), fold('Polar fold', { Segments: 3 })], { step: 0.55, twist: 0 }),
    'Endless Room': L(ROOM, [], { step: 0.75, twist: 0 }),
    'Down the Pipe': A(TUBE, [fold('Polar fold', { Segments: 4 })], { step: 0.6, twist: 0 }),
    'Kaleidoscope Tunnel': A(PANES, [fold('Polar fold', { Segments: 8 })], { step: 0.7, twist: 10, spin: 0.08 }),
    'Star Gate': A(DROSTE, [fold('Polar fold', { Segments: 10 }), fold('Spiral', { Amount: 0.4 })], { step: 0.6, twist: 0 }),
    'Echoes': L(ECHO, [], { step: 0.8, twist: 5, fbAmt: 0.6, drift: 0 }),
    'Echo Flower': A(ECHO, [fold('Polar fold', { Segments: 6 })], { step: 0.8, twist: 12, fbAmt: 0.6, drift: 0 })
  },
  'Glass and bubbles': {
    'Crystal Ball': L(BALL, [], { step: 0.5, spin: 0.2 }),
    'Bubbles': L(NONE, [fold('Bubbles', { Scale: 1.6, Floor: 0.2, Iters: 3 })], {}),
    'Witch Ball': L(NONE, [fold('Circle mirror', { Radius: 0.42 })], {}),
    'Black Hole': L(NONE, [fold('Gravitational lens', { Strength: 0.35, Softening: 0.1, 'Frame-drag': 0.5 })], { drift: 0.2 }),
    'Round Window': A(DISK, [fold('Polar fold', { Segments: 6 })], { step: 0.6 }),
    'Porthole Rings': L(NONE, [fold('Fresnel', { Rings: 3, Gain: 1 })], {}),
    'Broken Glass': L(NONE, [fold('Shatter', { Cells: 2.6, Tilt: 0.7 })], { frame: 0.2, drift: 0.05 })
  },
  'Patterns': {
    'Wallpaper': A(NONE, [fold('Wallpaper', { Group: 16, Cell: 1 })], {}),
    'Mirror Tiles': A(NONE, [fold('Mirror tile', { 'Tiles X': 2, 'Tiles Y': 2 })], {}),
    'Triangles': A(NONE, [fold('Triangle fold', { Scale: 1.6 })], { spin: 0.05 }),
    'Honeycomb': L(NONE, [fold('Honeycomb', { Scale: 0.28, Pull: 0.45 })], {}),
    'Paper Fan': L(NONE, [fold('Pleat', { Width: 0.22, 'Tilt°': 16 })], {}),
    'Cut Paper': L(NONE, [fold('Aperiodic', { Grids: 5, Cell: 0.22 })], {}),
    'Checkerboard': L(NONE, [fold('Counterchange', { Mode: 1, Cell: 0.25, Recolor: 2 })], {}),
    'Circle Limit': A(NONE, [fold('Hyperbolic', { p: 3, q: 7, Scale: 0.8 })], { spin: 0.05 })
  },
  'Lace': {
    'Lace': L(NONE, [fold('Apollonian', { Iters: 8, Scale: 0.8 })], { spin: 0.05 }),
    'Coral': L(NONE, [fold('Kleinian', { Circles: 5, Iters: 16, Scale: 0.9 })], {}),
    'Frost': L(NONE, [fold('Flame IFS', { Iters: 6, Centers: 5, Scale: 0.8 })], {}),
    'Galaxy': L(NONE, [fold('Foci')], { spin: 0.1 }),
    'Pearls': L(NONE, [fold('Log spiral', { Scale: 2, 'Turn°': 40, Arms: 1, Mirror: 1 })], { drift: 0.2 }),
    'Three Magnets': L(NONE, [fold('Electric field', { Strength: 0.45, Charges: 3 })], {})
  },
  'Liquid': {
    'Underwater': L(NONE, [fold('Caustics', { Index: 1.6, Frequency: 3 })], { drift: 0.4 }),
    'Raindrops': L(NONE, [fold('Wave interference', { Mode: 1, Frequency: 9, Amount: 0.35, Sources: 3 })], { drift: 0.4 }),
    'Melting': L(NONE, [fold('Flow advect', { Amount: 2.8, Scale: 1.7 })], { drift: 0.35 }),
    'Marbled': L(NONE, [fold('Curl noise', { Freq: 2.4, Strength: 0.35 }), fold('Swirl', { Amount: 0.8 })], {}),
    'Whirlpool': L(NONE, [fold('Swirl', { Amount: 3.4 })], { spin: 0.05 }),
    'Funhouse': L(NONE, [fold('Wave warp', { Amp: 0.32, Freq: 1.8 })], {}),
    'Butterfly': L(NONE, [fold('Mirror line', { 'Angle°': 90 }), fold('Quadrupole', { Strength: 0.22, Smooth: 0.2 })], {}),
    'Torn Strips': L(NONE, [fold('Row tear', { Bands: 22, Shift: 0.3, Density: 0.5 })], { chanSplit: 0.25 })
  }
};
export const lookNames = () => Object.values(LOOKS).flatMap((g) => Object.keys(g));
export const isLook = (n) => Object.values(LOOKS).some((g) => n in g);
export const lookOf = (n) => { for (const g of Object.values(LOOKS)) if (g[n]) return g[n]; return null; };
/** now: the app's state; start: its starting values; d: what the look sets. Returns the whole state wearing the look. */
export function wear(now, start, d) {
  const o = JSON.parse(JSON.stringify(now)); for (const k in start) if (!KEEP.test(k)) o[k] = JSON.parse(JSON.stringify(start[k]));
  for (const k in d) if (k !== 'aim' && !KEEP.test(k)) o[k] = JSON.parse(JSON.stringify(d[k]));
  o.stack = o.stack.map((s) => ({ t: s.t, p: [...s.p], o: s.o ? [...s.o] : [0, 0], rot: s.rot || 0 })); return o;
}
