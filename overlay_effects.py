#!/usr/bin/env python3
"""
PJSK overlay tools (local web UI, English).
  /     end-of-chart effects (FULL COMBO, ALL PERFECT, ...) -> transparent video
  /hud  score / combo / life / judgement HUD drawn from a chart -> transparent video

Put overlay_effects.py AND hud.html in the root of pjsekai-overlay-APPEND (next to
assets/ and extra-assets/), then run:
    python overlay_effects.py
Requires Python 3.8+ and ffmpeg/ffprobe on PATH. No other dependencies.

The effects (FULL COMBO, ALL PERFECT, LIVE CLEAR, ...) are pre-rendered videos on a
black background. This tool turns "black" into real transparency (alpha = brightest
channel, colour un-premultiplied) so they can be dropped over footage in any editor.
Reminder: the project's Terms of Use (credit text in your video description) still apply.
"""
import argparse, json, re, shutil, subprocess, threading, time, urllib.request, uuid, webbrowser
from urllib.parse import parse_qs, unquote, urlparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

TITLES = {"ap": "ALL PERFECT", "fc": "FULL COMBO", "lc": "LIVE CLEAR",
          "finish": "LIVE FINISH", "fail": "LIVE FAILED"}
EN_TITLES = {"lc": "SHOW CLEAR", "finish": "SHOW FINISHED", "fail": "SHOW FAILED"}
ORDER = ["ap", "fc", "lc", "finish", "fail"]

HERE = Path(__file__).resolve().parent
ROOT = HERE
OUT = ROOT / "output"
HUD = {"proc": None, "dir": None, "n": 0, "fmt": None, "out": None, "err": ""}
JOBS = {}
_probe_cache = {}


def find_files():
    d = ROOT / "extra-assets" / "ap-fc-clear-fail"
    files = sorted(d.glob("*.mp4")) if d.is_dir() else []
    if not files:  # fall back to the few effects shipped in assets/
        files = sorted((ROOT / "assets").glob("ap*.mp4"))
    return files


def describe(p):
    stem = p.stem
    if stem == "ap_default":
        return {"key": "ap", "label": "ALL PERFECT (default clip, 1334x750, long)", "skin": "default", "aspect": "16:9"}
    aspect = "4:3" if stem.endswith("_43") else "16:9"
    stem = stem[:-3] if stem.endswith("_43") else stem
    skin = "v1" if stem.endswith("-v1") else "v3"
    stem = stem[:-3] if stem.endswith("-v1") else stem
    en = stem.endswith("-en")
    key = stem[:-3] if en else stem
    title = (EN_TITLES.get(key) if en else None) or TITLES.get(key, key.upper())
    return {"key": key, "label": title, "skin": skin, "aspect": aspect}


def probe(p):
    if p in _probe_cache:
        return _probe_cache[p]
    info = {"w": 0, "h": 0, "fps": 60.0, "dur": 0.0, "audio": False}
    try:
        r = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(p)],
                           capture_output=True, text=True, check=True)
        j = json.loads(r.stdout)
        for s in j.get("streams", []):
            if s["codec_type"] == "video":
                info["w"], info["h"] = s["width"], s["height"]
                n, _, dn = s.get("r_frame_rate", "60/1").partition("/")
                info["fps"] = float(n) / float(dn or 1) if float(dn or 1) else 60.0
            elif s["codec_type"] == "audio":
                info["audio"] = True
        info["dur"] = float(j["format"].get("duration", 0))
    except Exception:
        pass
    _probe_cache[p] = info
    return info


def list_effects():
    out = []
    for p in find_files():
        d = describe(p)
        i = probe(p)
        d.update(name=p.name, w=i["w"], h=i["h"], dur=round(i["dur"], 2), audio=i["audio"])
        out.append(d)
    out.sort(key=lambda e: (ORDER.index(e["key"]) if e["key"] in ORDER else 99, e["skin"] != "v3", e["aspect"], e["label"]))
    return out


