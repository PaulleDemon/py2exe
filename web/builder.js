// pyx2exe browser builder: resolves PyPI wheels and assembles a Windows .exe
// entirely client-side. Works in modern browsers and in Node 18+.
//
//   exe = launcher stub + payload (embeddable Python runtime + wheels + app) + trailer
//
// Deflate streams from the runtime zip and from wheels are copied as-is
// (zip "deflate" is raw DEFLATE), so building is fast and nothing is
// recompressed except the user's own files.

import { STDLIB } from "./stdlib-names.js";

// ───────────────────────── bytes helpers ─────────────────────────
const enc = new TextEncoder();
const dec = new TextDecoder();

async function streamThrough(data, stream) {
  const out = new Response(new Blob([data]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}
export const inflateRaw = (d) => streamThrough(d, new DecompressionStream("deflate-raw"));
export const deflateRaw = (d) => streamThrough(d, new CompressionStream("deflate-raw"));

// ───────────────────────── zip reader ─────────────────────────
// Returns [{name, method, csize, usize, data(Uint8Array view of compressed bytes)}]
export function readZip(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a zip file");
  let count = dv.getUint16(eocd + 10, true);
  let cdOff = dv.getUint32(eocd + 16, true);
  if (cdOff === 0xffffffff || count === 0xffff) {
    // zip64 end of central directory locator
    const loc = eocd - 20;
    if (dv.getUint32(loc, true) !== 0x07064b50) throw new Error("Bad zip64 archive");
    const z64 = Number(dv.getBigUint64(loc + 8, true));
    count = Number(dv.getBigUint64(z64 + 32, true));
    cdOff = Number(dv.getBigUint64(z64 + 48, true));
  }
  const entries = [];
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("Corrupt zip directory");
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true);
    let usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    let lho = dv.getUint32(p + 42, true);
    const crc = dv.getUint32(p + 16, true);
    const madeBy = dv.getUint16(p + 4, true) >> 8;
    const ext = dv.getUint32(p + 38, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    // zip64 extra field
    let x = p + 46 + nlen;
    const xend = x + xlen;
    while (x + 4 <= xend) {
      const id = dv.getUint16(x, true), sz = dv.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (lho === 0xffffffff) { lho = Number(dv.getBigUint64(q, true)); }
      }
      x += 4 + sz;
    }
    p = xend + clen;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw new Error(`Encrypted zip entry: ${name}`);
    const lnlen = dv.getUint16(lho + 26, true), lxlen = dv.getUint16(lho + 28, true);
    const start = lho + 30 + lnlen + lxlen;
    entries.push({ name, method, csize, usize, crc, mode: madeBy === 3 ? (ext >>> 16) & 0o7777 : 0,
                  data: u8.subarray(start, start + csize) });
  }
  return entries;
}

async function zipEntryBytes(e) {
  if (e.method === 0) return e.data;
  if (e.method === 8) return inflateRaw(e.data);
  throw new Error(`Unsupported zip compression (${e.method}) in ${e.name}`);
}

