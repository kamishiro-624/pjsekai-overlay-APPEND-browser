#!/usr/bin/env python3
"""Copy dev/mmwfx.js into hud.html between the MMWFX BEGIN/END markers (creates them before `const FXC=` on first run)."""
import re, sys
from pathlib import Path
root = Path(__file__).resolve().parent.parent
hud = root / "hud.html"
src = (root / "dev" / "mmwfx.js").read_text(encoding="utf-8").rstrip() + "\n"
txt = hud.read_text(encoding="utf-8")
B, E = "/* ==== MMWFX BEGIN (generated from dev/mmwfx.js by dev/inject.py - edit that file, not this block) ==== */\n", "/* ==== MMWFX END ==== */\n"
block = B + src + E
pat = re.compile(re.escape(B.split("(")[0]) + r".*?" + re.escape(E), re.S)
if pat.search(txt):
    txt = pat.sub(lambda m: block, txt, count=1)
else:
    i = txt.index("const FXC=")
    txt = txt[:i] + block + txt[i:]
hud.write_text(txt, encoding="utf-8")
print("injected", len(src), "bytes")

# --- glue block (dev/glue.js) ---
txt = hud.read_text(encoding="utf-8")
GB, GE = "/* ==== MMWFX GLUE BEGIN (source: dev/glue.js) ==== */\n", "/* ==== MMWFX GLUE END ==== */\n"
glue = (root / "dev" / "glue.js").read_text(encoding="utf-8").rstrip() + "\n"
a, b = txt.index(GB), txt.index(GE) + len(GE)
hud.write_text(txt[:a] + GB + glue + GE + txt[b:], encoding="utf-8")
print("glue injected")