def key_graph(th, final_fmt):
    """Black -> alpha. matte = max(R,G,B); colour = RGB / matte (straight alpha)."""
    clamp = ""
    if th > 0:  # crush compression noise near black so it doesn't become coloured speckle
        c = f"if(lt(val,{th}),0,val)"
        clamp = f",lutrgb=r='{c}':g='{c}':b='{c}'"
    return (f"[0:v]format=gbrp{clamp},split=2[rgbin][mx];"
            "[mx]extractplanes=g+b+r[pg][pb][pr];"
            "[pg][pb]blend=all_mode=lighten[pgb];[pgb][pr]blend=all_mode=lighten[matte0];"
            "[matte0]split=2[matteA][matteB];"
            "[rgbin][matteA]unpremultiply=inplace=0[straight];[straight]format=gbrp[straight2];"
            f"[straight2][matteB]alphamerge,format={final_fmt}[vout]")


def build_cmd(src, fmt, th, audio, stem):
    has_audio = audio and probe(src)["audio"]
    base = ["ffmpeg", "-hide_banner", "-v", "error", "-y", "-progress", "pipe:1", "-nostats", "-i", str(src)]
    amap = ["-map", "0:a:0"] if has_audio else ["-an"]
    if fmt == "prores":
        out = OUT / f"{stem}_alpha.mov"
        cmd = base + ["-filter_complex", key_graph(th, "yuva444p10le"), "-map", "[vout]"] + amap + \
              ["-c:v", "prores_ks", "-profile:v", "4444", "-qscale:v", "10", "-pix_fmt", "yuva444p10le",
               "-alpha_bits", "8", "-vendor", "apl0"] + (["-c:a", "pcm_s16le"] if has_audio else []) + [str(out)]
    elif fmt == "webm":
        out = OUT / f"{stem}_alpha.webm"
        cmd = base + ["-filter_complex", key_graph(th, "yuva420p"), "-map", "[vout]"] + amap + \
              ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "24", "-auto-alt-ref", "0", "-row-mt", "1"] + \
              (["-c:a", "libopus"] if has_audio else []) + [str(out)]
    else:  # png sequence (+ wav)
        d = OUT / f"{stem}_png"
        d.mkdir(parents=True, exist_ok=True)
        out = d
        cmd = base + ["-filter_complex", key_graph(th, "rgba"), "-map", "[vout]", "-c:v", "png", str(d / f"{stem}_%05d.png")]
        if has_audio:
            cmd += ["-map", "0:a:0", "-c:a", "pcm_s16le", str(d / f"{stem}.wav")]
    return cmd, out


def run_job(job, src, fmt, th, audio):
    stem = src.stem
    try:
        OUT.mkdir(exist_ok=True)
        cmd, out = build_cmd(src, fmt, th, audio, stem)
        info = probe(src)
        total = max(1, int(info["dur"] * info["fps"]))
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        for line in p.stdout:
            m = re.match(r"frame=(\d+)", line.strip())
            if m:
                job["progress"] = min(0.99, int(m.group(1)) / total)
        err = p.stderr.read()
        if p.wait() != 0:
            raise RuntimeError(err.strip()[-600:] or "ffmpeg failed")
        job.update(state="done", progress=1.0, output=str(out))
    except Exception as e:  # noqa: BLE001
        job.update(state="error", error=str(e))


