"""Generate only the missing T281 arm, with no edits to either engine."""
from __future__ import annotations

from argparse import ArgumentParser
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import shutil
import os
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from time import monotonic
from zipfile import ZipFile, ZIP_DEFLATED

from .ballot import panel
from .collect import FILES, free_ram
from .evidence import ENGINE, check, digest, from_bytes, packed
from .field import HERE, identities
from .paired_example import actual
from .protocol import BASE

EARLIER = "1a47f2b2387d81eb00e2aee8271176ba9d776f34"
SUBDIR = "engines/netlist2schematic"
REGISTRY = HERE/"locks"/"test32.json"


def cohort(root):
    home = root/"transfer"
    transfer = identities(root)
    reviewed = {x["id"] for x in panel(home, "field", "AB")[0]}
    remaining = [dict(v,id=k) for k,v in transfer.items() if k not in reviewed]
    remaining.sort(key=lambda t:digest(b"study32-versions/"+t["family"].encode()))
    cases = {t["id"]:{k:t[k] for k in ("family","source","cell","seed","iterations")}
             for t in remaining[:120]}
    return dict(a=EARLIER, b=BASE, count=len(cases), cases=cases,
                first_read=len(reviewed), reserve=len(remaining)-len(cases),
                plan=digest((HERE/"CROSSOVER.md").read_bytes().replace(b"\r\n",b"\n")),
                code=digest(Path(__file__).read_bytes().replace(b"\r\n",b"\n")))


def snapshot(tmp):
    # Do not check out another working copy or add a second repository.
    git = shutil.which("git")
    check(git is not None, "git executable required")
    tar = tmp/"source.tar"
    root = ENGINE.parents[1]
    resources = [SUBDIR+"/"+n for n in ("analog-canvas-main","symbol-geometry.json")]
    subprocess.run([git,"diff","--exit-code",EARLIER,BASE,"--",*resources],check=True,cwd=root)
    subprocess.run([git,"archive","--format=tar","--output",str(tar),EARLIER+":"+SUBDIR,
                    "run_flow.py","netlist2schematic","symbol-geometry.json","analog-canvas-main"],
                   check=True,cwd=root)
    with tarfile.open(tar) as archive:
        check(all(m.isdir() or m.isfile() for m in archive),"unexpected archive entry")
        archive.extractall(tmp,filter="data")
    tar.unlink()


def one(root, engine, k, meta):
    target = root/"crossover"/(k+".zip")
    if target.exists():
        with ZipFile(target) as z:
            check(z.testzip() is None and json.loads(z.read("state.json"))["expected"]==meta,
                  "partial data")
        return
    source = identities_for_root(root)[k]["text"].encode()
    check(meta["source"]==digest(source), "different source")
    check(free_ram()>2.25 and shutil.disk_usage(root).free>2**30, "resource reserve")
    status = dict(id=k,expected=meta,version=EARLIER)
    with TemporaryDirectory(dir=target.parent,prefix="scratch-") as t:
        home=Path(t)
        dest=home/"result"
        net=home/"input.cir"
        net.write_bytes(source)
        cmd=[sys.executable,"-B",str(engine/"run_flow.py"),str(net),"--out-dir",str(dest),
             "--iterations",str(meta["iterations"]),"--seed",str(meta["seed"])]
        if meta["cell"]:
            cmd.extend(["--cell",meta["cell"]])
        env={k:v for k,v in os.environ.items() if not k.startswith(
            ("N2S_", "JUDGE_", "PYTHONPATH"))}
        contents = []
        tick=monotonic()
        try:
            result = subprocess.run(cmd, cwd=engine, env=env, capture_output=True, timeout=180)
            status.update(wall=round(monotonic()-tick,4),returncode=result.returncode)
            check(result.returncode==0, "generation_failed")
            pl,=dest.glob("*-placement.json")
            svg,=dest.glob("*-formal.svg")
            side,=dest.rglob("*-formal.json")
            files=[f.read_bytes() for f in (pl,svg,side)]
            layout=json.loads(files[0])
            check(all(meta[key]==layout[key] for key in ("iterations","seed")), "different seed")
            check(meta["cell"]==layout["source_cell"], "different cell")
            check(layout["source_sha256"]==digest(source), "different file")
            A=from_bytes(source,files,home)
            status.update(pass_audit=True)
            if not (root/"transfer/pools"/(k+".zip")).exists():
                status.update(status="current_unavailable")
            else:
                newer,incumbent,_=actual(root/"transfer",k)
                check(newer==source,"different input")
                B=from_bytes(newer,incumbent,home)
                check(A.circuit.identity==B.circuit.identity, "different graph")
                for attr in ("dependencies","style"):
                    check(A.proof[attr]==B.proof[attr], "different "+attr)
                other=json.loads(incumbent[0])
                check(other["time_budget"]["limit_seconds"]==layout["time_budget"]["limit_seconds"],
                      "outer budget mismatch")
                check(json.loads(incumbent[2])["policy"]==json.loads(files[2])["policy"],
                      "renderer mismatch")
                stages=[v["routing_stage"] for v in (layout,other)]
                status.update(status="bus" if any("bus" in s for s in stages) else "paired",
                              stages=stages,images=[digest(files[1]),digest(incumbent[1])])
            contents=files
        except subprocess.TimeoutExpired:
            status.update(status="timeout")
        except Exception as exc:
            status.update(status="not_paired",error=type(exc).__name__+" "+str(exc)[:260])
            if 'result' in locals():
                status.update(detail=(result.stderr+result.stdout)[-500:].decode("utf8","replace"))
        with ZipFile(home/"r.zip","x",compression=ZIP_DEFLATED,compresslevel=6) as dest:
            dest.writestr("state.json",packed(status))
            for f,data in zip(FILES,contents):
                dest.writestr(f,data)
        (home/"r.zip").rename(target)


def identities_for_root(root):
    from .transfer import inputs
    return inputs(root/"transfer")


def generate(root):
    config=cohort(root)
    check(REGISTRY.read_bytes().strip()==packed(config),"not pre-registered")
    folder=root/"crossover"
    folder.mkdir(exist_ok=True)
    check(free_ram()>3.25,"memory reserve")
    # Prime immutable imports on the main thread.
    from .evidence import observer
    observer()
    with TemporaryDirectory(dir=folder,prefix="engine-") as tmp:
        engine = Path(tmp)
        snapshot(engine)
        with ThreadPoolExecutor(max_workers=2) as pool:
            def run(k):
                one(root,engine,k,config["cases"][k])
            for i,_ in enumerate(pool.map(run,config["cases"]),1):
                if i%10==0:
                    print(i,round(free_ram(),1),"GiB available",flush=True)


if __name__=="__main__":
    p=ArgumentParser()
    p.add_argument("root",type=Path)
    p.add_argument("--seal",action="store_true")
    args=p.parse_args()
    base=args.root.resolve()
    if args.seal:
        data=packed(cohort(base))+b"\n"
        with REGISTRY.open("xb") as f:
            f.write(data)
    else:
        generate(base)
