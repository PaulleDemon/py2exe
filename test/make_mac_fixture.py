"""Fake python-build-standalone aarch64-apple-darwin install_only tarball."""
import io, os, struct, sys, tarfile
def add(t, name, data=b"", mode=0o644, type=tarfile.REGTYPE, link=""):
    ti = tarfile.TarInfo(name); ti.mode = mode; ti.type = type; ti.linkname = link
    if type == tarfile.REGTYPE: ti.size = len(data); t.addfile(ti, io.BytesIO(data))
    else: t.addfile(ti)
macho = struct.pack("<IIII", 0xfeedfacf, 0x0100000c, 0, 2) + os.urandom(200000)
for fmt, out in ((tarfile.PAX_FORMAT, "fixtures/mac-pax.tar.gz"), (tarfile.GNU_FORMAT, "fixtures/mac-gnu.tar.gz")):
    with tarfile.open(out, "w:gz", format=fmt) as t:
        add(t, "python", type=tarfile.DIRTYPE, mode=0o755)
        add(t, "python/bin/python3.12", macho, 0o755)
        add(t, "python/bin/python3", type=tarfile.SYMTYPE, link="python3.12")
        add(t, "python/bin/python", type=tarfile.SYMTYPE, link="python3")
        add(t, "python/lib/libpython3.12.dylib", macho[:50000], 0o755)
        add(t, "python/lib/python3.12/os.py", open(os.__file__, "rb").read())
        add(t, "python/lib/python3.12/site-packages", type=tarfile.DIRTYPE, mode=0o755)
        add(t, "python/lib/python3.12/test/test_x.py", b"skip me")
        add(t, "python/include/python3.12/Python.h", b"skip me")
        add(t, "python/lib/tcl8.6/init.tcl", b"# tcl" * 1000)
        add(t, "python/lib/python3.12/" + "deep/" * 30 + "long_name_module.py", b"x = 1\n" * 100)
        add(t, "python/lib/python3.12/hard.py", type=tarfile.LNKTYPE, link="python/lib/python3.12/os.py")
print("ok")
