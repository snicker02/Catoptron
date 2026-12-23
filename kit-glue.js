/* Catoptron on snicker-kit, the snicker02 desktop controls (kit/: Catoptron's own copy, with the Simple / My setup /
   Full setups). Each panel group
   (and the Animation timeline) becomes a kit section: a floating palette on desktop, a tab on phones. The kit turns
   their sliders, toggles, lists and colours into compact fields that drive the original inputs, so main.js keeps
   working as it is.  MIT License, Copyright (c) 2026 Brad Stefanov (snicker02) */
import { lookNames } from './engine/looks.js';
const $ = (id) => document.getElementById(id);
// shared by the kit glue files: fit a rendered canvas to the size picked in the kit's Export panel and save it
function skFit(src, w, h, smooth) {
  if (src.width === w && src.height === h) return src;
  let cur = src, cw = src.width, ch = src.height;
  if (smooth !== false) {
    while (cw / 2 >= w && ch / 2 >= h) {
      const t = document.createElement('canvas'); t.width = Math.round(cw / 2); t.height = Math.round(ch / 2);
      const g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(cur, 0, 0, t.width, t.height);
      cur = t; cw = t.width; ch = t.height;
    }
  }
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const g = out.getContext('2d'); g.imageSmoothingEnabled = smooth !== false; g.imageSmoothingQuality = 'high';
  g.drawImage(cur, 0, 0, w, h);
  return out;
}
function skSave(canvas, o, base) {
  return new Promise((res, rej) => canvas.toBlob((b) => {
    if (!b) { rej(new Error('encode failed')); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = base + '.' + o.ext;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); res();
  }, o.mime, o.quality));
}

// What each setup shows. Name what's in the sections: sliders, lists and ticks are items by themselves (their ids);
// rows of buttons, the fold stack and other lists that change shape are named here.
function setups(C, sections) {
  const name = (n, id, label) => { if (!n) return; n.dataset.item = id; n.dataset.itemLabel = label; };
  const whole = { 'Fold stack': 'folds', Draw: 'draw', 'Audio reactivity': 'audio', 'Cellular automata': 'ca', Fluid: 'fluid' };   // one tick for all of it: their parts only work together
  for (const s of sections) {
    const kids = [...s.el.children].filter((n) => !n.matches('h2, .note, .sk-notes'));
    if (whole[s.title]) { const box = document.createElement('div'); box.className = 'sk-whole'; name(box, 'all.' + whole[s.title], 'All of ' + s.title); kids[0].before(box); box.append(...kids); continue; }
    if (s.title === 'Renderer') {   // the choice, and the settings that come and go with it
      const own = [kids[0], ...['depthRow', 'fbRow', 'moshRow', 'rdRow'].map($)], box = document.createElement('div'); box.className = 'sk-whole'; name(box, 'rend', 'Renderer and its own settings'); own[0].before(box); box.append(...own);
      for (const n of own) kids.splice(kids.indexOf(n), 1);
    }
    for (const r of kids) {
      if (r.id === 'saveRow' || r.id === 'clipRow' || r.type === 'file') continue;
      if (r.matches('.tl-group, #kfList, .tl-scrub') || r.id === 'vidRow' || r.id === 'camRow') { name(r, r.id || 'anim.' + kids.indexOf(r), { vidRow: 'Video controls', camRow: 'Camera controls', kfList: 'Keyframes' }[r.id] || (r.matches('.tl-scrub') ? 'Time' : [...r.querySelectorAll('button')].map((b) => b.textContent.replace(/[^\w ]/g, '').trim() || b.title).filter(Boolean).join(', '))); continue; }
      const b = [...r.querySelectorAll('button:not(.arbtn), .filebtn')]; if (!b.length || r.querySelector('input[type=range], input[type=color]')) continue;
      const lab = r.querySelector('label:not(.filebtn)'), id = b[0].id || b[0].htmlFor || 'row.' + kids.indexOf(r);
      name(r, 'b.' + id, lab ? lab.textContent.trim() : [...r.querySelectorAll('button, .filebtn')].map((x) => x.textContent.replace(/[…]/g, '').trim()).join(', '));
    }
  }
  const B = C.pic.btn, on = 'On the picture', top = 'Top bar';
  return {
    simple: ['top.undo', 'top.export', 'top.play', 'bar.photo', 'bar.looks', 'bar.more', 'bar.evolve', 'bar.surprise', 'bar.apply', 'bar.view'],
    labels: { export: 'Save' },
    save: () => { const [w, h] = C.size(), k = Math.min(2, 3200 / Math.max(w, h)); C.exportStill(Math.round(w * k), Math.round(h * k)); },
    items: [
      { id: 'bar.photo', label: 'Photo', group: on, tip: 'Your own photo or the camera', els: [B.photo, C.pic.stripEl] },
      { id: 'bar.looks', label: 'Looks', group: on, tip: 'Every look as a picture', els: [B.looks] },
      { id: 'bar.more', label: 'More like this', group: on, tip: 'Eight variations to pick from', els: [B.more] },
      { id: 'bar.evolve', label: 'Evolve', group: on, tip: 'Change it a little', els: [B.evolve] },
      { id: 'bar.surprise', label: 'Surprise me', group: on, tip: 'A brand-new look', els: [B.surprise] },
      { id: 'bar.apply', label: 'Apply', group: on, tip: 'The picture becomes your photo; Photo has the way back', els: [B.apply] },
      { id: 'bar.view', label: 'Reset view', group: on, tip: 'Shows once you have moved', els: [B.view] },
      { id: 'top.play', label: 'Pause and play', group: top, els: [$('pauseBtn')] },
      { id: 'top.new', label: 'New', group: top, tip: 'Start from scratch', els: [$('newBtn')] },
      { id: 'top.key', label: 'Key', group: top, tip: 'Set a keyframe for Animation', els: [$('kfSetBtn')] },
      { id: 'top.guide', label: 'Guide', group: top, tip: 'The full user guide', els: [$('helpBtn')] }
    ],
    note: false,   // every look sets dozens of values: "hidden in use" would always be on
    onChange: () => C.setLevel()
  };
}

