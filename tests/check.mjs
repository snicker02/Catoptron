// node tests/check.mjs   The looks, Evolve and Surprise me stay in range, keep your photo and settings, and have pictures.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { OPS } from '../engine/ops.js';
import { MAX_OPS, assemble } from '../engine/assemble.js';
import { LOOKS, PLAIN, KEEP, byName, lookNames, lookOf, wear } from '../engine/looks.js';
import { PARTS, evolveLook, surpriseLook } from '../engine/evolve.js';
const file = (p) => new URL('../' + p, import.meta.url), read = (p) => readFileSync(file(p), 'utf8'), main = read('main.js');
const start = new Function('return ' + main.slice(main.indexOf('const state = {') + 14, main.indexOf('};', main.indexOf('const state = {')) + 1))();
const html = read('index.html'), limits = {}; for (const m of html.matchAll(/<input type="range" id="(\w+)" min="([-\d.]+)" max="([-\d.]+)"/g)) limits[m[1]] = [+m[2], +m[3]];
const inside = (s, what) => {
  for (const k in s) { assert(k in start, `${what}: ${k}`); if (limits[k]) assert(s[k] >= limits[k][0] - 1e-6 && s[k] <= limits[k][1] + 1e-6, `${what}: ${k} = ${s[k]}`); }
  assert(s.stack.length <= MAX_OPS, what); assert(s.rend >= 0 && s.rend <= 12 && Number.isInteger(s.rend)); assert(/^#[0-9a-f]{6}$/i.test(s.tint), s.tint);
  for (const f of s.stack) { const P = OPS[f.t].params; assert.equal(f.p.length, P.length); P.forEach(([n, lo, hi, st], i) => { const v = f.p[i]; assert(Number.isFinite(v) && v >= lo - 1e-6 && v <= hi + 1e-6, `${what}: ${OPS[f.t].name} ${n} = ${v}`); if (st >= 1) assert(Number.isInteger(v), `${what}: ${OPS[f.t].name} ${n} = ${v}`); }); }
};
const mine = { ...start, src: 'user', aspect: '1:1', strokes: [{ a: 1 }], aroutes: [], audioGain: 2, fluidOn: 1, seed: 3, ifsOn: 1, burst: 1, vidRate: 2 }, kept = (o, what) => { for (const k in mine) if (KEEP.test(k)) assert.deepEqual(o[k], mine[k], `${what}: ${k} changed`); };
assert(Object.values(PARTS).flat().every((n) => n in byName)); const names = lookNames(); assert.equal(new Set(names).size, names.length); assert.equal(names[0], PLAIN); assert.equal(lookOf(PLAIN).stack.length, 0);
for (const n of names) {
  const was = JSON.stringify(lookOf(n)), o = wear(mine, start, lookOf(n)); inside(o, n); kept(o, n); assert.equal(o.ifsOn, 0); assert.equal(o.burst, 0); assert(!('aim' in o)); assert(assemble(o.stack.map((s) => s.t), o.rend).length > 100);
  assert(existsSync(file('thumbs/' + n.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.jpg')), 'no picture: ' + n);
  for (let i = 0; i < 150; i++) { const b = JSON.stringify(o), e = evolveLook(o, i / 150); inside(e, n + ' evolved'); kept(e, n + ' evolved'); assert.equal(JSON.stringify(o), b); assert.notEqual(JSON.stringify(e), b); for (const k of ['cx', 'cy', 'burst', 'jitter', 'stutter']) assert.equal(e[k], o[k]); }
  assert.equal(JSON.stringify(lookOf(n)), was);
}
for (let i = 0; i < 3000; i++) { let o = wear(mine, start, surpriseLook()); inside(o, 'surprise'); kept(o, 'surprise'); assert(o.stack.length >= 1); if (i % 10 === 0) for (let j = 0; j < 12; j++) { o = evolveLook(o, 1); inside(o, 'far from home'); } }
const hidden = wear(mine, start, lookOf('Lace')); hidden.stack.push({ ...hidden.stack[0], p: [...hidden.stack[0].p], mute: true }); for (let i = 0; i < 300; i++) assert(evolveLook(hidden, 1).stack.some((s) => s.mute), 'hidden folds are kept');
const V = main.match(/VERSION = '([^']+)'/)[1]; for (const m of html.matchAll(/(?:simple|snicker-kit|main|kit-glue)\.(?:css|js)\?v=([\d.]+)/g)) assert.equal(m[1], V, m[0]);
assert(read('kit-glue.js').includes(`version: '${V}'`) && read('README.md').includes(`- **${V}**`));
assert(main.includes(`glcache.js?v=${V}`));
console.log(`all checks passed: ${names.length} looks in ${Object.keys(LOOKS).length - 1} groups`);
