#!/usr/bin/env python3
"""Headless check: serve hud.html, load dev/test.sus (or argv[1]), screenshot frames to dev/shots/. Prints console errors + timing."""
import subprocess, sys, time, json, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parent.parent
chart = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / "dev" / "test.sus"
secs = [float(x) for x in sys.argv[2:]] or [2.05, 2.15, 2.3, 4.05, 4.2, 6.1, 8.1, 10.2, 12.3, 14.05, 15.0, 17.1, 18.2]
shots = root / "dev" / "shots"; shots.mkdir(exist_ok=True)
srv = subprocess.Popen([sys.executable, str(root / "overlay_effects.py"), "--no-browser", "--port", "8799"], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(50):
        try: urllib.request.urlopen("http://127.0.0.1:8799/hud"); break
        except Exception: time.sleep(.2)
    with sync_playwright() as p:
        b = p.chromium.launch(); pg = b.new_page(viewport={"width": 2000, "height": 1200})
        logs = []; pg.on("console", lambda m: logs.append(m.type + ": " + m.text)); pg.on("pageerror", lambda e: logs.append("PAGEERROR: " + str(e)))
        pg.goto("http://127.0.0.1:8799/hud"); pg.wait_for_function("window.ready!==undefined||document.getElementById('file')")
        pg.wait_for_timeout(2500)
        pg.set_input_files("#file", str(chart)); pg.wait_for_timeout(1500)
        print("msg:", pg.inner_text("#msg"), "| info:", pg.inner_text("#cinfo"))
        print("fx ready:", pg.evaluate("MMWFX.ready"), "failed:", pg.evaluate("MMWFX.failed"), "n lib:", pg.evaluate("MMWFX.names().length"))
        print("hits", pg.evaluate("STAGE.hits.length"), "holds", pg.evaluate("STAGE.holds.length"), "ticks", pg.evaluate("STAGE.ticks.length"))
        for t in secs:
            ms = pg.evaluate("(t)=>{curF=t*FPS+opts().offset;const a=performance.now();draw();return performance.now()-a}", t)
            pg.locator("#cv").screenshot(path=str(shots / f"t{t:07.3f}.png")); print(f"t={t:6.2f}s draw {ms:6.1f} ms")
        print("\n".join(logs[:30])); b.close()
finally:
    srv.terminate()