// ───────────────────────── PEP 440 versions ─────────────────────────
const VER_RE = /^\s*v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|b|c|rc|alpha|beta|pre|preview)[-_.]?(\d+)?)?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d+)?)?(?:[-_.]?(dev)[-_.]?(\d+)?)?(?:\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?\s*$/i;
const PRE_RANK = { a: 0, alpha: 0, b: 1, beta: 1, c: 2, rc: 2, pre: 2, preview: 2 };

export function parseVersion(s) {
  const m = VER_RE.exec(s);
  if (!m) return null;
  const release = m[2].split(".").map(Number);
  const pre = m[3] ? [PRE_RANK[m[3].toLowerCase()], Number(m[4] || 0)] : null;
  const post = m[5] !== undefined ? Number(m[5]) : m[6] ? Number(m[7] || 0) : null;
  const dev = m[8] ? Number(m[9] || 0) : null;
  return { raw: s, epoch: Number(m[1] || 0), release, pre, post, dev, local: m[10] || null,
           isPre: !!(pre || dev !== null) };
}

function cmpArr(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
export function cmpVersion(a, b) {
  if (a.epoch !== b.epoch) return a.epoch < b.epoch ? -1 : 1;
  let c = cmpArr(a.release, b.release);
  if (c) return c;
  const preKey = (v) => v.pre ? v.pre : (v.dev !== null && v.post === null ? [-1, 0] : [9, 0]);
  c = cmpArr(preKey(a), preKey(b));
  if (c) return c;
  const postKey = (v) => (v.post === null ? -1 : v.post);
  if (postKey(a) !== postKey(b)) return postKey(a) < postKey(b) ? -1 : 1;
  const devKey = (v) => (v.dev === null ? Infinity : v.dev);
  if (devKey(a) !== devKey(b)) return devKey(a) < devKey(b) ? -1 : 1;
  return 0;
}

// Parse "  >=1.2, <2 ,!=1.5.*" into [{op, ver, wildcard}]
export function parseSpecifiers(s) {
  if (!s) return [];
  return s.replace(/[()]/g, "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = /^(~=|===|==|!=|<=|>=|<|>)\s*(.+)$/.exec(x);
    if (!m) throw new Error(`Bad version specifier: ${x}`);
    const wildcard = m[2].endsWith(".*");
    const vs = wildcard ? m[2].slice(0, -2) : m[2];
    return { op: m[1], raw: m[2], ver: parseVersion(vs), wildcard };
  });
}

function satisfiesOne(v, s) {
  if (s.op === "===") return v.raw.trim() === s.raw.trim();
  if (!s.ver) return false;
  const base = { ...v, local: null };
  switch (s.op) {
    case "==":
    case "!=": {
      let eq;
      if (s.wildcard) {
        eq = v.epoch === s.ver.epoch && cmpArr(v.release.slice(0, s.ver.release.length), s.ver.release) === 0;
      } else {
        eq = cmpVersion(s.ver.local ? v : base, s.ver) === 0 && (!s.ver.local || v.local === s.ver.local);
      }
      return s.op === "==" ? eq : !eq;
    }
    case ">=": return cmpVersion(base, s.ver) >= 0;
    case "<=": return cmpVersion(base, s.ver) <= 0;
    case ">": return cmpVersion(base, s.ver) > 0 &&
      !(v.post !== null && s.ver.post === null && cmpArr(v.release, s.ver.release) === 0);
    case "<": return cmpVersion(base, s.ver) < 0 &&
      !(!s.ver.isPre && v.isPre && cmpArr(v.release, s.ver.release) === 0);
    case "~=": {
      const prefix = s.ver.release.slice(0, Math.max(1, s.ver.release.length - 1));
      return cmpVersion(base, s.ver) >= 0 && cmpArr(v.release.slice(0, prefix.length), prefix) === 0;
    }
  }
  return false;
}
export const satisfies = (v, specs) => specs.every((s) => satisfiesOne(v, s));

// ───────────────────────── PEP 508 markers ─────────────────────────
const VERSION_VARS = new Set(["python_version", "python_full_version", "implementation_version"]);

export function windowsEnv(pyFull) {
  const [maj, min] = pyFull.split(".");
  return {
    os_name: "nt", sys_platform: "win32", platform_system: "Windows", platform_machine: "AMD64",
    platform_python_implementation: "CPython", implementation_name: "cpython",
    platform_release: "10", platform_version: "10.0.19045",
    python_version: `${maj}.${min}`, python_full_version: pyFull, implementation_version: pyFull,
    extra: "",
  };
}

// macOS on Apple Silicon. MAC_MIN is the oldest macOS the built apps support.
export const MAC_MIN = [12, 0];
export function macEnv(pyFull) {
  const [maj, min] = pyFull.split(".");
  return {
    os_name: "posix", sys_platform: "darwin", platform_system: "Darwin", platform_machine: "arm64",
    platform_python_implementation: "CPython", implementation_name: "cpython",
    platform_release: "21.0.0", platform_version: "",
    python_version: `${maj}.${min}`, python_full_version: pyFull, implementation_version: pyFull,
    extra: "",
  };
}
export const TARGETS = {
  "windows-x64": { label: "Windows", env: windowsEnv },
  "macos-arm64": { label: "macOS (Apple Silicon)", env: macEnv },
};

function tokenizeMarker(s) {
  const toks = [];
  const re = /\s*(?:(\()|(\))|('[^']*'|"[^"]*")|(===|==|!=|<=|>=|~=|<|>)|(not\s+in\b)|(in\b|and\b|or\b)|([A-Za-z_][A-Za-z0-9_.]*))/y;
  let m;
  while (re.lastIndex < s.length) {
    const at = re.lastIndex;
    if (!(m = re.exec(s))) {
      if (/^\s*$/.test(s.slice(at))) break;
      throw new Error(`Bad marker: ${s}`);
    }
    if (m[1]) toks.push({ t: "(" });
    else if (m[2]) toks.push({ t: ")" });
    else if (m[3]) toks.push({ t: "str", v: m[3].slice(1, -1) });
    else if (m[4]) toks.push({ t: "op", v: m[4] });
    else if (m[5]) toks.push({ t: "op", v: "not in" });
    else if (m[6]) toks.push(m[6] === "in" ? { t: "op", v: "in" } : { t: m[6] });
    else toks.push({ t: "var", v: m[7] });
  }
  return toks;
}

export function evalMarker(marker, env) {
  if (!marker || !marker.trim()) return true;
  const toks = tokenizeMarker(marker);
  let i = 0;
  const peek = () => toks[i];
  const value = () => {
    const tk = toks[i++];
    if (!tk) throw new Error(`Bad marker: ${marker}`);
    if (tk.t === "str") return { v: tk.v, isVar: false };
    if (tk.t === "var") return { v: env[tk.v] ?? "", isVar: true, name: tk.v };
    throw new Error(`Bad marker: ${marker}`);
  };
  const norm = (x) => x.toLowerCase().replace(/[-_.]+/g, "-");
  const compare = (l, op, r) => {
    if (l.name === "extra" || r.name === "extra") {
      const a = norm(l.v), b = norm(r.v);
      return op === "==" ? a === b : op === "!=" ? a !== b : false;
    }
    if (op === "in") return r.v.includes(l.v);
    if (op === "not in") return !r.v.includes(l.v);
    const versiony = VERSION_VARS.has(l.name) || VERSION_VARS.has(r.name);
    const lv = parseVersion(l.v), rv = parseVersion(r.v.replace(/\.\*$/, ""));
    if (versiony && lv && rv) {
      if (l.isVar) return satisfiesOne(lv, parseSpecifiers(op + r.v)[0]);
      // literal on the left: flip
      const flip = { "<": ">", ">": "<", "<=": ">=", ">=": "<=", "==": "==", "!=": "!=" }[op];
      if (flip) return satisfiesOne(rv, parseSpecifiers(flip + l.v)[0]);
    }
    if (op === "==" || op === "===") return l.v === r.v;
    if (op === "!=") return l.v !== r.v;
    if (lv && rv) return satisfiesOne(lv, parseSpecifiers(op + r.v)[0]);
    return false;
  };
  const atom = () => {
    if (peek()?.t === "(") { i++; const v = orExpr(); if (toks[i++]?.t !== ")") throw new Error(`Bad marker: ${marker}`); return v; }
    const l = value();
    const op = toks[i++];
    if (!op || op.t !== "op") throw new Error(`Bad marker: ${marker}`);
    return compare(l, op.v, value());
  };
  const andExpr = () => { let v = atom(); while (peek()?.t === "and") { i++; const r = atom(); v = v && r; } return v; };
  const orExpr = () => { let v = andExpr(); while (peek()?.t === "or") { i++; const r = andExpr(); v = v || r; } return v; };
  const result = orExpr();
  if (i !== toks.length) throw new Error(`Bad marker: ${marker}`);
  return result;
}

// ───────────────────────── requirements ─────────────────────────
export const normName = (n) => n.toLowerCase().replace(/[-_.]+/g, "-");

export function parseRequirement(line) {
  const s = line.replace(/\s+#.*$/, "").trim();
  if (!s || s.startsWith("#")) return null;
  if (s.startsWith("-")) return { skip: s };
  const [main, marker] = splitMarker(s);
  if (/\s@\s|^\w+:\/\//.test(main)) throw new Error(`URL requirements aren't supported: "${s}". Upload the wheel instead.`);
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[([^\]]*)\])?\s*(.*)$/.exec(main.trim());
  if (!m) throw new Error(`Can't read requirement: "${s}"`);
  return {
    name: m[1], key: normName(m[1]),
    extras: (m[2] || "").split(",").map((x) => normName(x.trim())).filter(Boolean),
    specs: parseSpecifiers(m[3].trim()),
    specText: m[3].trim(),
    marker: marker || "",
  };
}
function splitMarker(s) {
  // the first ';' outside quotes
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; }
    else if (c === "'" || c === '"') q = c;
    else if (c === ";") return [s.slice(0, i), s.slice(i + 1).trim()];
  }
  return [s, ""];
}
export function parseRequirements(text) {
  return text.split(/\r?\n/).map(parseRequirement).filter((r) => r && !r.skip);
}

// ───────────────────────── wheel tags ─────────────────────────
function macPlatforms() {
  // newest first, like pip: macosx_12_0_arm64, macosx_12_0_universal2, … macosx_10_4_universal2
  const out = [];
  for (let major = MAC_MIN[0]; major >= 11; major--) {
    out.push(`macosx_${major}_0_arm64`, `macosx_${major}_0_universal2`);
  }
  for (let minor = 16; minor >= 4; minor--) out.push(`macosx_10_${minor}_universal2`);
  return out;
}

export function supportedTags(pyMinor /* "3.12" */, target = "windows-x64") {
  const [, min] = pyMinor.split(".").map(Number);
  const cp = `cp3${min}`;
  const tags = [];
  const plats = target === "macos-arm64" ? macPlatforms() : ["win_amd64"];
  for (const p of plats) {
    tags.push(`${cp}-${cp}-${p}`);
    for (let m = min; m >= 2; m--) tags.push(`cp3${m}-abi3-${p}`);
    tags.push(`${cp}-none-${p}`);
    for (let m = min; m >= 0; m--) tags.push(`py3${m}-none-${p}`);
    tags.push(`py3-none-${p}`);
  }
  tags.push(`${cp}-none-any`);
  for (let m = min; m >= 0; m--) tags.push(`py3${m}-none-any`);
  tags.push("py3-none-any");
  return new Map(tags.map((t, i) => [t, i]));
}

