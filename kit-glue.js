/* Catoptron on snicker-kit, the shared snicker02 desktop controls (loaded from the site root). Each panel group
   (and the Animation timeline) becomes a kit section: a floating palette on desktop, a tab on phones. The kit turns
   their sliders, toggles, lists and colours into compact fields that drive the original inputs, so main.js keeps
   working as it is.  MIT License, Copyright (c) 2026 Brad Stefanov (snicker02) */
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

function start() {
  if (!window.SnickerKit) {
    document.body.insertAdjacentHTML('afterbegin', '<p style="padding:30px;font:15px system-ui;color:#ddd;background:#111;margin:0">The shared controls (snicker-kit.js) did not load from snicker02.github.io.</p>');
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
  const kit = window.SnickerKit.create({
    app: 'Catoptron', version: '2.0.1',
    viewer: $('stage'),
    sections,
    presets: false,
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
  kit.syncHistory();
}
(function wait(n) { if (window.catoptronKit || n > 400) start(); else setTimeout(() => wait(n + 1), 25); })(0);