function start() {
  if (!window.SnickerKit) {
    document.body.insertAdjacentHTML('afterbegin', '<p style="padding:30px;font:15px system-ui;color:#ddd;background:#111;margin:0">The shared controls (snicker-kit.js) did not load.</p>');
    return;
  }
  const C = window.catoptronKit;
  // the kit's Export menu replaces Export PNG and its size list
  const park = document.createElement('div'); park.hidden = true; document.body.append(park);
  park.append($('exportBtn'), $('exportSize'));
  const ICONS = { 'Image': 'open', 'Record': 'anim', 'Presets': 'preset', 'Chance': 'random', 'Glass': 'lens', 'Fold stack': 'layers',
    'Renderer': 'render', 'IFS': 'shape', 'Draw': 'brush', 'Cellular automata': 'detail', 'Fluid': 'warp', 'Motion': 'anim', 'Audio reactivity': 'sparkle', 'Animation': 'anim' };
  const title = (h2) => { const c = h2.cloneNode(true); c.querySelectorAll('span,button').forEach((n) => n.remove()); return c.textContent.trim(); };
  const groups = [...document.querySelectorAll('#panelL > .group, #panelR > .group')];
  const sections = groups.map((g, i) => {
    g.classList.remove('collapsed');
    // the "?" in each heading shows the notes; headings are hidden in palettes, so the switch moves to the bottom
    const notes = g.querySelectorAll('.note');
    if (notes.length) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'sk-notes'; b.textContent = 'ⓘ Notes';
      b.addEventListener('click', () => { const on = !notes[0].classList.contains('show'); notes.forEach((n) => n.classList.toggle('show', on)); b.classList.toggle('on', on); });
      g.append(b);
    }
    const t = title(g.querySelector('h2'));
    return { id: 'g' + i, title: t, icon: ICONS[t] || 'dot', el: g };
  });
  const tl = $('timeline'); tl.classList.remove('tl-collapsed');
  sections.push({ id: 'anim', title: 'Animation', icon: 'anim', el: tl });
  const levels = setups(C, sections);
  const kit = window.SnickerKit.create({
    app: 'Catoptron', version: '2.2.0', levels,
    viewer: $('stage'),
    sections,
    presets: lookNames().map((n) => ({ name: n, run: () => C.pic.pick(n) })), presetFiles: false,
    accessory: '.arbtn',   // the per-slider ♪ (react to audio) toggles stay inside their fields
    history: { undo: C.undo, redo: C.redo, state: () => ({ undo: C.canUndo(), redo: C.canRedo() }), keys: false },
    actions: {
      open: () => $('file').click(),
      random: () => $('rand').click(),
      reset: () => $('reset').click(),
      shelf: window.SnickerShelf ? () => $('shelfBtn').click() : null
    },
    export: {
      formats: ['png', 'jpg', 'webp'], maxSize: 8192,
      source: () => C.size(),
      run: (o) => C.exportStill(o.w, o.h, o.mime, o.quality, o.ext)
    },
    keys: [['W A S D / drag', 'Move the vanishing point'], ['Q / E', 'Zoom'], ['Shift', 'Fine adjustments'], ['Space', 'Pause / resume'], ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo']],
    about: 'Fold-stack photo reflector: stack coordinate folds (Fold stack), pick a renderer, then grade it under Glass and animate it under Motion and Animation. Load a photo, drop or paste one, or use a built-in pattern. The Guide button opens the full user guide.'
  });
  window.__kit = kit;
  $('helpBtn').textContent = 'Guide';
  ['newBtn', 'pauseBtn', 'kfSetBtn', 'helpBtn'].forEach((id) => kit.addTop($(id)));
  document.querySelector('body > header:not(.sk-top)').hidden = true;
  document.querySelector('body > main').hidden = true;
  kit.syncHistory(); C.setLevel();
}
(function wait(n) { if (window.catoptronKit || n > 400) start(); else setTimeout(() => wait(n + 1), 25); })(0);
