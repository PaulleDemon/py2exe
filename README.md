# pyx2exe: Python to EXE & Mac app, in your browser
![](python-to-exe.png)

Convert a Python script into a **Windows `.exe`** or a **macOS `.app`** right in your browser.
No PyInstaller, no Python install, no upload: your code is packed on your own computer.

**Try it:** https://py2exe.pyuibuilder.com

- **Private:** your files never leave your device
- **pip packages:** downloaded straight from PyPI
- **Tkinter & CustomTkinter:** work out of the box
- **Cross-platform builds:** make a Windows .exe on a Mac, or a Mac app on Windows
- **App icons & version info:** for both platforms

## How to use

1. Open https://py2exe.pyuibuilder.com
2. Drop in your `.py` file or your whole project folder.
3. Choose **Build for** (Windows or macOS), the script to run and the app name. Add an icon if you like.
4. Check the **Packages** list. It's filled in from your imports; edit it if needed.
5. Click **Convert** and download your app.

**Opening the app for the first time**

- **Windows:** if you see "Windows protected your PC", click **More info → Run anyway**.
  The first launch takes a few seconds while the app unpacks itself.
- **macOS:** unzip, drag the app to Applications and open it. macOS blocks it the first time
  because it isn't signed: go to **System Settings → Privacy & Security** and click **Open Anyway**.

## Supported platforms

| Output | Runs on |
|---|---|
| Windows `.exe` | Windows 10/11, 64-bit (x64) |
| macOS `.app` | macOS 12+ on Apple Silicon (M1 and later) |

The converter page itself works in any modern browser on any OS.

## Limitations

- Packages need a ready-made wheel for the target platform on PyPI. Packages that only publish
  source code can't be built in the browser; build the wheel yourself (`pip wheel <package>`)
  and add it with **Add .whl files**.

- Apps aren't code-signed, so Windows SmartScreen and macOS Gatekeeper warn on first launch.
- No Linux or Intel Mac output yet.

## Other tools

- **[Python script to GUI](https://pyuibuilder.com/script-to-gui):** turn a plain script into a desktop app
- **[PyUIBuilder](https://pyuibuilder.com):** drag-and-drop GUI builder for Tkinter, CustomTkinter and PySide

---

## How it works

Nothing is compiled. The browser downloads ready-made pieces and packs them together:
a small launcher, a standalone Python build, wheels from PyPI and your files.

### Windows

```
app.exe = launcher stub (12 KB, C) + payload + 32-byte trailer
payload = python-build-standalone Python + Tkinter   (web/runtimes/, hosted with the site)
        + wheels from PyPI                           (pypi.org / files.pythonhosted.org)
        + your files                                 (never uploaded)
```

On first run the launcher unpacks to `%LOCALAPPDATA%\pyx2exe\<build-id>\` and runs
`python.exe` (console) or `pythonw.exe` (GUI) on your script. Later runs start straight away.
Arguments, exit codes, Ctrl+C and `__file__` work as usual, and `PYX2EXE_EXECUTABLE`
holds the path of the .exe itself.

### macOS (Apple Silicon)

The Mac build is a zipped `MyApp.app`:

```
MyApp.app/Contents/Info.plist
MyApp.app/Contents/MacOS/MyApp          bash launcher → bundled Python
MyApp.app/Contents/Resources/python/    python-build-standalone runtime + site-packages
MyApp.app/Contents/Resources/app/       your files
```

- **GUI mode** starts in the app folder, so relative paths like `"logo.png"` work.
- **Console mode** reopens itself in Terminal when double-clicked.
- Packages use `macosx_*_arm64` or `universal2` wheels that support macOS 12
  (`MAC_MIN` in `builder.js`).

---

## Self-hosting

The site is plain static files, with no backend. Any static host works (Cloudflare Pages, Netlify, GitHub Pages…).

### 1. Download the Python runtimes

From [python-build-standalone releases](https://github.com/astral-sh/python-build-standalone/releases),
download these files from the same release and put them in `web/runtimes/`:

| Platform | File |
|---|---|
| Windows x64 | `cpython-3.X.Y+DATE-x86_64-pc-windows-msvc-install_only_stripped.tar.gz` |
| macOS Apple Silicon | `cpython-3.X.Y+DATE-aarch64-apple-darwin-install_only_stripped.tar.gz` |

Use the `install_only_stripped` (or `install_only`) **`.tar.gz`** builds.
Browsers can't unpack the `.tar.zst` builds, and the `freethreaded` / `debug` builds aren't supported.

### 2. List them in `web/runtimes/manifest.json`

`version` must match the Python version in the file name.

```json
{
  "runtimes": [
    {
      "version": "3.12.16", "os": "windows", "arch": "x64",
      "file": "cpython-3.12.16+20261124-x86_64-pc-windows-msvc-install_only_stripped.tar.gz",
      "default": true
    },
    {
      "version": "3.12.16", "os": "macos", "arch": "arm64",
      "file": "cpython-3.12.16+20261124-aarch64-apple-darwin-install_only_stripped.tar.gz",
      "default": true
    }
  ]
}
```

To offer more Python versions, add more entries. `default` picks the preselected one per platform.

### 3. Deploy the `web/` folder

Upload the contents of `web/`. To test locally:

```sh
cd web
python -m http.server
# open http://localhost:8000
```

(Opening `index.html` directly from disk won't work, because the page uses ES modules.)

**Cloudflare Pages:** files over 25 MB are rejected. If a runtime is bigger, host the runtimes in
Cloudflare R2 (or any CDN) instead: allow `GET` from your site's domain in the bucket's CORS
settings, then set `RUNTIME_BASE` in `index.html` to the bucket URL.

## Project layout

| Path | What |
|---|---|
| `web/` | The site: `index.html`, `builder.js`, `stdlib-names.js` |
| `web/stub/` | Prebuilt Windows launchers (console + windowed) |
| `web/runtimes/` | Python runtimes + `manifest.json` (you add these) |
| `stub/` | Launcher C source; rebuild with `./build.sh` (needs clang, lld-link, llvm-dlltool) |
| `test/` | Node and headless-Chrome tests |
| `examples/hello/` | A small CustomTkinter app for testing |

## Running the tests

```sh
cd test
gcc -O2 -o extract_linux extract_linux.c ../stub/inflate.c
python3 make_fixtures.py && node run_test.mjs           # Windows build + resolver
python3 make_mac_fixture.py && node run_mac_test.mjs    # macOS build
```
