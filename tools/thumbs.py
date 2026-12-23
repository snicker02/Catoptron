#!/usr/bin/env python3
"""Pictures for the gallery of looks: python3 tools/thumbs.py [--all] [file ...]

Opens Catoptron in headless Chrome and saves thumbs/<look>.jpg (240 x 150) for every look, drawn on the built-in picture. Makes only the missing ones; --all redoes them. Needs: pip install playwright pillow,
and Google Chrome (set CHROME to its path). Run it after adding a look.
"""
import base64, functools, http.server, io, os, sys, threading, time
from playwright.sync_api import sync_playwright
from PIL import Image
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); out = os.path.join(root, 'thumbs'); os.makedirs(out, exist_ok=True)
only = [a for a in sys.argv[1:] if a != '--all']
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=root)); threading.Thread(target=srv.serve_forever, daemon=True).start()
url = f'http://127.0.0.1:{srv.server_port}/'
SHOT = """async (name) => { const p = catoptronKit.pic, a = p.app, st = await p.named(name), s = p.sim(st, 480, 300), c = document.createElement('canvas');
  await p.linked(st); p.step(s, st.rend === 5 ? 60 : 1); p.copy(s, c); p.free(s); a.trim(4); return c.toDataURL('image/png').split(',')[1]; }"""
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    g = b.new_page(viewport={'width': 320, 'height': 240}); g.set_default_timeout(300000)
    g.route('**/*', lambda r: r.continue_() if r.request.url.startswith((url, 'blob:', 'data:')) else r.abort())
    g.add_init_script("let n = 0; const raf = requestAnimationFrame; window.requestAnimationFrame = (f) => (String(f).startsWith('function frame(') && n++ > 2 ? 0 : raf(f))")   # no live drawing meanwhile
    g.goto(url); g.wait_for_function('window.__kit'); g.evaluate('catoptronKit.pic.app.setSource("lake")')
    for id, file in g.evaluate('async () => { const m = await import("/ui/onpicture.js"), q = await import("/engine/looks.js"); return q.lookNames().map((n) => [n, m.fileOf(n)]); }'):
        to = f'{out}/{file}.jpg'
        if (only and file not in only) or (os.path.exists(to) and not only and '--all' not in sys.argv): continue
        t = time.time(); im = Image.open(io.BytesIO(base64.b64decode(g.evaluate(SHOT, id)))).convert('RGB').resize((240, 150), Image.LANCZOS)
        im.save(to, quality=82, optimize=True, progressive=True); print(file, f'{time.time() - t:.1f}s', flush=True)
    b.close()