export function wheelInfo(filename) {
  const parts = filename.replace(/\.whl$/i, "").split("-");
  if (parts.length !== 5 && parts.length !== 6) return null;
  const [name, version] = parts;
  const [py, abi, plat] = parts.slice(-3);
  return { name, version, py: py.split("."), abi: abi.split("."), plat: plat.split(".") };
}

export function wheelScore(filename, tagMap) {
  const w = wheelInfo(filename);
  if (!w) return -1;
  let best = Infinity;
  for (const a of w.py) for (const b of w.abi) for (const c of w.plat) {
    const s = tagMap.get(`${a}-${b}-${c}`);
    if (s !== undefined && s < best) best = s;
  }
  return best === Infinity ? -1 : best;
}

// ───────────────────────── PyPI resolver ─────────────────────────
// Greedy resolver (no backtracking): newest version that satisfies every
// constraint seen so far and has a compatible wheel.
export async function resolve(requirements, opts) {
  const { pyFull, fetchJSON = defaultFetchJSON, log = () => {}, index = "https://pypi.org/pypi",
          provided = new Map() /* key -> {version, requires} for uploaded wheels */ } = opts;
  const pyMinor = pyFull.split(".").slice(0, 2).join(".");
  const target = opts.target || "windows-x64";
  const tagMap = supportedTags(pyMinor, target);
  const env = TARGETS[target].env(pyFull);
  const pyVer = parseVersion(pyFull);
  const pinned = new Map(); // key -> {name, version, file, requires, extras:Set, specs}
  const queue = requirements.map((r) => ({ ...r, from: "your requirements" }));
  const cache = new Map();
  const getJSON = async (url) => {
    if (!cache.has(url)) cache.set(url, fetchJSON(url));
    return cache.get(url);
  };

  const depsFor = (requires, extras) => {
    const out = [];
    for (const line of requires || []) {
      const r = parseRequirement(line);
      if (!r || r.skip) continue;
      const extrasToTry = ["", ...extras];
      if (extrasToTry.some((ex) => evalMarker(r.marker, { ...env, extra: ex }))) out.push(r);
    }
    return out;
  };

  while (queue.length) {
    const req = queue.shift();
    if (req.marker && !evalMarker(req.marker, env)) continue;
    if (STDLIB.has(req.key)) continue;
    const have = pinned.get(req.key);
    if (have) {
      const v = parseVersion(have.version);
      if (!satisfies(v, req.specs)) {
        log(`⚠ ${req.from} needs ${req.name}${req.specText}, but ${have.version} was already picked. Keeping ${have.version}.`, "warn");
      }
      const newExtras = req.extras.filter((e) => !have.extras.has(e));
      if (newExtras.length) {
        newExtras.forEach((e) => have.extras.add(e));
        for (const d of depsFor(have.requires, newExtras)) queue.push({ ...d, from: `${have.name}[${newExtras}]` });
      }
      continue;
    }

    if (provided.has(req.key)) {
      const p = provided.get(req.key);
      const rec = { name: p.name, version: p.version, file: null, uploaded: true, requires: p.requires, extras: new Set(req.extras) };
      pinned.set(req.key, rec);
      log(`• ${p.name} ${p.version} (uploaded wheel)`);
      for (const d of depsFor(rec.requires, req.extras)) queue.push({ ...d, from: p.name });
      continue;
    }

    let meta;
    try {
      meta = await getJSON(`${index}/${encodeURIComponent(req.key)}/json`);
    } catch (e) {
      throw new Error(`Package "${req.name}" (needed by ${req.from}) wasn't found on PyPI.`);
    }
    const candidates = [];
    for (const [ver, files] of Object.entries(meta.releases || {})) {
      const v = parseVersion(ver);
      if (!v || !satisfies(v, req.specs)) continue;
      let bestFile = null, bestScore = Infinity;
      for (const f of files) {
        if (f.packagetype !== "bdist_wheel" || f.yanked) continue;
        if (f.requires_python) {
          try { if (!satisfies(pyVer, parseSpecifiers(f.requires_python))) continue; } catch { /* ignore bad metadata */ }
        }
        const sc = wheelScore(f.filename, tagMap);
        if (sc >= 0 && sc < bestScore) { bestScore = sc; bestFile = f; }
      }
      candidates.push({ v, ver, file: bestFile, hasFiles: files.length > 0 });
    }
    candidates.sort((a, b) => cmpVersion(b.v, a.v));
    const allowPre = req.specs.some((s) => s.ver?.isPre);
    let pick = candidates.find((c) => c.file && (allowPre || !c.v.isPre));
    if (!pick) pick = candidates.find((c) => c.file);
    if (!pick) {
      const any = candidates.find((c) => c.hasFiles);
      throw new Error(any
        ? `"${meta.info.name}" ${any.ver} has no ${TARGETS[target].label} wheel for Python ${pyMinor} on PyPI (only source code). ` +
          `Build or download a .whl for ${target === "macos-arm64" ? "macOS arm64" : "win_amd64"} / Python ${pyMinor} and add it under "Add .whl files".`
        : `No release of "${req.name}" matches ${req.specText || "any version"}.`);
    }
    let requires = meta.info.requires_dist;
    if (pick.ver !== meta.info.version) {
      const vmeta = await getJSON(`${index}/${encodeURIComponent(req.key)}/${encodeURIComponent(pick.ver)}/json`);
      requires = vmeta.info.requires_dist;
    }
    const rec = { name: meta.info.name, version: pick.ver, file: pick.file, requires: requires || [], extras: new Set(req.extras) };
    pinned.set(req.key, rec);
    log(`• ${rec.name} ${rec.version}  ←  ${req.from}`);
    for (const d of depsFor(rec.requires, req.extras)) queue.push({ ...d, from: rec.name });
  }
  return [...pinned.values()];
}

