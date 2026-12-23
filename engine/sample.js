// The built-in picture, for trying things out without a photo: a lake at dusk with two balloons. Pure, no DOM.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
export function samplePicture(W = 1000, H = 667) {
  const data = new Uint8ClampedArray(W * H * 4), S = W / 1000;
  const hash = (x, y) => { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 4294967296; };
  const noise = (x, y) => { const a = Math.floor(x), b = Math.floor(y), u = x - a, v = y - b, s = u * u * (3 - 2 * u), t = v * v * (3 - 2 * v);
    return (hash(a, b) * (1 - s) + hash(a + 1, b) * s) * (1 - t) + (hash(a, b + 1) * (1 - s) + hash(a + 1, b + 1) * s) * t; };
  const fbm = (x, y, n) => { let s = 0, k = 0.5; for (let i = 0; i < n; i++) { s += k * noise(x, y); x = x * 2.03 + 7; y = y * 2.03 + 3; k /= 2; } return s; };
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], sm = (a, b, x) => { x = Math.max(0, Math.min(1, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
  const SKY = [[0, [24, 30, 84]], [0.22, [86, 52, 134]], [0.4, [206, 78, 122]], [0.53, [250, 146, 92]], [0.6, [255, 208, 130]]];
  const sky = (y) => { for (let i = 1; i < SKY.length; i++) if (y <= SKY[i][0]) return mix(SKY[i - 1][1], SKY[i][1], (y - SKY[i - 1][0]) / (SKY[i][0] - SKY[i - 1][0])); return SKY[4][1]; };
  const AR = W / H, HZ = 0.6, sun = [0.64 * AR, 0.5];
  const ridge = [[0.49, 0.2, 2.1, [128, 84, 132]], [0.55, 0.16, 3.7, [84, 56, 104]], [0.59, 0.09, 6.3, [44, 38, 70]]];
  const tops = ridge.map(([b, a, f], i) => Float32Array.from({ length: W }, (_, x) => b - a * (fbm(x / W * f * 2.4 + i * 19, i * 5.3, 6) - 0.32)));
  const BAL = [[0.27 * AR, 0.27, 0.125, [[226, 48, 62], [255, 206, 84], [32, 150, 172], [250, 244, 226]]], [0.83 * AR, 0.2, 0.062, [[244, 126, 44], [250, 244, 226], [70, 70, 170], [250, 244, 226]]]];
  const scene = (px, y) => {   // px: pixels, y: 0..1
    const x = px / H; let c = sky(y);
    const cl = sm(0.44, 0.74, fbm(x * 2.2 + 3, y * 8, 5)) * (1 - sm(0.5, 0.6, y)); c = mix(c, y < 0.3 ? [150, 92, 160] : [255, 186, 150], cl * 0.75);
    if (y < 0.3) { const q = hash(px | 0, (y * H) | 0); if (q > 0.9988) c = mix(c, [255, 250, 230], (1 - y / 0.3) * 0.9); }
    const d = Math.hypot(x - sun[0], y - sun[1]); c = mix(c, [255, 236, 176], Math.exp(-d * 7) * 0.75); c = mix(c, [255, 250, 222], 1 - sm(0.05, 0.054, d));
    const xi = Math.max(0, Math.min(W - 1, px | 0));
    for (let i = 0; i < 3; i++) { const t = tops[i][xi]; if (y > t) { const k = ridge[i][3], n = fbm(x * 14 + i * 9, y * 26, 4); c = mix(mix(k, [255, 176, 130], 0.18 * n * (1 - i * 0.25)), [255, 160, 120], sm(0.12, 0, y - t) * 0.22 * n * 2); } }
    for (const [bx, by, r, col] of BAL) {
      const u = (x - bx) / r, v = (y - by) / r, w = v > 0 ? Math.sqrt(Math.max(0, 1 - v * v)) * (1 - 0.42 * v) : Math.sqrt(Math.max(0, 1 - v * v));
      if (v < 0.94 && Math.abs(u) < w) { const a = Math.asin(Math.max(-1, Math.min(1, u / w))) / Math.PI + 0.5, k = col[Math.floor(a * 8) % 4], l = 0.62 + 0.5 * Math.max(0, 0.6 * u - 0.35 * v + 0.45); c = [k[0] * l, k[1] * l, k[2] * l]; if (Math.abs(v - 0.1) < 0.09) c = mix(c, [40, 34, 78], 0.85); }
      else if (v > 1.18 && v < 1.42 && Math.abs(u) < 0.15) c = [104, 62, 38];
      else if (v >= 0.9 && v <= 1.18 && (Math.abs(Math.abs(u) - 0.15 - (1.18 - v) * 0.75) < 0.012 / r * 0.12)) c = [70, 48, 44];
    }
    return c;
  };
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const y = j / H; let c;
    if (y < HZ) c = scene(i, y);
    else {   // the lake: the scene upside down, pulled about by ripples
      const k = (y - HZ) / (1 - HZ), rp = (fbm(i / S / 60 + 5, j / S / (3 + 9 * k), 3) - 0.44) * (10 + 70 * k) * S;
      c = mix(scene(i + rp, Math.max(0, HZ - 0.004 - (y - HZ) * 1.35 - Math.abs(rp) / H * 0.25)), [22, 26, 70], 0.2 + 0.42 * k);
      const gl = Math.exp(-Math.abs(i / H - sun[0] + rp / H) * (16 - 6 * k)) * sm(0.42, 0.62, fbm(i / S / 26, j / S / (2 + 5 * k), 3)); c = mix(c, [255, 214, 140], gl * 0.85);
    }
    // the near shore: reeds and grass
    const sh = 0.93 + 0.05 * Math.sin(i / S / 190 + 0.6) - 0.09 * Math.pow(noise(i / S / 5, 2), 3) - 0.05 * sm(0.5, 0.8, noise(i / S / 90, 9)); if (y > sh) c = mix([24, 20, 40], [66, 44, 56], fbm(i / S / 9, j / S / 9, 3) * sm(0.1, 0, y - sh));
    const g = (hash(i + 31, j + 77) - 0.5) * 7, o = (j * W + i) * 4;
    data[o] = c[0] + g; data[o + 1] = c[1] + g; data[o + 2] = c[2] + g; data[o + 3] = 255;
  }
  return { width: W, height: H, data };
}