PAGE = r"""<!doctype html><meta charset=utf-8><title>PJSK effects to transparent video</title>
<meta name=viewport content="width=device-width,initial-scale=1">
<style>
:root{--bg:#14161a;--fg:#e8eaee;--mut:#8b93a1;--card:#1d2026;--acc:#6ee7c8;--bd:#2b303a}
@media (prefers-color-scheme:light){:root{--bg:#f4f5f7;--fg:#171a1f;--mut:#667085;--card:#fff;--acc:#0f9f82;--bd:#d9dde4}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,sans-serif}
main{max-width:1100px;margin:0 auto;padding:20px;display:grid;gap:18px;grid-template-columns:300px 1fr}
@media(max-width:800px){main{grid-template-columns:1fr}}
h1{font-size:18px;margin:0 0 4px}.sub{color:var(--mut);font-size:13px;margin:0 0 14px}
.card{background:var(--card);border:1px solid var(--bd);border-radius:10px;padding:14px}
#list{max-height:78vh;overflow:auto}.grp{font-size:12px;color:var(--mut);margin:12px 0 4px;text-transform:uppercase;letter-spacing:.05em}
.fx{display:block;width:100%;text-align:left;background:none;border:1px solid transparent;color:inherit;padding:7px 9px;border-radius:7px;cursor:pointer;font:inherit}
.fx:hover{border-color:var(--bd)}.fx.on{border-color:var(--acc);background:color-mix(in srgb,var(--acc) 12%,transparent)}
.fx small{color:var(--mut)}
#stage{position:relative;aspect-ratio:16/9;border-radius:8px;overflow:hidden;background:#2a8f5c}
#stage.checker{background:conic-gradient(#8a8f98 25%,#6b707a 0 50%,#8a8f98 0 75%,#6b707a 0) 0 0/24px 24px}
#stage.photo{background:linear-gradient(135deg,#ff9a8b,#6a82fb 60%,#1f2a52)}
#stage video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;mix-blend-mode:screen}
.row{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;margin-top:12px}
label{display:flex;gap:6px;align-items:center}select,input[type=range]{accent-color:var(--acc)}
select,button.go{font:inherit;padding:6px 10px;border-radius:7px;border:1px solid var(--bd);background:var(--card);color:var(--fg)}
button.go{background:var(--acc);color:#052b22;border:0;font-weight:600;cursor:pointer;padding:8px 16px}button.go:disabled{opacity:.5;cursor:default}
.bar{height:8px;border-radius:4px;background:var(--bd);overflow:hidden;margin-top:12px;display:none}.bar i{display:block;height:100%;width:0;background:var(--acc)}
#msg{margin-top:8px;font-size:13px;word-break:break-all}.err{color:#ef6a6a}.note{color:var(--mut);font-size:12.5px;margin-top:10px}
</style>
<main>
 <section class=card><p class=sub style="margin:0 0 8px"><a href="/hud" style="color:var(--acc)">HUD overlay renderer (score, combo, life) &rarr;</a></p><h1>End-of-chart effects</h1><p class=sub>Pick an effect, preview it, export with transparency.</p><div id=list></div></section>
 <section class=card>
  <div id=stage class=""><video id=v loop muted playsinline controls></video></div>
  <div class=row>
   <label>Preview background <select id=bg><option value="">Green</option><option value=checker>Checkerboard</option><option value=photo>Gradient</option></select></label>
   <label><input type=checkbox id=snd> Preview sound</label>
  </div>
  <hr style="border:0;border-top:1px solid var(--bd);margin:14px 0">
  <div class=row>
   <label>Format <select id=fmt>
     <option value=prores>ProRes 4444 (.mov) - Premiere / Resolve / FCP</option>
     <option value=png>PNG sequence + WAV - works everywhere</option>
     <option value=webm>WebM VP9 alpha - small, Resolve / OBS / web</option></select></label>
   <label><input type=checkbox id=aud checked> Include sound</label>
  </div>
  <div class=row><label>Black cutoff <input type=range id=th min=0 max=16 value=6> <span id=thv>6</span></label>
   <span class=note style="margin:0">Raise it if you see faint speckles in the transparent area.</span></div>
  <div class=row><button class=go id=go>Export transparent video</button><span id=sel class=note style="margin:0"></span></div>
  <div class=bar id=bar><i id=fill></i></div><div id=msg></div>
  <p class=note>Prefer to skip conversion? The original files are black-background, so you can also drop them on a track and set the blend mode to <b>Screen</b> or <b>Add</b>, which is what the preview above does.</p>
 </section>
</main>
<script>
const $=id=>document.getElementById(id);let cur=null,fx=[];
const grp={ap:'ALL PERFECT',fc:'FULL COMBO',lc:'LIVE CLEAR / SHOW CLEAR',finish:'FINISH',fail:'FAILED'};
async function init(){
  const r=await fetch('/api/effects');const j=await r.json();fx=j.effects;
  if(!j.ffmpeg){$('msg').innerHTML='<span class=err>ffmpeg not found on PATH. Install it and restart.</span>';$('go').disabled=true}
  const L=$('list');let last='';
  fx.forEach(e=>{if(e.key!==last){last=e.key;const g=document.createElement('div');g.className='grp';g.textContent=grp[e.key]||e.key;L.append(g)}
    const b=document.createElement('button');b.className='fx';b.dataset.n=e.name;
    b.innerHTML=`${e.label} <small>${e.skin} | ${e.aspect} | ${e.dur}s</small>`;b.onclick=()=>pick(e);L.append(b)});
  if(fx.length)pick(fx[0]);else L.textContent='No effect videos found next to this script (extra-assets/ap-fc-clear-fail).';
}
function pick(e){cur=e;document.querySelectorAll('.fx').forEach(b=>b.classList.toggle('on',b.dataset.n===e.name));
  const v=$('v');v.src='/video/'+encodeURIComponent(e.name);v.muted=!$('snd').checked;v.play().catch(()=>{});
  $('stage').style.aspectRatio=e.w+'/'+e.h;$('sel').textContent=e.name+'  '+e.w+'x'+e.h;$('aud').disabled=!e.audio}
$('bg').onchange=()=>{$('stage').className=$('bg').value};$('snd').onchange=()=>{$('v').muted=!$('snd').checked};
$('th').oninput=()=>$('thv').textContent=$('th').value;
$('go').onclick=async()=>{if(!cur)return;$('go').disabled=true;$('msg').textContent='';$('bar').style.display='block';$('fill').style.width='0';
  const r=await fetch('/api/convert',{method:'POST',body:JSON.stringify({name:cur.name,format:$('fmt').value,threshold:+$('th').value,audio:$('aud').checked&&!$('aud').disabled})});
  const {id,error}=await r.json();if(error){$('msg').innerHTML='<span class=err>'+error+'</span>';$('go').disabled=false;return}
  const t=setInterval(async()=>{const j=await (await fetch('/api/job/'+id)).json();$('fill').style.width=Math.round(j.progress*100)+'%';
    if(j.state==='done'){clearInterval(t);$('go').disabled=false;$('msg').textContent='Saved: '+j.output}
    if(j.state==='error'){clearInterval(t);$('go').disabled=false;$('msg').innerHTML='<span class=err>'+j.error+'</span>'}},500)};
init();
</script>"""