async function defaultFetchJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} for ${url}`);
  return r.json();
}

// Read name/version/Requires-Dist from an uploaded wheel
export async function inspectWheel(filename, bytes) {
  const entries = readZip(bytes);
  const metaEntry = entries.find((e) => /^[^/]+\.dist-info\/METADATA$/.test(e.name));
  if (!metaEntry) throw new Error(`${filename} has no METADATA (not a wheel?)`);
  const text = dec.decode(await zipEntryBytes(metaEntry));
  const head = text.split(/\r?\n\r?\n/)[0];
  const get = (k) => [...head.matchAll(new RegExp(`^${k}: (.*)$`, "gmi"))].map((m) => m[1].trim());
  return { name: get("Name")[0], version: get("Version")[0], requires: get("Requires-Dist") };
}

// ───────────────────────── import detection ─────────────────────────
// import name → PyPI project, for the common cases where they differ
export const IMPORT_TO_PYPI = {
  PIL: "pillow", cv2: "opencv-python", sklearn: "scikit-learn", skimage: "scikit-image",
  yaml: "PyYAML", bs4: "beautifulsoup4", dateutil: "python-dateutil", dotenv: "python-dotenv",
  win32api: "pywin32", win32con: "pywin32", win32gui: "pywin32", pythoncom: "pywin32", pywintypes: "pywin32",
  serial: "pyserial", usb: "pyusb", Crypto: "pycryptodome", jwt: "PyJWT", OpenSSL: "pyOpenSSL",
  docx: "python-docx", pptx: "python-pptx", fitz: "PyMuPDF", magic: "python-magic",
  attr: "attrs", google: "protobuf", gi: "PyGObject", wx: "wxPython", Xlib: "python-xlib",
  telegram: "python-telegram-bot", discord: "discord.py", mysql: "mysql-connector-python",
  MySQLdb: "mysqlclient", psycopg2: "psycopg2-binary", ttkbootstrap: "ttkbootstrap",
  customtkinter: "customtkinter", tkinterdnd2: "tkinterdnd2", CTkMessagebox: "CTkMessagebox",
  PySide6: "PySide6", PyQt5: "PyQt5", PyQt6: "PyQt6", speech_recognition: "SpeechRecognition",
  sounddevice: "sounddevice", pyttsx3: "pyttsx3", websocket: "websocket-client", zmq: "pyzmq",
};

export function detectImports(files /* [{path, text}] */) {
  const local = new Set();
  for (const f of files) {
    const parts = f.path.replace(/\\/g, "/").split("/");
    const base = parts[parts.length - 1];
    if (base.endsWith(".py")) local.add(base.slice(0, -3));
    for (const dir of parts.slice(0, -1)) local.add(dir);
  }
  const found = new Set();
  const re = /^[ \t]*(?:from[ \t]+([A-Za-z_][\w]*)[\w.]*[ \t]+import\b|import[ \t]+([^\n#;]+))/gm;
  for (const f of files) {
    if (!f.path.endsWith(".py") && !f.path.endsWith(".pyw")) continue;
    for (const m of f.text.matchAll(re)) {
      if (m[1]) found.add(m[1]);
      else for (const part of m[2].split(",")) {
        const n = part.trim().split(/\s+/)[0].split(".")[0];
        if (/^[A-Za-z_]\w*$/.test(n)) found.add(n);
      }
    }
  }
  const out = new Set();
  for (const n of found) {
    if (STDLIB.has(n) || local.has(n) || n.startsWith("_") || n === "__future__") continue;
    out.add(IMPORT_TO_PYPI[n] || n);
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

// ───────────────────────── exe assembly ─────────────────────────
const WIN_PBS_SKIP = /^(include\/|libs\/|Scripts\/|Lib\/(test|idlelib\/idle_test|lib2to3\/tests|tkinter\/test|unittest\/test|ensurepip)\/)/i;
const TRAILER_MAGIC = enc.encode("PYX2EXE\x01");

function rewritePth(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const out = [];
  for (const l of lines) {
    if (/^#?\s*import site\s*$/.test(l)) continue;
    out.push(l);
  }
  for (const extra of ["Lib", "Lib\\site-packages", "app"]) if (!out.includes(extra)) out.push(extra);
  out.push("import site");
  return out.join("\r\n") + "\r\n";
}

/**
 * Build the .exe.
 * @param {object} o
 *   stub        Uint8Array   launcher-console.exe or launcher-windowed.exe
 *   runtime     Uint8Array   runtime zip (embeddable Python + tkinter)
 *   appFiles    [{path, data:Uint8Array}]  user's project, paths relative
 *   entry       string       path of the entry script inside appFiles
 *   wheels      [{filename, data:Uint8Array}]
 *   log         fn
 * @returns Uint8Array (the .exe)
 */
export async function buildExe(o) {
  const { runtime, appFiles, entry, wheels = [], icon = null, log = () => {}, onProgress = () => {} } = o;
  // icon + version info + manifest go into the launcher's resources
  const stub = addWindowsResources(o.stub, { ico: icon, name: o.appName || "App", version: o.version || "1.0.0" });
  const items = new Map(); // path -> {method, data, usize}
  const put = (path, method, data, usize) => {
    path = path.replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!path || path.split("/").some((s) => s === "..")) throw new Error(`Unsafe path: ${path}`);
    if (enc.encode(path).length > 65535) throw new Error(`Path too long: ${path}`);
    items.set(path, { method, data, usize });
  };

  // 1. runtime: python.org embeddable .zip, or python-build-standalone
  //    x86_64-pc-windows-msvc install_only .tar.gz
  const isTar = (runtime[0] === 0x1f && runtime[1] === 0x8b) || (runtime[0] === 0x28 && runtime[1] === 0xb5);
  if (isTar) {
    const tar = await readTar(runtime);
    const files = tar.filter((e) => e.type === "file" && e.name.startsWith("python/"))
      .map((e) => ({ ...e, name: e.name.slice(7) }))
      .filter((e) => !WIN_PBS_SKIP.test(e.name));
    if (!files.some((e) => e.name.toLowerCase() === "python.exe"))
      throw new Error("This runtime has no python/python.exe. Use the x86_64-pc-windows-msvc install_only .tar.gz.");
    if (!files.some((e) => /^lib\/tkinter\//i.test(e.name))) log("⚠ This runtime has no Tkinter.", "warn");
    let n = 0;
    await inBatches(files, 64, async (e) => {
      const c = e.data.length > 256 ? await deflateRaw(e.data) : null;
      if (c && c.length < e.data.length * 0.95) put(e.name, 8, c, e.data.length);
      else put(e.name, 0, e.data, e.data.length);
      if (++n % 200 === 0) onProgress(0.5 * n / files.length);
    });
    log(`Runtime: ${files.length} files (python-build-standalone)`);
  } else {
    const rt = readZip(runtime);
    let sawPython = false, pthName = null;
    for (const e of rt) {
      if (e.method !== 0 && e.method !== 8) throw new Error(`Runtime zip uses unsupported compression in ${e.name}`);
      if (/^python3\d+\._pth$/i.test(e.name)) { pthName = e.name; continue; }
      if (e.name.toLowerCase() === "python.exe") sawPython = true;
      put(e.name, e.method, e.data, e.usize);
    }
    if (!sawPython) throw new Error("Runtime zip has no python.exe at its root.");
    if (pthName) {
      const pth = rewritePth(dec.decode(await zipEntryBytes(rt.find((e) => e.name === pthName))));
      const b = enc.encode(pth);
      put(pthName, 0, b, b.length);
    }
    log(`Runtime: ${rt.length} files`);
  }

  // 2. wheels → Lib/site-packages
  for (const w of wheels) {
    const ents = readZip(w.data);
    for (const e of ents) {
      let name = e.name;
      const m = /^[^/]+\.data\/(purelib|platlib|scripts|headers|data)\/(.*)$/.exec(name);
      if (m) {
        if (m[1] !== "purelib" && m[1] !== "platlib") continue;
        name = m[2];
      }
      if (e.method !== 0 && e.method !== 8) {
        const raw = await zipEntryBytes(e);
        put(`Lib/site-packages/${name}`, 0, raw, raw.length);
      } else {
        put(`Lib/site-packages/${name}`, e.method, e.data, e.usize);
      }
    }
    log(`Added ${w.filename} (${ents.length} files)`);
  }

  // 3. app
  for (const f of appFiles) {
    const c = await deflateRaw(f.data);
    if (c.length < f.data.length) put(`app/${f.path}`, 8, c, f.data.length);
    else put(`app/${f.path}`, 0, f.data, f.data.length);
  }
  if (icon) {
    put(".pyx/icon.ico", 0, icon, icon.length);
    const hook = enc.encode(TK_ICON_HOOK);
    put("Lib/site-packages/sitecustomize.py", 0, hook, hook.length);
  }
  const entryBytes = enc.encode(`app/${entry.replace(/\\/g, "/")}`);
  put(".pyx/entry", 0, entryBytes, entryBytes.length);
  log(`App: ${appFiles.length} files, entry = ${entry}`);

  // 4. serialise
  let total = stub.length + 32;
  for (const [p, it] of items) total += 11 + enc.encode(p).length + it.data.length;
  if (total > 0xffffffff * 2) throw new Error("Bundle too large");
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set(stub, 0);
  let off = stub.length;
  let done = 0;
  for (const [p, it] of items) {
    if (it.data.length > 0xffffffff || it.usize > 0xffffffff) throw new Error(`File too large (>4 GB): ${p}`);
    const pb = enc.encode(p);
    dv.setUint8(off, it.method);
    dv.setUint16(off + 1, pb.length, true);
    dv.setUint32(off + 3, it.data.length, true);
    dv.setUint32(off + 7, it.usize, true);
    out.set(pb, off + 11);
    out.set(it.data, off + 11 + pb.length);
    off += 11 + pb.length + it.data.length;
    if (++done % 200 === 0) onProgress(done / items.size);
  }
  out.set(TRAILER_MAGIC, off);
  dv.setBigUint64(off + 8, BigInt(stub.length), true);
  dv.setUint32(off + 16, items.size, true);
  dv.setUint32(off + 20, 0, true);
  out.set(crypto.getRandomValues(new Uint8Array(8)), off + 24);
  onProgress(1);
  log(`Packed ${items.size} files → ${(total / 1048576).toFixed(1)} MB`);
  return out;
}

// ═════════════════════════ macOS (Apple Silicon) .app ═════════════════════════
// Runtime: python-build-standalone "install_only" tarball for aarch64-apple-darwin
// (e.g. cpython-3.12.8+20250106-aarch64-apple-darwin-install_only_stripped.tar.gz).
// Output: a .zip containing MyApp.app with unix permissions kept.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ── tar(.gz) reader: ustar, pax and GNU long names ──
export async function readTar(bytes) {
  let u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8[0] === 0x1f && u8[1] === 0x8b) u8 = await streamThrough(u8, new DecompressionStream("gzip"));
  else if (u8[0] === 0x28 && u8[1] === 0xb5) throw new Error("This runtime is .tar.zst, which browsers can't unpack. Use the install_only .tar.gz build.");
  const str = (a, b) => { let e = a; while (e < b && u8[e]) e++; return dec.decode(u8.subarray(a, e)); };
  const num = (a, len) => {
    if (u8[a] & 0x80) { let v = 0; for (let i = 1; i < len; i++) v = v * 256 + u8[a + i]; return v; }
    const s = str(a, a + len).trim();
    return s ? parseInt(s, 8) : 0;
  };
  const out = [];
  let p = 0, longName = null, longLink = null, pax = {};
  while (p + 512 <= u8.length) {
    if (u8.subarray(p, p + 512).every((b) => b === 0)) break;
    const type = String.fromCharCode(u8[p + 156] || 48);
    let name = str(p, p + 100);
    const prefix = str(p + 257, p + 263) === "ustar" ? str(p + 345, p + 500) : "";
    if (prefix) name = prefix + "/" + name;
    let size = num(p + 124, 12);
    const mode = num(p + 100, 8) & 0o7777;
    let link = str(p + 157, p + 257);
    if (pax.size) size = Number(pax.size);
    const dataStart = p + 512;
    const data = u8.subarray(dataStart, dataStart + size);
    p = dataStart + Math.ceil(size / 512) * 512;

    if (type === "L") { longName = str(dataStart, dataStart + size); continue; }
    if (type === "K") { longLink = str(dataStart, dataStart + size); continue; }
    if (type === "x" || type === "g") {
      const text = dec.decode(data);
      const recs = {};
      let i = 0;
      while (i < text.length) {
        const sp = text.indexOf(" ", i);
        const len = parseInt(text.slice(i, sp), 10);
        if (!len) break;
        const rec = text.slice(sp + 1, i + len - 1);
        const eq = rec.indexOf("=");
        recs[rec.slice(0, eq)] = rec.slice(eq + 1);
        i += len;
      }
      if (type === "x") pax = recs;
      continue;
    }
    if (longName) name = longName;
    if (longLink) link = longLink;
    if (pax.path) name = pax.path;
    if (pax.linkpath) link = pax.linkpath;
    longName = longLink = null; pax = {};
    name = name.replace(/^\.\//, "");
    if (type === "0" || type === "\0" || type === "7") out.push({ name, type: "file", mode, data });
    else if (type === "2") out.push({ name, type: "symlink", mode, link });
    else if (type === "1") out.push({ name, type: "hardlink", mode, link: link.replace(/^\.\//, "") });
    else if (type === "5") out.push({ name: name.replace(/\/?$/, "/"), type: "dir", mode });
  }
  // hardlinks → copies
  const byName = new Map(out.filter((e) => e.type === "file").map((e) => [e.name, e]));
  for (const e of out) if (e.type === "hardlink") {
    const t = byName.get(e.link);
    if (t) { e.type = "file"; e.data = t.data; } else e.type = "skip";
  }
  return out.filter((e) => e.type !== "skip");
}

// ── zip writer with unix modes and symlinks ──
function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return [time, date];
}
// items: [{name, method, data(compressed), crc, usize, mode, kind:'file'|'symlink'|'dir'}]
export function writeZip(items) {
  if (items.length >= 0xffff) throw new Error("Too many files for a zip (65 535 max)");
  const [time, date] = dosDateTime();
  const names = items.map((it) => enc.encode(it.name));
  let size = 22;
  items.forEach((it, i) => { size += 30 + 46 + 2 * names[i].length + it.data.length; });
  if (size > 0xffffffff) throw new Error("App is larger than 4 GB");
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  const offsets = [];
  let p = 0;
  items.forEach((it, i) => {
    offsets.push(p);
    dv.setUint32(p, 0x04034b50, true); dv.setUint16(p + 4, 20, true); dv.setUint16(p + 6, 0x800, true);
    dv.setUint16(p + 8, it.method, true); dv.setUint16(p + 10, time, true); dv.setUint16(p + 12, date, true);
    dv.setUint32(p + 14, it.crc, true); dv.setUint32(p + 18, it.data.length, true); dv.setUint32(p + 22, it.usize, true);
    dv.setUint16(p + 26, names[i].length, true); dv.setUint16(p + 28, 0, true);
    out.set(names[i], p + 30); out.set(it.data, p + 30 + names[i].length);
    p += 30 + names[i].length + it.data.length;
  });
  const cd = p;
  items.forEach((it, i) => {
    const type = it.kind === "symlink" ? 0o120000 : it.kind === "dir" ? 0o040000 : 0o100000;
    const ext = (((type | (it.mode & 0o7777)) << 16) >>> 0) | (it.kind === "dir" ? 0x10 : 0);
    dv.setUint32(p, 0x02014b50, true); dv.setUint16(p + 4, (3 << 8) | 30, true); dv.setUint16(p + 6, 20, true);
    dv.setUint16(p + 8, 0x800, true); dv.setUint16(p + 10, it.method, true);
    dv.setUint16(p + 12, time, true); dv.setUint16(p + 14, date, true);
    dv.setUint32(p + 16, it.crc, true); dv.setUint32(p + 20, it.data.length, true); dv.setUint32(p + 24, it.usize, true);
    dv.setUint16(p + 28, names[i].length, true); dv.setUint16(p + 30, 0, true); dv.setUint16(p + 32, 0, true);
    dv.setUint16(p + 34, 0, true); dv.setUint16(p + 36, 0, true); dv.setUint32(p + 38, ext >>> 0, true);
    dv.setUint32(p + 42, offsets[i], true);
    out.set(names[i], p + 46);
    p += 46 + names[i].length;
  });
  dv.setUint32(p, 0x06054b50, true); dv.setUint16(p + 8, items.length, true); dv.setUint16(p + 10, items.length, true);
  dv.setUint32(p + 12, p - cd, true); dv.setUint32(p + 16, cd, true);
  return out;
}

async function packFile(name, raw, mode) {
  const crc = crc32(raw);
  if (raw.length > 256) {
    const c = await deflateRaw(raw);
    if (c.length < raw.length * 0.95) return { name, method: 8, data: c, crc, usize: raw.length, mode, kind: "file" };
  }
  return { name, method: 0, data: raw, crc, usize: raw.length, mode, kind: "file" };
}

async function inBatches(list, size, fn) {
  for (let i = 0; i < list.length; i += size) await Promise.all(list.slice(i, i + size).map(fn));
}

const RUNTIME_SKIP = /^python\/(include\/|share\/|lib\/pkgconfig\/|lib\/python3\.\d+\/(test|idlelib\/idle_test|lib2to3\/tests|tkinter\/test|unittest\/test|ensurepip)\/|lib\/python3\.\d+\/config-[^/]+\/)/;

const xmlEsc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
const shQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

export function macLauncherScript({ pythonRel, entry, windowed }) {
  return `#!/bin/bash
