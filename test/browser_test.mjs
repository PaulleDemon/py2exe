// Drives the real page in headless Chrome over CDP.
import fs from "node:fs";
const tabs = await (await fetch("http://localhost:9333/json/list")).json();
const page = tabs.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.onopen = r);
let id = 0; const pending = new Map(); const logs = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === "Runtime.consoleAPICalled") logs.push(d.params.args.map((a) => a.value ?? a.description).join(" "));
  if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + JSON.stringify(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
await send("Runtime.enable"); await send("DOM.enable"); await send("Page.enable");
await send("Page.navigate", { url: "http://localhost:8765/index.html" });
await new Promise((r) => setTimeout(r, 1500));
console.log("pyver options:", await ev(`document.getElementById('pyver').textContent`));
const doc = await send("DOM.getDocument");
const q = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#fileInput" });
await send("DOM.setFileInputFiles", { nodeId: q.result.nodeId, files: [
  fs.realpathSync("../examples/hello/main.py"), "/usr/share/python-wheels/pip-24.0-py3-none-any.whl"] });
await new Promise((r) => setTimeout(r, 800));
if (process.env.ICON) {
  const qi = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#iconInput" });
  await send("DOM.setFileInputFiles", { nodeId: qi.result.nodeId, files: [process.env.ICON] });
  await new Promise((r) => setTimeout(r, 500));
}
console.log("entry:", await ev(`document.getElementById('entry').value`),
  "| name:", await ev(`document.getElementById('appName').value`),
  "| windowed:", await ev(`document.getElementById('mWin').checked`),
  "| reqs:", JSON.stringify(await ev(`document.getElementById('reqs').value`)),
  "| wheels:", await ev(`document.getElementById('wheelList').textContent`));
// no network here: drop the PyPI requirement, keep the uploaded wheel
await ev(`document.getElementById('reqs').value = ''`); if (process.env.TARGET) await ev(`(()=>{const t=document.getElementById('target'); t.value=process_TARGET; t.onchange(); return t.value})()`.replace('process_TARGET', JSON.stringify(process.env.TARGET)));
await ev(`window.__noClick = true; HTMLAnchorElement.prototype.click = function(){}; document.getElementById('build').click()`);
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 500));
  if (await ev(`document.getElementById('result').style.display === 'block' || /✗/.test(document.getElementById('log').textContent)`)) break;
}
console.log(await ev(`document.getElementById('log').innerText`));
console.log(await ev(`document.getElementById('result').innerText`));
const b64 = await ev(`(async () => { const a = document.querySelector('#result a'); const b = new Uint8Array(await (await fetch(a.href)).arrayBuffer());
  let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); })()`);
fs.writeFileSync("out/browser.bin", Buffer.from(b64, "base64"));
console.log("saved out/browser.bin", fs.statSync("out/browser.bin").size, "| console:", logs.join(" / ") || "(clean)");
ws.close();