def hud_start(req):
    fmt, name = req.get("fmt", "prores"), re.sub(r"[^\w.-]+", "_", req.get("name", "hud"))[:40] or "hud"
    fps = int(req.get("fps", 60))
    if HUD["proc"]:
        try:
            HUD["proc"].stdin.close(); HUD["proc"].kill()
        except Exception:  # noqa: BLE001
            pass
        HUD["proc"] = None
    OUT.mkdir(exist_ok=True)
    HUD.update(n=0, fmt=fmt, err="")
    if fmt == "png":
        d = OUT / f"{name}_hud_png"
        d.mkdir(parents=True, exist_ok=True)
        HUD.update(dir=d, out=str(d))
        return
    if not shutil.which("ffmpeg"):
        raise RuntimeError("ffmpeg not found on PATH.")
    base = ["ffmpeg", "-hide_banner", "-v", "error", "-y", "-f", "image2pipe", "-framerate", str(fps), "-c:v", "png", "-i", "-"]
    if fmt == "webm":
        out = OUT / f"{name}_hud_alpha.webm"
        cmd = base + ["-vf", "format=yuva420p", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "24", "-auto-alt-ref", "0", "-row-mt", "1", str(out)]
    else:
        out = OUT / f"{name}_hud_alpha.mov"
        cmd = base + ["-vf", "format=yuva444p10le", "-c:v", "prores_ks", "-profile:v", "4444", "-qscale:v", "10",
                      "-pix_fmt", "yuva444p10le", "-alpha_bits", "8", "-vendor", "apl0", str(out)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    threading.Thread(target=lambda: HUD.__setitem__("err", p.stderr.read().decode(errors="replace")), daemon=True).start()
    HUD.update(proc=p, out=str(out))


def hud_frame(data):
    if HUD["fmt"] == "png":
        (HUD["dir"] / f"frame_{HUD['n']:05d}.png").write_bytes(data)
    else:
        p = HUD["proc"]
        if not p:
            raise RuntimeError("No export running.")
        p.stdin.write(data)
    HUD["n"] += 1


def hud_finish():
    p = HUD["proc"]
    if p:
        p.stdin.close()
        code = p.wait()
        HUD["proc"] = None
        time.sleep(0.2)
        if code != 0:
            raise RuntimeError((HUD["err"] or "ffmpeg failed").strip()[-600:])
    return HUD["out"]


def fetch_url(url):
    u = urlparse(url)
    local = u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1")
    if not (u.scheme == "https" or local):
        raise ValueError("Only https:// (or http://localhost) URLs are allowed.")
    req = urllib.request.Request(url, headers={"User-Agent": "pjsk-overlay-local/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read(200 * 1024 * 1024)
    return data


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def _effect(self, name):
        return next((p for p in find_files() if p.name == name), None)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/":
            b = PAGE.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)
        elif path == "/hud":
            f = HERE / "hud.html"
            if not f.is_file():
                self.send_error(404, "hud.html must sit next to overlay_effects.py")
                return
            b = f.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)
        elif path.startswith("/assets/"):
            base = (ROOT / "assets").resolve()
            f = (base / unquote(path[8:])).resolve()
            if base not in f.parents or not f.is_file():
                self.send_error(404)
                return
            b = f.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/png" if f.suffix == ".png" else "application/octet-stream")
            self.send_header("Content-Length", str(len(b)))
            self.send_header("Cache-Control", "max-age=3600")
            self.end_headers()
            self.wfile.write(b)
        elif path == "/api/fetch":
            try:
                b = fetch_url(parse_qs(urlparse(self.path).query).get("url", [""])[0])
            except Exception as e:  # noqa: BLE001
                m = str(e).encode()
                self.send_response(502)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(m)))
                self.end_headers()
                self.wfile.write(m)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)
        elif path == "/api/effects":
            self._json({"effects": list_effects(), "ffmpeg": bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))})
        elif path.startswith("/api/job/"):
            self._json(JOBS.get(path.rsplit("/", 1)[1], {"state": "error", "error": "unknown job", "progress": 0}))
        elif path.startswith("/video/"):
            p = self._effect(unquote(path[7:]))
            if not p:
                self.send_error(404)
                return
            size = p.stat().st_size
            start, end = 0, size - 1
            rng = self.headers.get("Range")
            if rng and rng.startswith("bytes="):
                a, _, b = rng[6:].partition("-")
                start = int(a or 0)
                end = int(b) if b else size - 1
            self.send_response(206 if rng else 200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(end - start + 1))
            if rng:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            with open(p, "rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(1 << 16, left))
                    if not chunk:
                        break
                    try:
                        self.wfile.write(chunk)
                    except (BrokenPipeError, ConnectionResetError):
                        return
                    left -= len(chunk)
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path.startswith("/api/hud/"):
            try:
                n = int(self.headers.get("Content-Length", 0))
                body = self.rfile.read(n) if n else b""
                step = self.path.rsplit("/", 1)[1]
                if step == "start":
                    hud_start(json.loads(body or b"{}"))
                    return self._json({"ok": True})
                if step == "frame":
                    hud_frame(body)
                    return self._json({"ok": True})
                if step == "finish":
                    return self._json({"output": hud_finish()})
                return self._json({"error": "unknown step"}, 404)
            except Exception as e:  # noqa: BLE001
                return self._json({"error": str(e)}, 500)
        if self.path != "/api/convert":
            self.send_error(404)
            return
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            src = self._effect(req.get("name", ""))
            fmt = req.get("format", "prores")
            if not src or fmt not in ("prores", "png", "webm"):
                return self._json({"error": "Unknown effect or format."}, 400)
            if not shutil.which("ffmpeg"):
                return self._json({"error": "ffmpeg not found on PATH."}, 400)
            th = max(0, min(16, int(req.get("threshold", 6))))
            jid = uuid.uuid4().hex[:8]
            JOBS[jid] = {"state": "running", "progress": 0.0}
            threading.Thread(target=run_job, args=(JOBS[jid], src, fmt, th, bool(req.get("audio"))), daemon=True).start()
            self._json({"id": jid})
        except Exception as e:  # noqa: BLE001
            self._json({"error": str(e)}, 400)


def main():
    global ROOT, OUT
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=str(ROOT), help="pjsekai-overlay-APPEND folder (default: this script's folder)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args()
    ROOT = Path(a.root).resolve()
    OUT = ROOT / "output"
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), H)
    url = f"http://127.0.0.1:{a.port}/"
    print(f"Serving {url}  (effects: {len(find_files())} files, output: {OUT})  Ctrl+C to stop")
    if not a.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