# pyx2exe launcher (macOS). Runs the bundled Python on your script.
RES="$(cd "$(dirname "\${BASH_SOURCE[0]}")/../Resources" && pwd)"
export PYX2EXE_EXECUTABLE="$(cd "$RES/../.." && pwd)"
export PYTHONNOUSERSITE=1 PYTHONDONTWRITEBYTECODE=1
unset PYTHONHOME PYTHONPATH
${windowed
  ? `# GUI app: start in the app folder so relative paths like "logo.png" work
cd "$RES/app" || exit 1`
  : `# console app opened from Finder: reopen inside Terminal
if [ ! -t 0 ] && [ ! -t 1 ]; then exec open -a Terminal "$0"; fi`}
exec "$RES/${pythonRel}" -E -s "$RES/app/"${shQuote(entry)} "$@"
`;
}

export function macInfoPlist({ name, bundleId, exe, version = "1.0.0", icon = false }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${xmlEsc(name)}</string>
  <key>CFBundleDisplayName</key><string>${xmlEsc(name)}</string>
  <key>CFBundleIdentifier</key><string>${xmlEsc(bundleId)}</string>
  <key>CFBundleExecutable</key><string>${xmlEsc(exe)}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${xmlEsc(version)}</string>
  <key>CFBundleVersion</key><string>${xmlEsc(version)}</string>${icon ? `
  <key>CFBundleIconFile</key><string>AppIcon</string>` : ""}
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>LSMinimumSystemVersion</key><string>${MAC_MIN.join(".")}</string>
  <key>LSArchitecturePriority</key><array><string>arm64</string></array>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`;
}

