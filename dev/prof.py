import subprocess,sys,time,urllib.request,json
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent.parent
chart=Path(sys.argv[1]) if len(sys.argv)>1 else root/"dev/stress.sus"
srv=subprocess.Popen([sys.executable,str(root/"overlay_effects.py"),"--no-browser","--port","8792"],cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
try:
    for _ in range(50):
        try: urllib.request.urlopen("http://127.0.0.1:8792/hud");break
        except Exception: time.sleep(.2)
    with sync_playwright() as p:
        b=p.chromium.launch();pg=b.new_page(viewport={"width":2000,"height":1200});pg.goto("http://127.0.0.1:8792/hud");pg.wait_for_timeout(2500)
        pg.set_input_files("#file",str(chart.resolve()));pg.wait_for_timeout(1200)
        c=pg.context.new_cdp_session(pg);c.send("Profiler.enable");c.send("Profiler.start")
        pg.evaluate("()=>{const o=opts();for(let f=120;f<1000;f+=4)render(cx,f+o.offset,o,PED)}")
        prof=c.send("Profiler.stop")["profile"]
        nodes={n["id"]:n for n in prof["nodes"]};self={}
        dt=prof["timeDeltas"]
        for i,s in enumerate(prof["samples"]):self[s]=self.get(s,0)+dt[i]
        agg={}
        for i,v in self.items():
            f=nodes[i]["callFrame"];k=f["functionName"]+":"+str(f["lineNumber"]);agg[k]=agg.get(k,0)+v
        tot=sum(agg.values())
        for k,v in sorted(agg.items(),key=lambda x:-x[1])[:14]:print("%5.1f%%  %s"%(v/tot*100,k))
        b.close()
finally: srv.terminate()
