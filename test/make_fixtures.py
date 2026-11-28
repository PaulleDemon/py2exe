"""Fake Windows runtime zip built from real files (to stress the decoder)."""
import zipfile, os, random, sys
out = "fixtures/runtime.zip"
lib = os.path.dirname(os.__file__)
with zipfile.ZipFile(out, "w") as z:
    z.writestr("python.exe", b"MZ fake python")
    z.writestr("pythonw.exe", b"MZ fake pythonw")
    z.writestr("python312._pth", "python312.zip\r\n.\r\n\r\n# Uncomment to run site.main() automatically\r\n#import site\r\n")
    # nested zip like the real stdlib zip, stored
    z.write(sys.executable, "python312.dll", compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    n = 0
    for root, dirs, files in os.walk(os.path.join(lib, "asyncio")):
        pass
    for root, dirs, files in os.walk(lib):
        for f in files:
            p = os.path.join(root, f)
            if n >= 1500: break
            if "site-packages" in root or "__pycache__" in root or "test" in root: continue
            rel = "Lib/" + os.path.relpath(p, lib).replace(os.sep, "/")
            lvl = random.choice([1, 6, 9])
            meth = random.choice([zipfile.ZIP_DEFLATED, zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED])
            z.write(p, rel, compress_type=meth, compresslevel=lvl); n += 1
    z.writestr("empty.txt", b"")
    z.writestr("rand.bin", os.urandom(300000), compress_type=zipfile.ZIP_DEFLATED)
    z.writestr("zeros.bin", b"\0" * 5_000_000, compress_type=zipfile.ZIP_DEFLATED)
print("runtime files:", n + 7)
