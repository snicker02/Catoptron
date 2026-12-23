// Catoptron — the controls on the picture for Simple and My setup (kit-glue.js decides which show), the gallery of looks
// and the mutation grid. Their small pictures are drawn by the app's own renderer, from your photo.
// MIT License, Copyright (c) 2026 Brad Stefanov (snicker02)
import { h, buildBar, Gallery, MutationGrid, look, apart } from './simple.js';
import { LOOKS, PLAIN, lookOf, wear, fold } from '../engine/looks.js';
import { evolveLook, surpriseLook } from '../engine/evolve.js';

const $ = (id) => document.getElementById(id), VIEW = { cx: 0.5, cy: 0.5, zoom: 1, rot: 0, shiftX: 0, shiftY: 0 };
export const fileOf = (n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const spread = (l) => { let m = 0, v = 0; const q = l.px, N = q.length / 4; for (let i = 0; i < q.length; i += 4) { const y = (q[i] + q[i + 1] + q[i + 2]) / 765; m += y; v += y * y; } return Math.sqrt(Math.max(0, v / N - (m / N) ** 2)); };
const worth = (l) => l.mean > 0.05 && l.mean < 0.92 && l.hot < 0.7 && spread(l) > 0.055;   // not black, not washed out, not flat
const MAIN = 6;   // how many programs stay linked when the grid closes

export class OnPicture {
  constructor(app) {
    this.app = app; this.sims = new Set(); this.probe = h('canvas'); this.busy = 0; this.aimed = {}; this.strip = {}; this.at = { ...VIEW };
    const view = app.stage, T = (id, text, title, fn) => (this.strip[id] = h('button', { type: 'button', text, title, onclick: fn }));
    this.stripEl = h('div', { class: 'sb-strip', role: 'group', 'aria-label': 'Photo', hidden: true },
      T('open', 'Choose a photo…', 'Your own photo', () => $('file').click()),
      T('cam', 'Camera', 'Use the camera live', () => { app.setSource(app.cameraOn() ? 'lake' : 'camera'); this.watch(); }),
      T('flip', 'Flip camera', 'Front or back', () => app.flipCamera()),
      T('test', 'Sample', 'The built-in picture', () => { app.setSource('lake'); this.watch(); }),
      T('orig', 'Original photo', 'Go back to the photo you started from', () => this.job(() => this.app.originalPhoto())));
    const { bar, btn } = buildBar(view, [
      ['photo', 'photo', 'Photo', 'Use your own photo or the camera', () => { this.stripEl.hidden = !this.stripEl.hidden; this.sync(); }],
      ['looks', 'pictures', 'Looks', 'Pick a look by its picture', () => this.openLooks()],
      ['more', 'more', 'More like this', 'See eight variations of this and pick the one you like', () => this.openGrid(true)],
      ['evolve', 'evolve', 'Evolve', 'Change this a little', () => this.evolve()],
      ['surprise', 'surprise', 'Surprise me', 'A brand-new look', () => this.surprise()],
      ['apply', 'apply', 'Apply', 'Make this picture your photo, and carry on from it', () => this.applyIt()],
      ['view', 'view', 'Reset view', 'Center the picture again', () => { app.adopt({ ...app.state(), ...this.at }); this.moved(); }]
    ]);
    this.bar = bar; this.btn = btn; btn.view.hidden = true;
    this.wait = h('div', { class: 'sb-wait', role: 'status', hidden: true, text: 'Working…' });
    this.start = h('div', { class: 'sb-start' }, h('b', { text: 'Start with a picture' }),
      h('div', {}, h('button', { type: 'button', class: 'go', text: 'Choose a photo…', onclick: () => $('file').click() }), h('button', { type: 'button', text: 'Use a sample', onclick: () => this.openLooks() })));
    view.append(this.stripEl, this.wait, this.start);
    this.gallery = new Gallery({ host: view, title: 'Looks', version: app.VERSION, current: () => this.current, onPick: (n) => this.pick(n),
      groups: () => Object.entries(LOOKS).map(([g, l]) => [g, Object.keys(l).map((n) => ({ key: n, name: n, file: fileOf(n) }))]) });
    // with a picture of your own the gallery is redrawn from it
    const open = this.gallery.open.bind(this.gallery), close = this.gallery.close.bind(this.gallery);
    this.gallery.open = () => { open(); if (app.src() !== 'lake') this.queue = [...this.gallery.list.querySelectorAll('.sb-t')]; };
    this.gallery.close = () => { close(); this.queue = null; if (this.now) { this.free(this.now.s); this.now = null; } this.done(); };
    this.grid = new MutationGrid({ host: view, aspect: () => view.clientWidth / Math.max(1, view.clientHeight), parent: () => app.state(), breed: (p, s) => evolveLook(p, s),
      apply: (p) => { this.current = null; app.adopt(p); this.home(); }, begin: () => { this.clear(); this.turn = 0; this.per = 6; }, end: () => { this.clear(); this.done(); }, frame: () => {} });   // frame() below draws the tiles, on the app's own clock
  }
  open() { return this.gallery.isOpen || this.grid.isOpen; }
  home() { const s = this.app.state(); for (const k in VIEW) this.at[k] = s[k]; this.moved(); }
  moved() { const s = this.app.state(); this.btn.view.hidden = !Object.keys(VIEW).some((k) => Math.abs(s[k] - this.at[k]) > 1e-3); }
  loaded() { this.start.remove(); this.sync(); }
  watch() { this.start.remove(); this.sync(); clearInterval(this.looking); let n = 0; this.looking = setInterval(() => { this.sync(); if (++n > 60) clearInterval(this.looking); }, 250); }   // the camera takes a moment, or says no
  sync() {
    const on = !this.stripEl.hidden, cam = this.app.cameraOn();
    this.btn.photo.classList.toggle('on', on); this.btn.photo.setAttribute('aria-expanded', String(on)); this.strip.cam.classList.toggle('on', cam); this.strip.flip.hidden = !cam; this.strip.orig.hidden = !this.app.applied(); this.strip.test.classList.toggle('on', this.app.src() === 'lake');
  }
  // Runs one thing at a time, and says so when it takes a moment
  async job(fn) {
    if (this.busy) return; if (!this.app.ready()) { this.app.toast('Not ready yet'); return; }
    this.busy = 1; const t = setTimeout(() => { this.wait.hidden = false; }, 250);
    try { if (this.start.isConnected && !this.app.ownPhoto()) this.app.setSource('lake'); this.start.remove(); this.app.play(); await fn(); } catch (e) { console.error(e); this.app.toast('That did not work: ' + e.message); } finally { clearTimeout(t); this.wait.hidden = true; this.busy = 0; this.sync(); }
  }

  // ---------- small pictures of other looks ----------
  sim(st, w, hh) { const s = { st, w, h: hh }; this.sims.add(s); return s; }
  free(s) { if (s && this.sims.delete(s)) this.app.free(s); }
  clear() { for (const s of [...this.sims]) this.free(s); }
  step(s, n = 1) { for (let i = 0; i < n; i++) this.app.draw(s.st, s, s.w, s.h); }
  copy(s, cv) { if (cv.width !== s.w || cv.height !== s.h) { cv.width = s.w; cv.height = s.h; } cv.getContext('2d').drawImage(this.app.canvas, 0, 0); }
  done() { this.app.trim(MAIN); this.app.back(); }   // hands the canvas back to the main picture
  async linked(st) { for (let i = 0; i < 1500; i++) { const l = this.app.linked(st); if (l > 0) return true; if (l < 0 || !this.app.ready()) return false; await new Promise((r) => setTimeout(r, 8)); } return false; }
  seen(st) {   // what it looks like, in the view's own shape; its program has to be linked
    const v = this.app.stage, a = v.clientWidth / Math.max(1, v.clientHeight), s = this.sim(st, Math.max(32, Math.round(120 * Math.sqrt(a))), Math.max(32, Math.round(120 / Math.sqrt(a)))); this.step(s, st.rend === 5 ? 12 : 1); this.copy(s, this.probe); this.free(s); return look(this.probe);
  }
  // Mirrors show one small part of the photo over and over. If that part is empty sky, slide the photo until there is
  // something in it (a Shift fold at the end of the stack). Remembered per look until the photo changes.
  async aim(st, n) {
    const src = this.app.photoKey(); if (this.aimedFor !== src || this.app.live()) { this.aimed = {}; this.aimedFor = src; }
    const at = (x, y) => (x || y ? { ...st, stack: [...st.stack, fold('Shift', { X: x, Y: y })] } : st), was = n && this.aimed[n]; if (was) return at(...was);
    if (!(await this.linked(at(0.1, 0)))) return st;
    const score = (x, y) => { const l = this.seen({ ...st, stack: [...st.stack, fold('Shift', { X: x, Y: y })] }); return spread(l) - Math.max(0, l.hot - 0.15) * 0.6; };
    let spot = [0, 0], best = score(0, 0) + 0.03;   // where it is wins a near tie
    for (const [x, y] of [[-0.3, 0], [0.3, 0], [0, 0.25], [0, -0.25], [-0.3, 0.25], [0.3, 0.25], [-0.3, -0.25], [0.3, -0.25], [-0.55, 0], [0.55, 0], [-0.55, 0.2], [0.55, 0.2]]) { const s = score(x, y); if (s > best) { best = s; spot = [x, y]; } }
    if (n) this.aimed[n] = spot; return at(...spot);
  }
  async named(n) { const d = lookOf(n), st = wear(this.app.state(), this.app.start(), d); return d.aim ? this.aim(st, n) : st; }

  // Apply: this picture becomes the photo, seen as it is, ready for the next look
  applyIt() { this.job(async () => { if (!(await this.app.applyPicture((st) => ({ ...wear(st, this.app.start(), lookOf(PLAIN)), vign: 0, grain: 0 })))) return; this.current = PLAIN; this.home(); this.stripEl.hidden = false; }); }
  openLooks() { if (!this.gallery.isOpen) this.job(async () => this.gallery.open()); }
  pick(n) { this.job(async () => { const st = await this.named(n); if (!(await this.linked(st))) throw new Error('this device could not draw it'); this.app.adopt(st, n === PLAIN ? 'Your photo, untouched' : n, n === PLAIN); this.current = n; this.home(); }); }
  async best(make, was, n = 8) {   // tries a few and takes the first that shows something new
    let st = null; for (let i = 0; i < n; i++) { const a = await make(i); if (!(await this.linked(a))) continue; st = a; const l = this.seen(a); if (worth(l) && (!was || apart(l, was) > 0.03)) break; }
    this.done(); if (!st) throw new Error('nothing could be drawn'); this.current = null; this.app.adopt(st); this.home();
  }
  evolve() { this.job(async () => { const now = this.app.state(); await this.linked(now); const was = this.seen(now); await this.best((i) => evolveLook(now, 0.4 + i * 0.07), was); }); }
  surprise() { this.job(async () => { await this.best(async () => { const d = surpriseLook(), st = wear(this.app.state(), this.app.start(), d); return d.aim ? this.aim(st) : st; }, null); }); }
  openGrid(simple) { this.job(async () => { this.grid.open(simple); }); }

  // while the gallery or the grid is open, in place of the main picture
  frame(dt) {
    if (!this.app.ready()) { if (this.grid.isOpen) this.grid.close(); if (this.gallery.isOpen) this.gallery.close(); return; }
    if (this.grid.isOpen) this.tiles(dt); else if (this.queue) this.thumb();
  }
  tiles(dt) {
    const g = this.grid, tiles = g.tiles, home = tiles.find((t) => t.mine); if (!home) return;
    if (dt > 0.045) this.per = Math.max(2, this.per - 1); else if (dt < 0.024) this.per = Math.min(tiles.length, this.per + 1);   // a slow device moves fewer tiles a frame
    for (let k = 0; k < Math.min(this.per, tiles.length); k++) {
      const t = home.ready ? tiles[this.turn++ % tiles.length] : home;
      if (t.sim && t.simOf !== t.look) { this.free(t.sim); t.sim = null; }
      const l = t.look ? this.app.linked(t.look) : 0; if (l < 0) { if (t.tries < 8) g.again(t); continue; } if (!l) continue;   // still linking: the others go on
      if (!t.sim) { t.sim = this.sim(t.look, g.tw, g.th); t.simOf = t.look; }
      const echo = t.look.rend === 5; this.step(t.sim, t.ready ? 1 : echo ? 6 : 1); t.n += 6; if (!t.ready && echo && t.n < 24) continue;
      this.copy(t.sim, t.cv);
      if (!t.ready) { const s = look(t.cv); if (t.mine) t.seen = s; if (!t.mine && t.tries < 5 && !(worth(s) && apart(s, home.seen || s) > 0.025)) g.again(t); else g.ready(t); }
    }
    this.app.trim(28);
  }
  thumb() {   // the gallery's pictures from your own photo: the ones in sight, one after another
    if (this.now) { const j = this.now; if (!j.s) return; this.step(j.s, j.s.st.rend === 5 ? 12 : 1); const cv = h('canvas'), old = j.b.querySelector('img, canvas'); this.copy(j.s, cv); if (old) old.replaceWith(cv); else j.b.prepend(cv); this.free(j.s); this.now = null; this.app.trim(12); return; }
    const box = this.gallery.list.getBoundingClientRect(), i = this.queue.findIndex((b) => { const r = b.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; }); if (i < 0) return;
    const j = this.now = { b: this.queue.splice(i, 1)[0], s: null };
    this.named(j.b.dataset.key).then(async (st) => { const ok = await this.linked(st); if (this.now !== j) return; if (ok) j.s = this.sim(st, 320, 200); else this.now = null; }, (e) => { console.error(e); if (this.now === j) this.now = null; });
  }
}