/**
 * Build MyApp.app as a zip.
 *   runtime  Uint8Array  python-build-standalone install_only .tar.gz (aarch64-apple-darwin)
 *   appName, appFiles, entry, wheels, windowed, log, onProgress
 */
export async function buildMacApp(o) {
  const { runtime, appFiles, entry, wheels = [], windowed = true, log = () => {}, onProgress = () => {} } = o;
  const name = (o.appName || "App").replace(/[\/:]+/g, "").trim() || "App";
  const exe = name.replace(/[^A-Za-z0-9._-]+/g, "") || "App";
  const root = `${name}.app/Contents/`;
  const res = `${root}Resources/`;
  const items = new Map();
  const add = (it) => items.set(it.name, it);

  // 1. runtime
  const tar = await readTar(runtime);
  const sp = tar.map((e) => /^python\/lib\/(python3\.\d+)\/site-packages\/$/.exec(e.name) ||
    /^python\/lib\/(python3\.\d+)\/os\.py$/.exec(e.name)).find(Boolean);
  if (!sp) throw new Error("This doesn't look like a python-build-standalone install_only runtime (no python/lib/python3.X).");
  const pyDir = sp[1];
  const files = tar.filter((e) => e.name.startsWith("python/") && !RUNTIME_SKIP.test(e.name));
  // real interpreter binary (not a symlink) for the launcher
  const byName = new Map(files.map((e) => [e.name, e]));
  let bin = byName.get(`python/bin/${pyDir}`);
  for (let hops = 0; bin && bin.type === "symlink" && hops < 5; hops++) {
    bin = byName.get(`python/bin/${bin.link.replace(/^\.\//, "")}`);
  }
  if (!bin || bin.type !== "file") throw new Error(`Runtime has no python/bin/${pyDir} binary.`);
  const macho64 = bin.data[0] === 0xcf && bin.data[1] === 0xfa, fat = bin.data[0] === 0xca && bin.data[1] === 0xfe;
  if (!macho64 && !fat)
    throw new Error("The runtime's python binary isn't a macOS executable. Use the aarch64-apple-darwin build.");
  if (bin.data[0] === 0xcf && bin.data[4] !== 0x0c) throw new Error("This runtime is for Intel Macs. Use the aarch64-apple-darwin build.");

  let done = 0;
  const regular = files.filter((e) => e.type === "file");
  await inBatches(regular, 64, async (e) => {
    add(await packFile(res + e.name, e.data, e.mode || 0o644));
    if (++done % 100 === 0) onProgress(0.6 * done / regular.length);
  });
  for (const e of files) if (e.type === "symlink") {
    const d = enc.encode(e.link);
    add({ name: res + e.name, method: 0, data: d, crc: crc32(d), usize: d.length, mode: 0o755, kind: "symlink" });
  }
  log(`Runtime: ${regular.length} files (Python ${pyDir.slice(6)}, arm64)`);

  // 2. wheels → site-packages
  const site = `${res}python/lib/${pyDir}/site-packages/`;
  for (const w of wheels) {
    const ents = readZip(w.data);
    for (const e of ents) {
      let n = e.name;
      const m = /^[^/]+\.data\/(purelib|platlib|scripts|headers|data)\/(.*)$/.exec(n);
      if (m) { if (m[1] !== "purelib" && m[1] !== "platlib") continue; n = m[2]; }
      const mode = e.mode || 0o644;
      if (e.method === 0 || e.method === 8) {
        add({ name: site + n, method: e.method, data: e.data, crc: e.crc, usize: e.usize, mode, kind: "file" });
      } else {
        add(await packFile(site + n, await zipEntryBytes(e), mode));
      }
    }
    log(`Added ${w.filename} (${ents.length} files)`);
  }
  onProgress(0.75);

  // 3. user files
  for (const f of appFiles) add(await packFile(`${res}app/${f.path}`, f.data, 0o644));

  // 4. bundle metadata + launcher
  const script = enc.encode(macLauncherScript({ pythonRel: bin.name, entry: entry.replace(/\\/g, "/"), windowed }));
  add({ name: `${root}MacOS/${exe}`, method: 0, data: script, crc: crc32(script), usize: script.length, mode: 0o755, kind: "file" });
  const slug = exe.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
  const plist = enc.encode(macInfoPlist({ name, bundleId: `com.pyx2exe.${slug}`, exe, version: o.version || "1.0.0", icon: !!o.icns }));
  if (o.icns) add({ name: `${res}AppIcon.icns`, method: 0, data: o.icns, crc: crc32(o.icns), usize: o.icns.length, mode: 0o644, kind: "file" });
  add({ name: `${root}Info.plist`, method: 0, data: plist, crc: crc32(plist), usize: plist.length, mode: 0o644, kind: "file" });
  const pkginfo = enc.encode("APPL????");
  add({ name: `${root}PkgInfo`, method: 0, data: pkginfo, crc: crc32(pkginfo), usize: 8, mode: 0o644, kind: "file" });
  log(`App: ${appFiles.length} files, entry = ${entry}`);

  // explicit directory entries so empty dirs and the .app folder itself exist
  const dirs = new Set();
  for (const n of items.keys()) {
    const parts = n.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/") + "/");
  }
  const list = [...dirs].sort().map((d) => ({ name: d, method: 0, data: new Uint8Array(0), crc: 0, usize: 0, mode: 0o755, kind: "dir" }));
  list.push(...[...items.values()].sort((a, b) => (a.name < b.name ? -1 : 1)));
  const zip = writeZip(list);
  onProgress(1);
  log(`Packed ${items.size} files → ${(zip.length / 1048576).toFixed(1)} MB`);
  return zip;
}

