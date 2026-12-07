#!/usr/bin/env python3
"""Average/max draw() ms over the test chart (and effect-only ms). Usage: python dev/bench.py [chart]"""
import subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parent.parent
chart = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / "dev" / "test.sus"
srv = subprocess.Popen([sys.executable, str(root / "overlay_effects.py"), "--no-browser", "--port", "8793"], cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(50):
        try: urllib.request.urlopen("http://127.0.0.1:8793/hud"); break
        except Exception: time.sleep(.2)
    with sync_playwright() as p:
        b = p.chromium.launch(); pg = b.new_page(viewport={"width": 2000, "height": 1200})
        pg.goto("http://127.0.0.1:8793/hud"); pg.wait_for_timeout(2500)
        pg.set_input_files("#file", str(chart)); pg.wait_for_timeout(1200)
        r = pg.evaluate("""()=>{const o=opts(),res={};
          for(const [k,fx] of [['mmw',true],['off',false]]){$('lfx').checked=fx;const o2=opts();const a=[];
            for(let f=2*60;f<19*60;f+=3){const t0=performance.now();render(cx,f+o2.offset,o2,PED);a.push(performance.now()-t0)}
            a.sort((x,y)=>x-y);res[k]={avg:a.reduce((s,x)=>s+x,0)/a.length,p95:a[Math.floor(a.length*.95)],max:a[a.length-1]}}
          return res}""")
        for k, v in r.items(): print(k, {a: round(x, 1) for a, x in v.items()})
        print("fx cost avg: %.1f ms, p95 ~%.1f, max %.1f" % (r['mmw']['avg'] - r['off']['avg'], r['mmw']['p95'] - r['off']['p95'], r['mmw']['max'] - r['off']['max']))
        b.close()
finally: srv.terminate()
