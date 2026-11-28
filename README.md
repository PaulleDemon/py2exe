# Py2exe: Python to EXE / Mac app converter in the browser

A static web page that turns a Python project into a Windows x64 `.exe` or a
macOS Apple Silicon `.app` with no server-side work. Everything runs in the
visitor's browser.

```
app.exe = launcher stub (12 KB, C) + payload + 32-byte trailer
payload = official embeddable Python + Tkinter   (runtimes/*.zip, hosted by you)
        + wheels from PyPI                       (fetched from pypi.org / files.pythonhosted.org)
        + the user's files                       (never uploaded)
```

On first run the stub unpacks to `%LOCALAPPDATA%\pyx2exe\<build-id>\` and runs
`python.exe` / `pythonw.exe` on the entry script. Later runs start straight away.
Arguments, exit codes, Ctrl+C and `__file__` work as usual.
`PYX2EXE_EXECUTABLE` holds the path of the .exe itself.

## macOS (Apple Silicon)

The Mac build is a zipped `MyApp.app`:

```
MyApp.app/Contents/Info.plist
MyApp.app/Contents/MacOS/MyApp          bash launcher → bundled python
MyApp.app/Contents/Resources/python/    python-build-standalone runtime + site-packages
MyApp.app/Contents/Resources/app/       the user's files
```

- **Runtime file:** from [python-build-standalone releases](https://github.com/astral-sh/python-build-standalone/releases),
  use `cpython-3.X.Y+DATE-aarch64-apple-darwin-install_only_stripped.tar.gz`
  (or `install_only`). Browsers can't unpack the `full` `.tar.zst` builds.
  Headers, man pages and the test suite are dropped while packing.
- **Packages:** `macosx_*_arm64` or `universal2` wheels up to macOS 12
  (`MAC_MIN` in `builder.js`), so apps run on macOS 12+.
- **GUI mode** starts in the app folder, so relative paths like `"logo.png"` work.
  **Console mode** reopens itself in Terminal when it's double-clicked.
- **Not signed:** on first open, users go to System Settings → Privacy & Security
  → Open Anyway.

Add the runtime to `web/runtimes/manifest.json` with `"os": "macos"`:

```json
{ "version": "3.12.8", "os": "macos", "arch": "arm64",
  "file": "cpython-3.12.8+20250106-aarch64-apple-darwin-install_only_stripped.tar.gz", "default": true }
```

## Icons & version info

Users upload one image (PNG/JPG/WebP/SVG, or a ready .ico). The page renders it with a canvas:

- **Windows:** a multi-size .ico (16–256 px) plus a version-info block (name, version) and an
  `asInvoker` manifest are written into a new `.rsrc` section of the launcher (`addWindowsResources`).
  Version info and the manifest are added even without an icon: it makes the .exe look like a normal
  app to antivirus tools, and the manifest stops names like "setup" or "installer" from triggering UAC.
  A small `sitecustomize.py` also gives Tkinter/CustomTkinter windows the same icon, unless the
  app calls `iconbitmap()` itself.
- **macOS:** an `AppIcon.icns` (16–1024 px) plus `CFBundleIconFile` in `Info.plist`.

## Layout

| Path | What |
|---|---|
| `web/` | **Deploy this folder.** `index.html`, `builder.js`, `stdlib-names.js` |
| `web/stub/launcher-*.exe` | Prebuilt stubs (console + windowed) |
| `web/runtimes/` | Runtime zips + `manifest.json` (you build these, see below) |
| `stub/` | Launcher C source, `build.sh` (clang + lld, no Windows SDK needed) |
| `tools/build_runtime.py` | Makes a runtime zip on Windows |
| `.github/workflows/runtimes.yml` | Builds runtimes 3.11 / 3.12 / 3.13 on a Windows runner |
| `test/` | Node + headless-Chrome tests, Linux build of the extractor |

## Deploy

1. **Get runtimes.** Easiest: download `cpython-3.X.Y+DATE-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`
   from python-build-standalone (it includes Tkinter), put it in `web/runtimes/` and add it to
   `manifest.json` with `"os": "windows"`. Alternatively run the GitHub Action (Actions → *Build pyx2exe runtimes* → Run),
   download the `runtimes` artifact and put its files in `web/runtimes/`.
   Or on a Windows PC: `py -3.12 tools\build_runtime.py --out web\runtimes --default`.
   Each runtime is about 12–15 MB.
2. **Upload `web/`** to any static host (e.g. `pyuibuilder.com/python-to-exe/`).
   Serve over HTTPS; `builder.js` is an ES module, so `file://` won't work.
   Local test: `cd web && python -m http.server`.
3. Keep `runtimes/` on the same origin as the page, or send
   `Access-Control-Allow-Origin` from wherever they live.

## Rebuild the stub

```sh
cd stub && ./build.sh        # needs clang, lld-link, llvm-dlltool
```

## Tests

```sh
cd test
gcc -O2 -o extract_linux extract_linux.c ../stub/inflate.c
python3 make_fixtures.py && node run_test.mjs     # unit + resolver + full build
python3 make_mac_fixture.py && node run_mac_test.mjs   # macOS .app build
./extract_linux out/app.exe out/x                 # decode with the stub's C inflater
```

`browser_test.mjs` drives `index.html` in headless Chrome over CDP.

## Limits (v1)

- Windows x64 and macOS Apple Silicon only. Packages need a matching or pure-Python
  wheel; users can upload their own `.whl` for anything else.
- Greedy dependency resolver without backtracking. Conflicts show as warnings in the log.
- Unsigned launcher: SmartScreen warns on first run, and some antivirus tools
  flag unknown onefile launchers. Sign `web/stub/*.exe` with your certificate
  to build reputation.
