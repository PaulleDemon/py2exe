"""Build a pyx2exe runtime zip: the official Windows embeddable Python + Tkinter.

The embeddable package from python.org has no Tkinter, so this script copies
_tkinter, Tcl/Tk and the tkinter package from a normal Windows install of the
SAME Python version (the one running this script).

Run on Windows x64 (or let .github/workflows/runtimes.yml do it):

    py -3.12 tools\\build_runtime.py --out web\\runtimes
    py -3.13 tools\\build_runtime.py --out web\\runtimes --default

It writes  python-<ver>-win_amd64.zip  and updates  manifest.json  in --out.
"""
import argparse
import io
import json
import os
import platform
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="web/runtimes")
    ap.add_argument("--default", action="store_true", help="mark this version as the default in manifest.json")
    ap.add_argument("--no-tk", action="store_true", help="skip Tkinter (smaller runtime)")
    a = ap.parse_args()

    if sys.platform != "win32" or platform.machine().lower() not in ("amd64", "x86_64"):
        sys.exit("Run this with a 64-bit Windows Python (it copies Tkinter files from the install).")

    ver = platform.python_version()
    tag = f"{sys.version_info.major}{sys.version_info.minor}"
    url = f"https://www.python.org/ftp/python/{ver}/python-{ver}-embed-amd64.zip"
    print("downloading", url)
    with urllib.request.urlopen(url) as r:
        embed = zipfile.ZipFile(io.BytesIO(r.read()))

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    name = f"python-{ver}-win_amd64.zip"
    base = Path(sys.base_prefix)
    added = 0

    with zipfile.ZipFile(out / name, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for info in embed.infolist():
            if info.is_dir():
                continue
            data = embed.read(info)
            # python3XX.zip is already compressed: store it to keep builds fast
            meth = zipfile.ZIP_STORED if info.filename.endswith(".zip") else zipfile.ZIP_DEFLATED
            z.writestr(info.filename, data, compress_type=meth)

        if not a.no_tk:
            dlls = base / "DLLs"
            for pat in ("_tkinter.pyd", "tcl*.dll", "tk*.dll", "zlib*.dll"):
                for f in dlls.glob(pat):
                    z.write(f, f.name); added += 1
            for src, dst in ((base / "tcl", "tcl"), (base / "Lib" / "tkinter", "Lib/tkinter")):
                if not src.exists():
                    sys.exit(f"missing {src} - was Python installed with Tcl/Tk?")
                for root, dirs, files in os.walk(src):
                    dirs[:] = [d for d in dirs if d not in ("__pycache__", "test", "tests", "demos", "tix8.4.3")]
                    for fn in files:
                        p = Path(root) / fn
                        rel = dst + "/" + p.relative_to(src).as_posix()
                        z.write(p, rel); added += 1
    print(f"wrote {out / name} ({(out / name).stat().st_size / 1e6:.1f} MB, +{added} Tk files)")

    man_path = out / "manifest.json"
    man = json.loads(man_path.read_text()) if man_path.exists() else {"runtimes": []}
    is_win = lambda r: r.get("os", "windows") == "windows"
    man["runtimes"] = [r for r in man["runtimes"]
                       if not (is_win(r) and r["version"].rsplit(".", 1)[0] == ver.rsplit(".", 1)[0])]
    if a.default:
        for r in man["runtimes"]:
            if is_win(r):
                r.pop("default", None)
    entry = {"version": ver, "os": "windows", "arch": "x64", "tag": f"cp{tag}", "file": name, "tk": not a.no_tk}
    if a.default:
        entry["default"] = True
    man["runtimes"].append(entry)
    man["runtimes"].sort(key=lambda r: [int(x) for x in r["version"].split(".")], reverse=True)
    if not any(r.get("default") for r in man["runtimes"] if is_win(r)):
        entry["default"] = True
    man_path.write_text(json.dumps(man, indent=2) + "\n")
    print("updated", man_path)


if __name__ == "__main__":
    main()
