import fs from "node:fs";
import assert from "node:assert/strict";
import * as B from "../web/builder.js";

// ---- unit: versions / specifiers / markers ----
const V = B.parseVersion;
const sat = (v, s) => B.satisfies(V(v), B.parseSpecifiers(s));
assert(sat("2.31.0", ">=2.0,<3"));
assert(!sat("3.0.0", ">=2.0,<3"));
assert(!sat("3.0.0rc1", "<3"));
assert(sat("1.4.2", "~=1.4"));
assert(!sat("2.0", "~=1.4"));
assert(sat("1.4.9", "~=1.4.2") && !sat("1.5.0", "~=1.4.2"));
assert(sat("1.2.7", "==1.2.*") && !sat("1.3", "==1.2.*"));
assert(sat("1.0", "==1.0.0"));
assert(sat("1.0.post1", ">1.0") === false);
assert(B.cmpVersion(V("1.0.dev1"), V("1.0a1")) < 0);
assert(B.cmpVersion(V("1.0a1"), V("1.0")) < 0);
assert(B.cmpVersion(V("1.0"), V("1.0.post1")) < 0);
const env = B.windowsEnv("3.12.8");
assert(B.evalMarker('python_version >= "3.8"', env));
assert(!B.evalMarker('python_version < "3.10"', env));
assert(B.evalMarker('sys_platform == "win32" and (platform_machine == "AMD64" or os_name == "posix")', env));
assert(!B.evalMarker('extra == "socks"', env));
assert(B.evalMarker('extra == "socks"', { ...env, extra: "socks" }));
assert(B.evalMarker('"3.7" <= python_version', env));
assert(!B.evalMarker('platform_system == "Darwin"', env));
assert(B.evalMarker('implementation_name == "cpython" and python_full_version >= "3.12.1"', env));
const r = B.parseRequirement('requests[socks, security] >=2.0 ; python_version >= "3.7"');
assert.equal(r.key, "requests"); assert.deepEqual(r.extras, ["socks", "security"]);
const tags = B.supportedTags("3.12");
assert(B.wheelScore("numpy-2.1.0-cp312-cp312-win_amd64.whl", tags) >= 0);
assert(B.wheelScore("numpy-2.1.0-cp312-cp312-manylinux_2_17_x86_64.whl", tags) < 0);
assert(B.wheelScore("numpy-2.1.0-cp311-cp311-win_amd64.whl", tags) < 0);
assert(B.wheelScore("cryptography-43-cp39-abi3-win_amd64.whl", tags) >= 0);
assert(B.wheelScore("six-1.16.0-py2.py3-none-any.whl", tags) > B.wheelScore("x-1-cp312-cp312-win_amd64.whl", tags));
assert.deepEqual(B.detectImports([
  { path: "main.py", text: "import os, sys\nimport customtkinter as ctk\nfrom PIL import Image\nfrom utils.helpers import x\nimport requests.adapters\nfrom . import y\n" },
  { path: "utils/helpers.py", text: "import numpy as np\n" }]),
  ["customtkinter", "numpy", "pillow", "requests"]);
console.log("unit tests ok");

// ---- resolver with mocked PyPI ----
const file = (fn, rp) => ({ filename: fn, url: "https://files/" + fn, packagetype: "bdist_wheel", yanked: false, requires_python: rp || null });
const PYPI = {
  customtkinter: { info: { name: "customtkinter", version: "5.2.2", requires_dist: ["darkdetect", "packaging", "typing-extensions; python_version <= \"3.7\""] },
    releases: { "5.2.2": [file("customtkinter-5.2.2-py3-none-any.whl", ">=3.7")], "5.2.1": [file("customtkinter-5.2.1-py3-none-any.whl")] } },
  darkdetect: { info: { name: "darkdetect", version: "0.8.0", requires_dist: ["pyobjc-framework-Cocoa; platform_system == \"Darwin\" and extra == \"macos-listener\""] },
    releases: { "0.8.0": [file("darkdetect-0.8.0-py3-none-any.whl")] } },
  packaging: { info: { name: "packaging", version: "25.0", requires_dist: null },
    releases: { "25.0": [file("packaging-25.0-py3-none-any.whl", ">=3.8")], "26.0rc1": [file("packaging-26.0rc1-py3-none-any.whl")] } },
  numpy: { info: { name: "numpy", version: "2.4.0", requires_dist: [] },
    releases: { "2.4.0": [file("numpy-2.4.0-cp313-cp313-win_amd64.whl", ">=3.11")],
                "2.3.0": [file("numpy-2.3.0-cp312-cp312-win_amd64.whl", ">=3.11"), file("numpy-2.3.0-cp312-cp312-manylinux_2_28_x86_64.whl")] } },
  sdistonly: { info: { name: "sdistonly", version: "1.0" }, releases: { "1.0": [{ filename: "sdistonly-1.0.tar.gz", packagetype: "sdist" }] } },
};
const fetchJSON = async (url) => {
  const m = /pypi\/([^/]+)\/json$/.exec(url);
  if (m && PYPI[m[1]]) return PYPI[m[1]];
  const m2 = /pypi\/([^/]+)\/([^/]+)\/json$/.exec(url);
  if (m2) return { info: PYPI[m2[1]].info };
  throw new Error("404");
};
const res = await B.resolve(B.parseRequirements("customtkinter\nnumpy>=2\n# comment\n"), { pyFull: "3.12.8", fetchJSON });
const got = Object.fromEntries(res.map((x) => [x.name, x.version]));
assert.deepEqual(got, { customtkinter: "5.2.2", numpy: "2.3.0", darkdetect: "0.8.0", packaging: "25.0" });
assert.equal(res.find((x) => x.name === "numpy").file.filename, "numpy-2.3.0-cp312-cp312-win_amd64.whl");
await assert.rejects(B.resolve(B.parseRequirements("sdistonly"), { pyFull: "3.12.8", fetchJSON }), /no Windows wheel/);
console.log("resolver ok");

// ---- full build ----
const runtime = new Uint8Array(fs.readFileSync("fixtures/runtime.zip"));
const stub = new Uint8Array(fs.readFileSync("../web/stub/launcher-console.exe"));
const wheel = new Uint8Array(fs.readFileSync("/usr/share/python-wheels/pip-24.0-py3-none-any.whl"));
const wi = await B.inspectWheel("pip-24.0-py3-none-any.whl", wheel);
assert.equal(wi.name, "pip"); assert.equal(wi.version, "24.0");
const bigText = fs.readFileSync("../web/builder.js");
const appFiles = [
  { path: "main.py", data: new TextEncoder().encode("print('hello from exe')\n") },
  { path: "assets/builder_copy.js", data: new Uint8Array(bigText) },
  { path: "assets/räksmörgås.txt", data: new TextEncoder().encode("unicode name") },
];
const t0 = Date.now();
const exe = await B.buildExe({ stub, runtime, appFiles, entry: "main.py",
  wheels: [{ filename: "pip-24.0-py3-none-any.whl", data: wheel }], log: (m) => console.log("  " + m) });
console.log(`  built in ${Date.now() - t0} ms`);
fs.writeFileSync("out/app.exe", exe);
