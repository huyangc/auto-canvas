"""Matched visual plates. Actual SVGs with identical physical scaling in each row."""
from __future__ import annotations

import base64
import os
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile

from .evidence import packed, check, digest


def image(root, key, tag, expected=None):
    with ZipFile(root / "pools" / (key+".zip")) as z:
        svg = z.read(tag + "/view.svg")
        check(expected is None or expected == digest(svg), "different render")
        return svg


def viewport(svg):
    m = re.search(rb'viewBox="([^"]+)"', svg)
    check(m, "no SVG viewport")
    x, y, w, h = map(float, m.group(1).split())
    check(0 < w < 1e6 and 0 < h < 1e6, "invalid SVG viewport")
    return x, y, w, h


def plate(output, panels, width=715, height=440, max_scale=2.6):
    n = len(panels[0])
    gap = 14
    strip = 36
    frame = dict(width=n*(width+gap)+gap, height=len(panels)*(height+strip+gap)+gap,
                 boxes=[], filename=str(output.resolve()))
    for r, pictures in enumerate(panels):
        check(len(pictures) == n, "different panel sizes")
        top = gap + r*(height+strip+gap)
        dims = [viewport(svg)[2:] for _, svg in pictures]
        scale = min(width/max(w for w, _ in dims), height/max(h for _, h in dims), max_scale)
        for j, ((title, data), (w, h)) in enumerate(zip(pictures, dims)):
            left = gap + j*(width+gap)
            frame["boxes"].append(dict(x=left, y=top, w=width, h=strip, text=title))
            w, h = round(w*scale), round(h*scale)
            frame["boxes"].append(dict(x=left+(width-w)//2, y=top+strip+(height-h)//2,
                                       w=w, h=h, svg=base64.b64encode(data).decode("ascii")))
    output.parent.mkdir(exist_ok=True, parents=True)
    return frame


def render(plates):
    executable = os.getenv("JUDGE_NODE", "node")
    with subprocess.Popen([executable, str(Path(__file__).with_suffix(".cjs"))],
                          stdin=subprocess.PIPE) as child:
        try:
            for page in plates:
                child.stdin.write(packed(page)+b"\n")
        finally:
            child.stdin.close()
        check(child.wait(timeout=120) == 0, "chromium plate rendering failed")
