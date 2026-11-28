import fs from "node:fs";
import assert from "node:assert/strict";
import * as B from "../web/builder.js";

// tags
const tags = B.supportedTags("3.12", "macos-arm64");
assert(B.wheelScore("numpy-2.3.0-cp312-cp312-macosx_11_0_arm64.whl", tags) >= 0);
assert(B.wheelScore("numpy-2.3.0-cp312-cp312-macosx_14_0_arm64.whl", tags) < 0); // needs newer than macOS 12
assert(B.wheelScore("pillow-11-cp312-cp312-macosx_10_13_universal2.whl", tags) >= 0);
assert(B.wheelScore("x-1-cp312-cp312-macosx_10_13_x86_64.whl", tags) < 0);
assert(B.wheelScore("x-1-cp312-cp312-win_amd64.whl", tags) < 0);
assert(B.wheelScore("pyobjc_core-11-cp312-cp312-macosx_10_9_universal2.whl", tags) >= 0);
const env = B.macEnv("3.12.8");
assert(B.evalMarker('platform_system == "Darwin"', env) && !B.evalMarker('sys_platform == "win32"', env));
assert.equal(B.crc32(new TextEncoder().encode("123456789")), 0xcbf43926);

// resolver picks mac wheel + darwin-only deps
const f = (fn) => ({ filename: fn, url: "u/" + fn, packagetype: "bdist_wheel", yanked: false });
const PYPI = {
  darkdetect: { info: { name: "darkdetect", version: "0.8.0", requires_dist: ['pyobjc-framework-cocoa; platform_system == "Darwin"'] },
    releases: { "0.8.0": [f("darkdetect-0.8.0-py3-none-any.whl")] } },
  "pyobjc-framework-cocoa": { info: { name: "pyobjc-framework-Cocoa", version: "11.0", requires_dist: [] },
    releases: { "11.0": [f("pyobjc_framework_Cocoa-11.0-cp312-cp312-macosx_10_9_universal2.whl"), f("pyobjc_framework_Cocoa-11.0-cp312-cp312-macosx_14_0_arm64.whl")] } },
};
const fetchJSON = async (u) => { const k = decodeURIComponent(/pypi\/([^/]+)\/json/.exec(u)[1]); if (!PYPI[k]) throw 0; return PYPI[k]; };
const r = await B.resolve(B.parseRequirements("darkdetect"), { pyFull: "3.12.8", target: "macos-arm64", fetchJSON });
assert.deepEqual(r.map((x) => x.file.filename), ["darkdetect-0.8.0-py3-none-any.whl", "pyobjc_framework_Cocoa-11.0-cp312-cp312-macosx_10_9_universal2.whl"]);
const rw = await B.resolve(B.parseRequirements("darkdetect"), { pyFull: "3.12.8", target: "windows-x64", fetchJSON });
assert.equal(rw.length, 1);
console.log("mac unit ok");

const wheel = new Uint8Array(fs.readFileSync("/usr/share/python-wheels/pip-24.0-py3-none-any.whl"));
for (const fx of ["mac-pax", "mac-gnu"]) {
  for (const windowed of [true, false]) {
    const zip = await B.buildMacApp({
      runtime: new Uint8Array(fs.readFileSync(`fixtures/${fx}.tar.gz`)),
      appName: "Hello App", entry: "main.py", windowed,
      appFiles: [{ path: "main.py", data: new TextEncoder().encode("import sys, os\nprint('hi', sys.argv[1:], os.getcwd())\n") },
                 { path: "it's data/logo.txt", data: new TextEncoder().encode("logo") }],
      wheels: [{ filename: "pip-24.0-py3-none-any.whl", data: wheel }], log: (m) => console.log("  " + m),
    });
    fs.writeFileSync(`out/${fx}-${windowed ? "gui" : "con"}.zip`, zip);
  }
}
await assert.rejects(B.readTar(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd])), /zst/);
console.log("built");