// ═════════════════════════ icons & Windows resources ═════════════════════════
// The page renders the user's image to PNGs (canvas); these helpers package them.

export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
export const ICNS_SIZES = [16, 32, 64, 128, 256, 512, 1024];

// pngs: [{size, data: Uint8Array(PNG)}] → .ico (PNG-compressed entries, Vista+)
export function makeIco(pngs) {
  const n = pngs.length;
  let off = 6 + 16 * n;
  const total = off + pngs.reduce((s, p) => s + p.data.length, 0);
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint16(2, 1, true); dv.setUint16(4, n, true);
  pngs.forEach((p, i) => {
    const e = 6 + 16 * i;
    out[e] = p.size >= 256 ? 0 : p.size; out[e + 1] = p.size >= 256 ? 0 : p.size;
    dv.setUint16(e + 4, 1, true); dv.setUint16(e + 6, 32, true);
    dv.setUint32(e + 8, p.data.length, true); dv.setUint32(e + 12, off, true);
    out.set(p.data, off); off += p.data.length;
  });
  return out;
}

export function parseIco(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(0, true) !== 0 || dv.getUint16(2, true) !== 1) throw new Error("Not a valid .ico file");
  const n = dv.getUint16(4, true), out = [];
  for (let i = 0; i < n; i++) {
    const e = 6 + 16 * i, size = dv.getUint32(e + 8, true), off = dv.getUint32(e + 12, true);
    if (off + size > bytes.length) throw new Error("Damaged .ico file");
    out.push({ w: bytes[e], h: bytes[e + 1], colors: bytes[e + 2], planes: dv.getUint16(e + 4, true),
               bits: dv.getUint16(e + 6, true), data: bytes.subarray(off, off + size) });
  }
  if (!out.length) throw new Error("The .ico file has no images");
  return out;
}

// pngs → .icns (PNG-based entries, macOS 10.7+)
const ICNS_TYPES = { 16: ["icp4"], 32: ["icp5", "ic11"], 64: ["icp6", "ic12"], 128: ["ic07"],
                     256: ["ic08", "ic13"], 512: ["ic09", "ic14"], 1024: ["ic10"] };
export function makeIcns(pngs) {
  const parts = [];
  for (const p of pngs) for (const t of ICNS_TYPES[p.size] || []) parts.push([t, p.data]);
  const total = 8 + parts.reduce((s, [, d]) => s + 8 + d.length, 0);
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  out.set(enc.encode("icns"), 0); dv.setUint32(4, total);
  let o = 8;
  for (const [t, d] of parts) { out.set(enc.encode(t), o); dv.setUint32(o + 4, 8 + d.length); out.set(d, o + 8); o += 8 + d.length; }
  return out;
}

const utf16z = (s) => { const b = new Uint8Array((s.length + 1) * 2); for (let i = 0; i < s.length; i++) { b[2 * i] = s.charCodeAt(i) & 255; b[2 * i + 1] = s.charCodeAt(i) >> 8; } return b; };
function concat(parts) { const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; }
const pad4 = (n) => (4 - (n % 4)) % 4;

function vsNode(key, value, type, children = []) {
  const parts = [new Uint8Array(6), utf16z(key)];
  let len = 6 + parts[1].length;
  const push = (b) => { const p = pad4(len); if (p) { parts.push(new Uint8Array(p)); len += p; } parts.push(b); len += b.length; };
  let valueLen = 0;
  if (value) { push(value); valueLen = type === 1 ? value.length / 2 : value.length; }
  for (const c of children) push(c);
  const out = concat(parts), dv = new DataView(out.buffer);
  dv.setUint16(0, out.length, true); dv.setUint16(2, valueLen, true); dv.setUint16(4, type, true);
  return out;
}

