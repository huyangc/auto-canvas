"""Optional pixel-only contact sheet for a visual reader, without the experiment key.

No solver, original file names, previous answers or ratings are needed.
Consume a single masked reader file as data; never execute its JS.
"""
from __future__ import annotations

import base64
import gzip
from io import BytesIO
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from .evidence import check
from .plates import plate, render
from .release import parse

MARK = b"const {assets,form,formHash,reader}="


def masked(path):
    doc = path.read_bytes()
    check(doc.count(MARK)==1, "expected one exported blind form")
    payload = parse(doc.split(MARK)[1].split(b"\n",1)[0].strip())
    who = payload["reader"]
    check(who in ("A","B") and re.fullmatch("[0-9a-f]{64}",payload["formHash"]),
          "missing ballot identity")
    questions = [t[0] for t in payload["form"]]
    check(questions and questions==[who+str(i+1).zfill(3) for i in range(len(questions))],
          "unexpected question sequence")
    return payload


def svg(assets,key):
    compressed = base64.b64decode(assets[key][2],validate=True)
    with gzip.GzipFile(fileobj=BytesIO(compressed),mode="rb") as f:
        data = f.read(4*1024*1024+1)
    check(len(data)<=4*1024*1024,"invalid graphic size")
    return data


def sheet(path, start, rows, output=None):
    """Return up to three pairs. The judge sees only PNG pixels and question numbers."""
    check(type(rows) is int and 1<=rows<=3, "use 1 to 3 rows")
    info = masked(path)
    n = len(info["form"])
    check(type(start) is int and 1<=start<=n, "question index out of bounds")
    chunk = info["form"][start-1:start-1+rows]
    panels = [[(number+"  /  "+side,svg(info["assets"],v))
                for side,v in (("L",a),("R",b))] for number,a,b in chunk]
    if output is not None:
        output = Path(output)
        check(output.suffix.lower()==".png" and not output.exists(), "supply a new PNG path")
    with TemporaryDirectory(prefix="blind-read-") as folder:
        target=Path(folder)/"page.png"
        render([plate(target,panels,width=900 if rows==1 else 722,
                      height=702 if rows==1 else 435)])
        raw=target.read_bytes()
    check(raw.startswith(b"\x89PNG\r\n\x1a\n"),"render failed")
    result = dict(reader=info["reader"], formHash=info["formHash"],
                  total=n, numbers=[r[0] for r in chunk])
    if output is None:
        result["png"]=base64.b64encode(raw).decode("ascii")
    else:
        with output.open("xb") as f:
            f.write(raw)
        result["png_file"]=str(output)
    return result