export function versionInfo({ name, version = "1.0.0", company = "", copyright = "" }) {
  const v = (version.match(/\d+/g) || []).map(Number).concat([0, 0, 0, 0]).slice(0, 4).map((x) => x & 0xffff);
  const vs = v.join(".");
  const ffi = new Uint8Array(52), d = new DataView(ffi.buffer);
  const ms = ((v[0] << 16) | v[1]) >>> 0, ls = ((v[2] << 16) | v[3]) >>> 0;
  [0xfeef04bd, 0x10000, ms, ls, ms, ls, 0x3f, 0, 0x40004, 1, 0, 0, 0].forEach((x, i) => d.setUint32(i * 4, x >>> 0, true));
  const file = name.replace(/[\\/:*?"<>|]+/g, "") + ".exe";
  const strings = [["CompanyName", company || name], ["FileDescription", name], ["FileVersion", vs],
    ["InternalName", name], ["LegalCopyright", copyright], ["OriginalFilename", file],
    ["ProductName", name], ["ProductVersion", vs]];
  const table = vsNode("040904B0", null, 1, strings.map(([k, s]) => vsNode(k, utf16z(s), 1)));
  const sfi = vsNode("StringFileInfo", null, 1, [table]);
  const tr = new Uint8Array([0x09, 0x04, 0xb0, 0x04]);
  const vfi = vsNode("VarFileInfo", null, 1, [vsNode("Translation", tr, 0)]);
  return vsNode("VS_VERSION_INFO", ffi, 0, [sfi, vfi]);
}

const MANIFEST = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application><supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/></application>
  </compatibility>
</assembly>
`;

// Build an .rsrc section body. res: [{type, id, lang, data}]; rva = section RVA.
function buildRsrc(res, rva) {
  const types = [...new Set(res.map((r) => r.type))].sort((a, b) => a - b);
  const dirSize = (n) => 16 + 8 * n;
  let size = dirSize(types.length);
  const typeDirs = types.map((t) => {
    const ids = [...new Set(res.filter((r) => r.type === t).map((r) => r.id))].sort((a, b) => a - b);
    const o = size; size += dirSize(ids.length);
    return { t, ids, o };
  });
  const nameDirs = [];
  for (const td of typeDirs) for (const id of td.ids) {
    const langs = res.filter((r) => r.type === td.t && r.id === id).sort((a, b) => a.lang - b.lang);
    nameDirs.push({ t: td.t, id, langs, o: size }); size += dirSize(langs.length);
  }
  const leaves = [];
  for (const nd of nameDirs) for (const r of nd.langs) { leaves.push({ r, o: size }); size += 16; }
  for (const lf of leaves) { size += (8 - (size % 8)) % 8; lf.dataOff = size; size += lf.r.data.length; }
  const out = new Uint8Array(size), dv = new DataView(out.buffer);
  const dir = (o, entries) => { dv.setUint16(o + 14, entries.length, true);
    entries.forEach(([id, off, sub], i) => { dv.setUint32(o + 16 + 8 * i, id, true); dv.setUint32(o + 20 + 8 * i, (sub ? 0x80000000 : 0) | off, true); }); };
  dir(0, typeDirs.map((td) => [td.t, td.o, true]));
  for (const td of typeDirs) dir(td.o, td.ids.map((id) => [id, nameDirs.find((n) => n.t === td.t && n.id === id).o, true]));
  for (const nd of nameDirs) dir(nd.o, nd.langs.map((r) => [r.lang, leaves.find((l) => l.r === r).o, false]));
  for (const lf of leaves) {
    dv.setUint32(lf.o, rva + lf.dataOff, true); dv.setUint32(lf.o + 4, lf.r.data.length, true);
    out.set(lf.r.data, lf.dataOff);
  }
  return out;
}

/** Add icon + version info + manifest to the launcher stub as a new .rsrc section. */
export function addWindowsResources(stub, { ico, name, version, company } = {}) {
  const pe = new DataView(stub.buffer, stub.byteOffset, stub.byteLength);
  const e = pe.getUint32(0x3c, true);
  if (pe.getUint32(e, true) !== 0x4550) throw new Error("Launcher is not a PE file");
  const nsec = pe.getUint16(e + 6, true), optSize = pe.getUint16(e + 20, true), opt = e + 24;
  if (pe.getUint16(opt, true) !== 0x20b) throw new Error("Launcher is not 64-bit");
  const secAlign = pe.getUint32(opt + 32, true), fileAlign = pe.getUint32(opt + 36, true);
  const sizeOfHeaders = pe.getUint32(opt + 60, true);
  const table = opt + optSize, newHdr = table + 40 * nsec;
  if (pe.getUint32(opt + 112 + 16, true)) throw new Error("Launcher already has resources");
  if (newHdr + 40 > sizeOfHeaders || stub.subarray(newHdr, newHdr + 40).some((b) => b)) throw new Error("No room for a resource section");
  let vEnd = 0, fEnd = 0;
  for (let i = 0; i < nsec; i++) {
    const s = table + 40 * i;
    vEnd = Math.max(vEnd, pe.getUint32(s + 12, true) + pe.getUint32(s + 8, true));
    fEnd = Math.max(fEnd, pe.getUint32(s + 20, true) + pe.getUint32(s + 16, true));
  }
  const align = (x, a) => Math.ceil(x / a) * a;
  const rva = align(vEnd, secAlign), raw = align(Math.max(fEnd, stub.length), fileAlign);

  const res = [];
  if (ico) {
    const imgs = parseIco(ico);
    const grp = new Uint8Array(6 + 14 * imgs.length), g = new DataView(grp.buffer);
    g.setUint16(2, 1, true); g.setUint16(4, imgs.length, true);
    imgs.forEach((im, i) => {
      const o = 6 + 14 * i;
      grp[o] = im.w; grp[o + 1] = im.h; grp[o + 2] = im.colors;
      g.setUint16(o + 4, im.planes || 1, true); g.setUint16(o + 6, im.bits || 32, true);
      g.setUint32(o + 8, im.data.length, true); g.setUint16(o + 12, i + 1, true);
      res.push({ type: 3, id: i + 1, lang: 1033, data: im.data });
    });
    res.push({ type: 14, id: 1, lang: 1033, data: grp });
  }
  res.push({ type: 16, id: 1, lang: 1033, data: versionInfo({ name: name || "App", version, company }) });
  res.push({ type: 24, id: 1, lang: 1033, data: enc.encode(MANIFEST) });
  const body = buildRsrc(res, rva);
  const rawSize = align(body.length, fileAlign);

  const out = new Uint8Array(raw + rawSize);
  out.set(stub.subarray(0, Math.min(stub.length, raw)));
  out.set(body, raw);
  const dv = new DataView(out.buffer);
  out.set(enc.encode(".rsrc\0\0\0"), newHdr);
  dv.setUint32(newHdr + 8, body.length, true);      // VirtualSize
  dv.setUint32(newHdr + 12, rva, true);             // VirtualAddress
  dv.setUint32(newHdr + 16, rawSize, true);         // SizeOfRawData
  dv.setUint32(newHdr + 20, raw, true);             // PointerToRawData
  dv.setUint32(newHdr + 36, 0x40000040, true);      // INITIALIZED_DATA | MEM_READ
  dv.setUint16(e + 6, nsec + 1, true);
  dv.setUint32(opt + 8, dv.getUint32(opt + 8, true) + rawSize, true);  // SizeOfInitializedData
  dv.setUint32(opt + 56, align(rva + body.length, secAlign), true);    // SizeOfImage
  dv.setUint32(opt + 64, 0, true);                                       // CheckSum
  dv.setUint32(opt + 112 + 16, rva, true);                              // resource directory
  dv.setUint32(opt + 112 + 20, body.length, true);
  return out;
}

// Python startup hook (Windows): use the .exe's icon for Tk / CustomTkinter windows
// unless the app sets its own with iconbitmap().
export const TK_ICON_HOOK = `# added by pyx2exe: gives Tk windows the app icon
import os as _os, sys as _sys
_ico = _os.path.join(_sys.prefix, ".pyx", "icon.ico")

def _pyx_patch(tk):
    _orig = tk.Tk.__init__
    def __init__(self, *a, **k):
        _orig(self, *a, **k)
        try:
            self.iconbitmap(default=_ico)
        except Exception:
            pass
        def _ctk_icon(self=self):  # CustomTkinter sets its own icon after 200 ms
            if not getattr(self, "_iconbitmap_method_called", False):
                try:
                    self.iconbitmap(_ico)
                except Exception:
                    pass
        self._windows_set_titlebar_icon = _ctk_icon
    tk.Tk.__init__ = __init__

class _PyxHook:
    def find_spec(self, name, path=None, target=None):
        if name != "tkinter":
            return None
        _sys.meta_path.remove(self)
        import importlib.util
        spec = importlib.util.find_spec(name)
        if spec is not None and spec.loader is not None:
            _exec = spec.loader.exec_module
            def exec_module(module):
                _exec(module)
                try:
                    _pyx_patch(module)
                except Exception:
                    pass
            spec.loader.exec_module = exec_module
        return spec

if _os.path.exists(_ico):
    _sys.meta_path.insert(0, _PyxHook())
`;
